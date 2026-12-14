/**
 * app/api/cron/send-pending-emails/route.ts
 *
 * Processa a fila de EmailJobs pendentes. Roda logo depois de cada ação que
 * dispara e-mails (ver email-queue-trigger.ts) e, como rede de segurança, a
 * cada 5 minutos pelo cron do vercel.json.
 *
 * - Envia tudo o que está pendente, em paralelo (EMAIL_CONCURRENCY por vez),
 *   sem intervalo entre envios — o provedor atual aceita envio em lote
 * - Monta o email com os dados do consumo
 * - Envia via SMTP (nodemailer; provedor definido por SMTP_* no ambiente)
 * - Marca como "sent" ou "failed" com a mensagem de erro
 * - Erro definitivo: "failed" após 3 tentativas. Falha temporária (timeout,
 *   conexão caiu, banco ocupado): volta para a fila, até 6 tentativas
 * - Falhas temporárias de HOJE que já tinham virado "failed" voltam para a fila
 *   (as de dias anteriores não)
 *
 * Autenticação: CRON_SECRET (igual ao cron do GL Import)
 */

import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { sendEmail, isEmailConfigured, isTransientEmailError, EMAIL_MAX_CONNECTIONS } from '@/lib/services/email-service';
import { generateFilipetaEmail } from '@/lib/services/filipeta-email-template';
import { isBlockedEmailDomain } from '@/lib/services/filipeta-email-dispatcher';
import { getConsumptionAnalysis } from '@/lib/services/consumption-analysis';
import { buildFilipetaData, currentConsumptionOf, filipetaReportKey, previousMonthOf } from '@/lib/services/filipeta-context';
import { buildManagementInsightEmail, cleanManagementInsightSubject, isManagementInsightJob, MANAGEMENT_INSIGHT_PREFIX } from '@/lib/services/management-insights-email';
import { buildWelcomeEmail, buildResetPasswordEmail } from '@/lib/services/transactional-email-templates';
import { isWithinSendWindow, isReferenceCategory, SEND_WINDOW_MONTHS } from '@/lib/services/email-queue';
import { filipetaBlockReason, filipetaDuplicateReason, loadApartmentUtilities } from '@/lib/services/filipeta-utility-guard';

export const runtime = 'nodejs';
export const maxDuration = 300;

// Envio imediato: sem intervalo entre e-mails, sem teto por hora. O provedor
// novo aceita envio em lote, então o gargalo é só a concorrência (quantas
// mensagens em paralelo). O pool do nodemailer reaproveita as conexões SMTP.
//
// Se o provedor responder com limite de taxa (throttling), o job volta pra fila
// sem contar tentativa e a execução para de puxar novos e-mails; o cron
// seguinte continua de onde parou.
const MAX_BATCH = Number(process.env.EMAIL_BATCH_SIZE || 200);
// Erro definitivo (endereço recusado, conteúdo rejeitado): 3 tentativas.
const MAX_ATTEMPTS = 3;
// Falha temporária (timeout, conexão caiu, banco ocupado): até 6 tentativas,
// espalhadas por execuções diferentes do cron (a cada 5 min).
const MAX_TRANSIENT_ATTEMPTS = 6;
// Mesma quantidade de conexões do pool SMTP: antes eram 10 envios para 5
// conexões, e a metade ficava esperando na fila do pool até dar timeout.
const CONCURRENCY = EMAIL_MAX_CONNECTIONS;
// Margem de segurança dentro do maxDuration da função (300s). Nenhum envio
// novo começa depois disso, para a Vercel não matar a função no meio.
const RUN_BUDGET_MS = Number(process.env.EMAIL_RUN_BUDGET_MS || 240000);
// Tantas falhas temporárias seguidas = provedor/banco instável agora. Para de
// puxar e-mails (sem gastar as tentativas do resto) e o próximo cron continua.
const MAX_CONSECUTIVE_TRANSIENT = 5;

