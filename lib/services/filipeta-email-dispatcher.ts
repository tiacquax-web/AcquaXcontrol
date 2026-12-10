/**
 * lib/services/filipeta-email-dispatcher.ts
 *
 * Cria EmailJobs para todos os moradores com email cadastrado
 * quando uma nova leitura de concessionária é processada.
 */

import prisma from '@/lib/prisma';
import { findApartmentRecipients, findApartmentRecipientsBatch } from '@/lib/services/notification-recipients';
import { filipetaBlockReason, loadApartmentUtilities } from '@/lib/services/filipeta-utility-guard';
import { utilityLabel } from '@/lib/utility-types';

const BLOCKED_DOMAINS = [
  'acquaxdobrasil.com.br',
  'acquaxcontrol.com.br',
  'acquaxcontrol.com',
  'acquax.com',
  'acquax.com.br',
];

/**
 * Texto gravado no job quando ele volta para a fila, para o painel de e-mails
 * mostrar por que e por quem houve uma nova tentativa.
 */
async function requeueNote(reason: string, userId?: string | null): Promise<string> {
  let who = 'sistema';
  if (userId) {
    const u = await prisma.user.findFirst({ where: { id: userId }, select: { name: true, email: true } }).catch(() => null);
    who = u?.name || u?.email || userId;
  }
  const when = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  return `Reenfileirado: ${reason} por ${who} em ${when}`;
}

export function isBlockedEmailDomain(email: string): boolean {
  if (!email) return true;
  const lower = email.toLowerCase().trim();
  const domain = lower.split('@')[1];
  if (!domain) return true;
  
  // Bloqueia se o domínio for um dos internos da AcquaX
  const isInternalDomain = BLOCKED_DOMAINS.some(blocked =>
    domain === blocked || domain.endsWith('.' + blocked)
  );

  // Se o e-mail contiver "acquax" no domínio, bloqueia (ex: @acquax.com.br)
  // Mas permite se for apenas no nome do usuário em um domínio público (ex: acquax_teste@gmail.com)
  if (isInternalDomain || domain.includes('acquax')) return true;
  
  return false;
}

export async function createEmailJobsForDealershipReading(
  dealershipReadingId: string,
  createdByUserId?: string,
): Promise<{ created: number; skipped: number; total: number }> {
  const dealershipReading = await prisma.dealershipReading.findUnique({
    where: { id: dealershipReadingId },
    select: {
      id: true,
      complexId: true,
      monthRef: true,
      yearRef: true,
      readingDate: true,
      readingDateNext: true,
      type: true,
    },
  });

  if (!dealershipReading) return { created: 0, skipped: 0, total: 0 };

  const reports = await prisma.apartmentConsumptionReport.findMany({
    where: { 
      dealershipReadingId, 
      OR: [
        { deletedAt: null },
        { deletedAt: { isSet: false } },
      ],
    },
    include: {
      apartment: {
        select: { id: true, name: true, block: { select: { name: true } } },
      },
    },
  });

  if (reports.length === 0) return { created: 0, skipped: 0, total: 0 };

  // Só tenta de novo o que FALHOU. Antes isto voltava para "pendente" todos os
  // jobs da conta, inclusive os já enviados: qualquer reimportação, geração de
  // relatórios ou clique em "Disparar Emails" reenviava a filipeta para todas as
  // unidades da conta (foi assim que moradores receberam e-mail sem ninguém ter
  // mexido na unidade deles). Reenvio de uma unidade corrigida continua pelo
  // salvamento individual (createEmailJobForReport).
  await prisma.emailJob.updateMany({
    where: { dealershipReadingId, status: 'failed' },
    data: { status: 'pending', attempts: 0, errorMessage: await requeueNote('nova tentativa após falha (importação/geração da conta)', createdByUserId), sentAt: null },
  });

  const existingJobs = await prisma.emailJob.findMany({
    where: { dealershipReadingId },
    select: { id: true, apartmentConsumptionReportId: true },
  });

  const existingReportIds = new Set(existingJobs.map(j => j.apartmentConsumptionReportId).filter(Boolean));

  let created = 0;
  const jobBatch: any[] = [];

  // Uma consulta só para os destinatários de todos os apartamentos (antes era
  // uma consulta sequencial por relatório, o que somava minutos em importações grandes).
  const pendingReports = reports.filter(
    r => r.apartmentId && r.apartment && !existingReportIds.has(r.id),
  );
  const recipientsByApartment = await findApartmentRecipientsBatch(
    pendingReports.map(r => r.apartmentId as string),
  );
  const utilitiesByApartment = await loadApartmentUtilities(pendingReports.map(r => r.apartmentId as string));
  let skipped = 0;

  for (const report of pendingReports) {
    if (!report.apartmentId || !report.apartment) continue;
    if (existingReportIds.has(report.id)) continue;
    // Unidade sem medidor de Água Quente/Gás não recebe filipeta desse tipo.
    if (filipetaBlockReason(report.utilityType, report.apartmentId, utilitiesByApartment)) {
      skipped++;
      existingReportIds.add(report.id);
      continue;
    }

    const recipients = recipientsByApartment.get(report.apartmentId) ?? [];
    const validRecipients = recipients.filter(r => r.email && !isBlockedEmailDomain(r.email));

    for (const recipient of validRecipients) {
      jobBatch.push({
        apartmentConsumptionReportId: report.id,
        dealershipReadingId,
        toEmail: recipient.email,
        toName: recipient.name,
        subject: `Filipeta ${utilityLabel(report.utilityType || dealershipReading.type)} ${dealershipReading.monthRef}/${dealershipReading.yearRef} - ${report.apartment.name}`,
        monthRef: dealershipReading.monthRef,
        yearRef: dealershipReading.yearRef || '',
        complexId: dealershipReading.complexId,
        apartmentId: report.apartmentId,
        status: 'pending',
        createdByUserId: createdByUserId || null,
      });
    }
    existingReportIds.add(report.id);
  }

  if (jobBatch.length > 0) {
    await prisma.emailJob.createMany({ data: jobBatch });
    created += jobBatch.length;
  }

  return { created, skipped, total: reports.length };
}