const THROTTLE_PATTERNS = [
  'Unusual sending activity', // Zoho
  'Maximum sending rate exceeded', // Amazon SES
  'Throttling',
  'Too many requests',
  'rate limit',
];
const isProviderThrottled = (err: string | undefined | null) =>
  !!err && THROTTLE_PATTERNS.some(p => err.toLowerCase().includes(p.toLowerCase()));

type JobOutcome = 'sent' | 'failed' | 'transient' | 'skipped' | 'throttled';
type EmailJobRow = Awaited<ReturnType<typeof prisma.emailJob.findMany>>[number];
type BatchContext = Awaited<ReturnType<typeof loadBatchContext>>;

/** Busca em lote tudo o que os templates das filipetas precisam. */
async function loadBatchContext(activeJobs: EmailJobRow[]) {
  // Buscar dados necessários em batch
  const reportIds = activeJobs.map(j => j.apartmentConsumptionReportId).filter(Boolean) as string[];
  const apartmentIds = activeJobs.map(j => j.apartmentId).filter(Boolean) as string[];
  const complexIds = [...new Set(activeJobs.map(j => j.complexId).filter(Boolean))] as string[];

  const [reports, apartments, complexes] = await Promise.all([
    reportIds.length > 0 ? prisma.apartmentConsumptionReport.findMany({
      where: { id: { in: reportIds } },
      include: {
        lastReading: {
          select: { reading: true, readAtDate: true, nextReadingDate: true, readAt: true },
        },
      },
    }) : [],
    apartmentIds.length > 0 ? prisma.apartment.findMany({
      where: { id: { in: apartmentIds } },
      include: { block: { select: { name: true, complexId: true } } },
    }) : [],
    complexIds.length > 0 ? prisma.complex.findMany({
      where: { id: { in: complexIds } },
      select: { id: true, socialName: true },
    }) : [],
  ]);

  const reportMap = new Map(reports.map(r => [r.id, r]));
  const apartmentMap = new Map(apartments.map(a => [a.id, a]));
  const complexMap = new Map(complexes.map(c => [c.id, c]));

  // Dados da conta do condomínio e do relatório anterior alimentam o extrato rico.
  const dealershipReadingIds = [...new Set(reports.map(r => r.dealershipReadingId).filter(Boolean))] as string[];
  // O "mês anterior" é POR UTILIDADE: água e gás têm relatórios próprios na
  // mesma competência; misturar dava índice inicial da água no extrato do gás.
  const previousRefs = activeJobs.map(job => {
    const ref = previousMonthOf(job.monthRef, job.yearRef);
    const util = (job.apartmentConsumptionReportId ? reportMap.get(job.apartmentConsumptionReportId) : null)?.utilityType ?? null;
    return { apartmentId: job.apartmentId, ...ref, utilityType: util as string | null };
  }).filter(ref => ref.apartmentId) as Array<{ apartmentId: string; monthRef: string; yearRef: string; utilityType: string | null }>;
  const [dealershipReadings, previousReports] = await Promise.all([
    dealershipReadingIds.length > 0
      ? prisma.dealershipReading.findMany({ where: { id: { in: dealershipReadingIds } } })
      : [],
    previousRefs.length > 0
      ? prisma.apartmentConsumptionReport.findMany({
          where: {
            OR: previousRefs.map(ref => ({
              apartmentId: ref.apartmentId,
              monthRef: ref.monthRef,
              yearRef: ref.yearRef,
              ...(ref.utilityType
                ? { utilityType: ref.utilityType as any }
                : { OR: [{ utilityType: null }, { utilityType: { isSet: false } }] } as any),
            } as any)),
            AND: [{ OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } as any],
          } as any,
          include: { lastReading: { select: { reading: true, readAtDate: true } } },
        })
      : [],
  ]);
  const dealershipMap = new Map(dealershipReadings.map(reading => [reading.id, reading]));
  const previousReportMap = new Map(previousReports.map(report => [filipetaReportKey(report.apartmentId, report.monthRef, report.yearRef, report.utilityType), report]));
  // Quantas unidades a conta atende (consumo por economia / média por unidade).
  const unitsByReading = new Map<string, number>();
  for (const drId of dealershipReadingIds) {
    const total = await prisma.apartmentConsumptionReport.count({
      where: { dealershipReadingId: drId, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] } as any,
    } as any);
    unitsByReading.set(drId, Number(total));
  }

  // Verificar alertas ativos para os apartamentos (GlAlarm)
  let alarmCounts: Record<string, number> = {};
  if (apartmentIds.length > 0) {
    // Buscar medidores dos apartamentos
    const meters = await prisma.meter.findMany({
      where: { apartmentId: { in: apartmentIds }, deletedAt: null },
      select: { id: true, apartmentId: true },
    });
    const meterIds = meters.map(m => m.id);
    if (meterIds.length > 0) {
      const alarms = await prisma.glAlarm.findMany({
        where: {
          meterId: { in: meterIds },
          deletedAt: null,
          // Alertas dos últimos 30 dias
          alarmAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
        },
        select: { meterId: true },
      });
      const meterToApartment = new Map(meters.map(m => [m.id, m.apartmentId]));
      for (const alarm of alarms) {
        if (!alarm.meterId) continue;
        const apId = meterToApartment.get(alarm.meterId);
        if (apId) alarmCounts[apId] = (alarmCounts[apId] || 0) + 1;
      }
    }
  }

  // Tipos de medidor de cada unidade (trava: sem medidor de Água Quente/Gás, sem filipeta desse tipo).
  const utilitiesByApartment = await loadApartmentUtilities(apartmentIds);

  return { reportMap, apartmentMap, complexMap, dealershipMap, previousReportMap, unitsByReading, alarmCounts, utilitiesByApartment };
}

/**
 * Insight de gestão é um por destinatário, condomínio e mês. Devolve o motivo
 * quando este job é repetido: já existe um enviado, ou existe outro pendente
 * mais antigo (esse é o "oficial"; escolher sempre o mais antigo evita que
 * duas execuções paralelas mandem cada uma um dos repetidos).
 */
async function findInsightDuplicateReason(job: EmailJobRow): Promise<string | null> {
  const siblings = await prisma.emailJob.findMany({
    where: {
      id: { not: job.id },
      complexId: job.complexId,
      monthRef: job.monthRef,
      yearRef: job.yearRef,
      toEmail: { equals: job.toEmail, mode: 'insensitive' },
      subject: { contains: MANAGEMENT_INSIGHT_PREFIX },
      status: { in: ['pending', 'sent'] },
    },
    select: { id: true, status: true, createdAt: true },
  });
  if (siblings.some(s => s.status === 'sent')) return 'Duplicado: insight do mês já enviado a este destinatário';
  const mine = new Date(job.createdAt).getTime();
  const olderPending = siblings.some(s => {
    const t = new Date(s.createdAt).getTime();
    return t < mine || (t === mine && s.id < job.id);
  });
  return olderPending ? 'Duplicado: outro insight do mês na fila para este destinatário' : null;
}

/**
 * Registra a falha de envio. Falha temporária volta para a fila (até
 * MAX_TRANSIENT_ATTEMPTS); erro definitivo vira "failed" após MAX_ATTEMPTS.
 * `job.attempts` é o valor de antes da reserva (que já somou 1 no banco).
 */