/**
 * Cria o job para o relatório salvo individualmente e envia IMEDIATAMENTE por SMTP.
 */
export async function createEmailJobForReport(
  reportId: string,
  createdByUserId?: string,
): Promise<{ created: number; skipped: number; total: number }> {
  const report = await prisma.apartmentConsumptionReport.findUnique({
    where: { id: reportId },
    include: {
      lastReading: { select: { reading: true, readAtDate: true, nextReadingDate: true } },
      DealershipReading: true,
      apartment: {
        include: {
          block: { select: { name: true } },
        },
      },
    },
  });

  if (!report || !report.apartmentId || !report.dealershipReadingId || !report.DealershipReading) {
    return { created: 0, skipped: 0, total: 0 };
  }

  const utilitiesByApartment = await loadApartmentUtilities([report.apartmentId]);
  if (filipetaBlockReason(report.utilityType, report.apartmentId, utilitiesByApartment)) {
    return { created: 0, skipped: 1, total: 0 };
  }

  const recipients = await findApartmentRecipients(report.apartmentId);
  const validRecipients = recipients.filter(r => r.email && !isBlockedEmailDomain(r.email));

  if (validRecipients.length === 0) {
    return { created: 0, skipped: 0, total: 0 };
  }

  let created = 0;
  let skippedAlreadySent = 0;
  for (const recipient of validRecipients) {
    const jobsForRecipient = await prisma.emailJob.findMany({
      where: {
        apartmentConsumptionReportId: report.id,
        toEmail: recipient.email,
      },
      select: { id: true, status: true },
    });
    // Já recebeu esta filipeta: NÃO reenvia. Antes, cada salvamento da conta
    // (inclusive "Salvar todos" na tela da conta, que salva todas as linhas)
    // voltava o job enviado para "pendente" e o morador recebia de novo a
    // cada edição (moradora do Living Wish Panamby recebeu 3 dias seguidos).
    if (jobsForRecipient.some(j => j.status === 'sent')) {
      skippedAlreadySent++;
      continue;
    }
    // Um já na fila basta.
    if (jobsForRecipient.some(j => j.status === 'pending')) continue;
    const existing = jobsForRecipient[0] ?? null;

    const subject = `Filipeta ${utilityLabel(report.utilityType || report.DealershipReading.type)} ${report.DealershipReading.monthRef}/${report.DealershipReading.yearRef} - ${report.apartment.name}`;
    
    if (!existing) {
      const newJob = await prisma.emailJob.create({
        data: {
          apartmentConsumptionReportId: report.id,
          dealershipReadingId: report.dealershipReadingId,
          toEmail: recipient.email,
          toName: recipient.name,
          subject,
          monthRef: report.DealershipReading.monthRef,
          yearRef: report.DealershipReading.yearRef || '',
          complexId: report.DealershipReading.complexId,
          apartmentId: report.apartmentId,
          status: 'pending',
          createdByUserId: createdByUserId || null,
        },
      });
      created++;
    } else {
      await prisma.emailJob.update({
        where: { id: existing.id },
        data: { status: 'pending', attempts: 0, errorMessage: await requeueNote('nova tentativa após falha (conta salva)', createdByUserId), sentAt: null },
      });
    }

    // O envio é feito por /api/cron/send-pending-emails, disparado logo após
    // o salvamento, em paralelo e sem intervalo entre e-mails.
  }

  return { created, skipped: skippedAlreadySent, total: validRecipients.length };
}