async function recordFailure(job: EmailJobRow, error: string | undefined | null): Promise<JobOutcome> {
  const newAttempts = job.attempts + 1;
  const message = error || 'Erro ao enviar';
  if (isTransientEmailError(message)) {
    const giveUp = newAttempts >= MAX_TRANSIENT_ATTEMPTS;
    await prisma.emailJob.update({
      where: { id: job.id },
      data: {
        status: giveUp ? 'failed' : 'pending',
        errorMessage: giveUp ? message : `Falha temporária (tentativa ${newAttempts}/${MAX_TRANSIENT_ATTEMPTS}), vai tentar de novo: ${message}`,
      },
    });
    return 'transient';
  }
  await prisma.emailJob.update({
    where: { id: job.id },
    data: { status: newAttempts >= MAX_ATTEMPTS ? 'failed' : 'pending', errorMessage: message },
  });
  return 'failed';
}

/**
 * E-mails de HOJE (fuso de São Paulo) que falharam por timeout/conexão voltam
 * para a fila, enquanto ainda têm tentativas. Os de dias anteriores ficam como
 * estão (regra da Giulia: o que é antigo pode já ter sido resolvido). Nunca
 * mexe em job "sent". A filipeta continua passando pela trava de duplicidade.
 */
async function requeueTodaysTransientFailures(): Promise<number> {
  const todaySP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const startOfTodaySP = new Date(`${todaySP}T00:00:00-03:00`);
  const candidates = await prisma.emailJob.findMany({
    where: {
      status: 'failed',
      origin: 'queue',
      createdAt: { gte: startOfTodaySP },
      attempts: { lt: MAX_TRANSIENT_ATTEMPTS },
    },
    select: { id: true, errorMessage: true, attempts: true },
    take: 2000,
  });
  const ids = candidates.filter(c => isTransientEmailError(c.errorMessage)).map(c => c.id);
  if (ids.length === 0) return 0;
  const when = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  let requeued = 0;
  for (const c of candidates) {
    if (!ids.includes(c.id)) continue;
    const res = await prisma.emailJob.updateMany({
      where: { id: c.id, status: 'failed' },
      data: {
        status: 'pending',
        errorMessage: `Reenfileirado automaticamente em ${when} (falha temporária do mesmo dia): ${c.errorMessage || ''}`.slice(0, 1000),
      },
    });
    requeued += res.count;
  }
  return requeued;
}

/** Monta e envia um job. Erros ficam registrados no próprio job (por destinatário). */
async function processJob(job: EmailJobRow, ctx: BatchContext): Promise<JobOutcome> {
  // true assim que o provedor aceitou o e-mail. Se algo falhar DEPOIS disso
  // (ex.: gravar "sent" no banco), o job NÃO pode voltar para "pendente":
  // antes ele voltava e o morador recebia o mesmo e-mail de novo no cron
  // seguinte, sem ninguém ter mexido no sistema.
  let delivered = false;
  const { reportMap, apartmentMap, complexMap, dealershipMap, previousReportMap, unitsByReading, alarmCounts, utilitiesByApartment } = ctx;
  try {
    // Não envia conteúdo de mês antigo (janela de 3 meses): cancela em vez de enviar.
    if (isReferenceCategory((job as any).category) && !isWithinSendWindow((job as any).monthRef, (job as any).yearRef)) {
      await prisma.emailJob.update({
        where: { id: job.id },
        data: {
          status: 'cancelled',
          errorMessage: `Fora da janela de ${SEND_WINDOW_MONTHS} meses (ref. ${(job as any).monthRef}/${(job as any).yearRef})`,
          sentAt: new Date(),
        },
      });
      return 'skipped';
    }

    // Pular emails de domínios internos da empresa (sistema/admin)
    if (isBlockedEmailDomain(job.toEmail)) {
      await prisma.emailJob.update({
        where: { id: job.id },
        data: { status: 'skipped', errorMessage: 'Domínio interno bloqueado', sentAt: new Date() },
      });
      return 'skipped';
    }

    // Reserva o job (trava otimista em attempts): se outra execução em paralelo
    // já pegou este e-mail, não envia de novo.
    const claimed = await prisma.emailJob.updateMany({
      where: { id: job.id, status: 'pending', attempts: job.attempts },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return 'skipped';

    // ── E-mails com template próprio na fila ─────────────────────────────
    // welcome / reset → template transacional; aviso / teste → HTML no payload.
    const jobCategory = (job as any).category as string | undefined;
    const jobPayload = ((job as any).payload || {}) as Record<string, any>;
    let rendered: { subject: string; html: string; text: string } | null = null;
    if (jobCategory === 'welcome' || jobCategory === 'reset') {
      rendered = jobCategory === 'welcome'
        ? buildWelcomeEmail(jobPayload)
        : buildResetPasswordEmail(jobPayload as any);
    } else if (typeof jobPayload.html === 'string' && jobPayload.html) {
      rendered = {
        subject: jobPayload.subject || job.subject,
        html: jobPayload.html,
        text: jobPayload.text || '',
      };
    }

    if (rendered) {
      const templatedResult = await sendEmail({
        to: job.toEmail,
        toName: job.toName || undefined,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        log: { skipLog: true },
      });

      if (templatedResult.success) {
        delivered = true;
        await prisma.emailJob.update({
          where: { id: job.id },
          // Limpa o payload: senha temporária/HTML não ficam guardados depois do envio.
          data: { status: 'sent', sentAt: new Date(), errorMessage: null, payload: null },
        });
        return 'sent';
      } else if (isProviderThrottled(templatedResult.error)) {
        // Limite do provedor: não conta como tentativa, volta pra fila
        await prisma.emailJob.update({ where: { id: job.id }, data: { attempts: { decrement: 1 }, errorMessage: 'Provedor limitou o envio — reprocessar' } });
        return 'throttled';
      } else {
        return recordFailure(job, templatedResult.error);
      }
    }

    if (isManagementInsightJob(job.subject)) {
      if (!job.complexId) {
        await prisma.emailJob.update({ where: { id: job.id }, data: { status: 'failed', errorMessage: 'Insight sem condomínio associado' } });
        return 'failed';
      }

      // Um insight por destinatário por condomínio/mês. Se o gatilho criou
      // jobs repetidos (vários salvamentos ao mesmo tempo), só o mais antigo sai.
      const duplicateReason = await findInsightDuplicateReason(job);
      if (duplicateReason) {
        await prisma.emailJob.update({
          where: { id: job.id },
          data: { status: 'skipped', errorMessage: duplicateReason, sentAt: new Date() },
        });
        return 'skipped';
      }

      const insight = await buildManagementInsightEmail(job.complexId, job.monthRef, job.yearRef, job.toName);
      const insightResult = await sendEmail({
        to: job.toEmail,
        toName: job.toName || undefined,
        subject: cleanManagementInsightSubject(job.subject),
        html: insight.html,
        text: insight.text,
        log: { skipLog: true }, // o próprio job registra o envio
      });
      if (insightResult.success) {
        delivered = true;
        await prisma.emailJob.update({ where: { id: job.id }, data: { status: 'sent', sentAt: new Date() } });
        return 'sent';
      } else if (isProviderThrottled(insightResult.error)) {
        // Limite do provedor: não conta como tentativa, volta pra fila
        await prisma.emailJob.update({ where: { id: job.id }, data: { attempts: { decrement: 1 }, errorMessage: 'Provedor limitou o envio — reprocessar' } });
        return 'throttled';
      } else {
        return recordFailure(job, insightResult.error);
      }
    }

    const report = job.apartmentConsumptionReportId ? reportMap.get(job.apartmentConsumptionReportId) : null;
    const apartment = job.apartmentId ? apartmentMap.get(job.apartmentId) : null;
    const complex = job.complexId ? complexMap.get(job.complexId) : null;

    if (!report || !apartment || !complex) {
      await prisma.emailJob.update({
        where: { id: job.id },
        data: { status: 'failed', errorMessage: 'Dados do relatório/apartamento não encontrados' },
      });
      return 'failed';
    }

    const blockReason = filipetaBlockReason(report.utilityType, apartment.id, utilitiesByApartment)
      ?? await filipetaDuplicateReason(job, report.utilityType);
    if (blockReason) {
      await prisma.emailJob.update({
        where: { id: job.id },
        data: { status: 'cancelled', errorMessage: blockReason, sentAt: new Date() },
      });
      return 'skipped';
    }

    const blockName = apartment.block?.name || '';
    const alertCount = alarmCounts[job.apartmentId || ''] || 0;
    const dealership = report.dealershipReadingId ? dealershipMap.get(report.dealershipReadingId) : null;
    const previousRef = previousMonthOf(job.monthRef, job.yearRef);
    const previousReport = job.apartmentId
      ? previousReportMap.get(filipetaReportKey(job.apartmentId, previousRef.monthRef, previousRef.yearRef, report.utilityType))
      : null;
    const unitsCount = report.dealershipReadingId ? (unitsByReading.get(report.dealershipReadingId) ?? null) : null;

    // Análise de consumo histórico — SEMPRE da mesma utilidade
    // (antes o gás era comparado com o consumo de água da unidade).
    let analysis = undefined;
    try {
      analysis = await getConsumptionAnalysis(
        job.apartmentId || apartment.id,
        report.id,
        currentConsumptionOf(report),
        report.utilityType || null,
      );
    } catch (e) {
      console.warn(`[EmailCron] Erro ao buscar análise para apt ${apartment.id}:`, e);
    }

    const { subject, html, text } = generateFilipetaEmail(buildFilipetaData({
      residentName: job.toName || null,
      apartmentName: apartment.name || '',
      blockName,
      complexName: complex.socialName || '',
      monthRef: job.monthRef,
      yearRef: job.yearRef,
      report,
      dealership,
      previousReport,
      unitsCount,
      analysis,
      alertCount,
      // Reenvio corrigido: marcado pelo Field (subject com ERRATA) ou por payload.errata
      isErrata: !!jobPayload?.errata || /errata/i.test(String(job.subject || '')),
    }));

    const result = await sendEmail({
      to: job.toEmail,
      toName: job.toName || undefined,
      subject,
      html,
      text,
      log: { skipLog: true }, // o próprio job registra o envio
    });

    if (result.success) {
      delivered = true;
      await prisma.emailJob.update({
        where: { id: job.id },
        data: { status: 'sent', sentAt: new Date() },
      });
      return 'sent';
    } else if (isProviderThrottled(result.error)) {
      // Limite do provedor: não conta como tentativa, volta pra fila
      await prisma.emailJob.update({ where: { id: job.id }, data: { attempts: { decrement: 1 }, errorMessage: 'Provedor limitou o envio — reprocessar' } });
      return 'throttled';
    } else {
      return recordFailure(job, result.error);
    }
  } catch (err: any) {
    console.error(`[EmailCron] Erro no job ${job.id}:`, err?.message);
    if (delivered) {
      // Já foi entregue: registra como enviado (tenta de novo) e nunca reenfileira.
      await prisma.emailJob.update({
        where: { id: job.id },
        data: { status: 'sent', sentAt: new Date(), errorMessage: `Enviado; erro depois do envio: ${err?.message || 'desconhecido'}` },
      }).catch(() => {});
      return 'sent';
    }
    // Erro antes do envio (ex.: banco lento ao montar a filipeta). Se o
    // próprio registro também falhar, o job fica "pending" e volta no próximo cron.
    return recordFailure(job, err?.message || 'Erro inesperado').catch(() => 'transient' as JobOutcome);
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  // ── Autenticação ──────────────────────────────────────────────────────────
  // O Vercel Cron NÃO envia Authorization: ele invoca a rota via GET com o
  // header 'x-vercel-cron' (<schedule>). Com CRON_SECRET configurado e só o
  // Bearer aceito, toda invocação do cron tomava 401 e a fila nunca rodava
  // (bug real: Filipetas não eram enviadas aos moradores).
  // - Chamada do Vercel Cron (x-vercel-cron presente) → autorizada
  // - Chamada externa/ manual → exige Bearer CRON_SECRET (se configurado)
  const cronSecret = process.env.CRON_SECRET;
  const isVercelCron = !!req.headers.get('x-vercel-cron');
  if (cronSecret && !isVercelCron) {
    const authHeader = req.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (token !== cronSecret) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  } else if (!cronSecret) {
    console.warn('[EmailCron] CRON_SECRET não configurado — executando sem autenticação.');
  }

  console.log(`[EmailCron] Heartbeat: ${new Date().toISOString()} - Iniciando processamento de fila.`);

  if (!isEmailConfigured()) {
    console.warn('[EmailCron] SMTP não configurado — pulando execução.');
    return NextResponse.json({ skipped: true, reason: 'email_not_configured' });
  }

  try {
    const runStartedAt = Date.now();
    const seen = new Set<string>();
    let processed = 0;
    let sent = 0;
    let failed = 0;
    let skipped = 0;
    let retrying = 0;
    let throttled = false;
    let unstable = false;
    let consecutiveTransient = 0;
    const timeLeft = () => Date.now() - runStartedAt < RUN_BUDGET_MS;

    let requeued = 0;
    try {
      requeued = await requeueTodaysTransientFailures();
      if (requeued > 0) console.log(`[EmailCron] ${requeued} e-mail(s) de hoje com falha temporária voltaram para a fila.`);
    } catch (e: any) {
      console.warn('[EmailCron] Não foi possível reenfileirar as falhas temporárias de hoje:', e?.message);
    }

    // Esvazia a fila: puxa lotes até não sobrar pendente (ou o tempo acabar).
    while (!throttled && !unstable && timeLeft()) {
      // Prioridade: reset/boas-vindas saem antes das filipetas (ver email-queue.ts).
      const pendingJobs = await prisma.emailJob.findMany({
        where: {
          status: 'pending',
          attempts: { lt: MAX_TRANSIENT_ATTEMPTS },
          ...(seen.size > 0 ? { id: { notIn: [...seen] } } : {}),
        },
        orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
        take: MAX_BATCH,
      });
      if (pendingJobs.length === 0) break;
      pendingJobs.forEach(job => seen.add(job.id));

      const ctx = await loadBatchContext(pendingJobs);

      // Pool de envio paralelo: CONCURRENCY e-mails ao mesmo tempo, sem espera.
      let cursor = 0;
      const worker = async () => {
        while (!throttled && !unstable && timeLeft() && cursor < pendingJobs.length) {
          const job = pendingJobs[cursor++];
          const outcome = await processJob(job, ctx);
          processed++;
          if (outcome === 'transient') {
            retrying++;
            if (++consecutiveTransient >= MAX_CONSECUTIVE_TRANSIENT) {
              unstable = true;
              console.warn('[EmailCron] Várias falhas temporárias seguidas (timeout/conexão); o restante fica para a próxima execução.');
            }
          } else if (outcome === 'sent' || outcome === 'skipped') consecutiveTransient = 0;
          if (outcome === 'sent') sent++;
          else if (outcome === 'failed') failed++;
          else if (outcome === 'skipped') skipped++;
          else if (outcome === 'throttled') {
            throttled = true;
            console.warn('[EmailCron] Provedor limitou o envio; o restante fica para a próxima execução.');
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pendingJobs.length) }, worker));
    }

    console.log(`[EmailCron] Processados: ${processed}, enviados: ${sent}, falhas: ${failed}, a tentar de novo: ${retrying}, pulados: ${skipped}, reenfileirados hoje: ${requeued}, limitado: ${throttled}, instável: ${unstable}, ${Date.now() - runStartedAt}ms`);
    return NextResponse.json({ processed, sent, failed, retrying, skipped, requeued, throttled, unstable });
  } catch (error: any) {
    console.error('[EmailCron] Erro fatal:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
