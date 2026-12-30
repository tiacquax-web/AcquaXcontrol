/**
 * app/api/cron/daily-activity-report/route.ts
 *
 * Resumo diário do que foi cadastrado/alterado no sistema, enviado por e-mail
 * todos os dias às 19h30 (BRT).
 *
 * O cron passa a cada 15 min entre 19h e 23h45 (BRT) — vercel.json, em UTC.
 * A primeira passagem a partir das 19h30 envia; as seguintes só tentam de novo
 * se o resumo do dia ainda não foi entregue ao servidor de e-mail. A Vercel não
 * repete cron que falhou, então uma única passagem perdia o resumo do dia.
 *
 * Seções:
 *   1. Usuários criados e atualizados no dia (com quem fez a alteração)
 *   2. Condomínios criados e atualizados no dia (com quem fez a alteração)
 *   3. E-mails: enviados, na fila, falhados e ignorados (por categoria)
 *   4. Relatórios de consumo gerados no dia (contexto das filipetas)
 *
 * Autenticação: igual aos outros crons — header do Vercel Cron ou
 * Authorization: Bearer <CRON_SECRET>.
 *
 * Destinatários: adm@acquaxdobrasil.com.br, ou env DAILY_REPORT_TO
 * (lista separada por vírgula) para trocar/adicionar.
 * Padrão: giulia.melo@acquaxdobrasil.com.br
 */

import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { sendEmail, isEmailConfigured } from '@/lib/services/email-service';
import { montarResumo, montarHtml, textoPlano, dataBRT, inicioDoDiaBRT, DESTINATARIOS_PADRAO } from '@/lib/services/daily-activity-report';

export const runtime = 'nodejs';
export const maxDuration = 300;
export const dynamic = 'force-dynamic';

/** Minutos depois da meia-noite (BRT) em que o resumo pode sair: 19h30. */
const MINUTO_DE_ENVIO = 19 * 60 + 30;

/** Até as 20h, seção com erro espera a próxima passagem; depois, sai incompleto com aviso. */
const MINUTO_ACEITA_INCOMPLETO = 20 * 60;

/** Quem já recebeu o resumo de hoje (sendEmail registra cada envio em EmailJob). */
async function jaEnviados(assunto: string, inicio: Date): Promise<Set<string>> {
  const envios = await prisma.emailJob.findMany({
    where: { status: 'sent', createdAt: { gte: inicio }, subject: assunto },
    select: { toEmail: true },
  });
  return new Set(envios.map((e) => e.toEmail));
}

async function autorizado(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  const isVercelCron = Boolean(req.headers.get('x-vercel-cron'));
  if (!secret) return true; // sem segredo configurado: roda como os outros crons
  if (isVercelCron) return true;
  const auth = req.headers.get('authorization') || '';
  return auth === `Bearer ${secret}`;
}

export async function GET(req: NextRequest): Promise<Response> {
  if (!(await autorizado(req))) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }

  try {
    if (!isEmailConfigured()) {
      return NextResponse.json({ error: 'SMTP não configurado' }, { status: 503 });
    }

    const agora = new Date();
    const inicio = inicioDoDiaBRT(agora);
    if (agora.getTime() - inicio.getTime() < MINUTO_DE_ENVIO * 60_000) {
      return NextResponse.json({ ok: true, ignorado: 'antes das 19h30' });
    }

    const destinatarios = (process.env.DAILY_REPORT_TO || '')
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean);
    const para = destinatarios.length ? destinatarios : DESTINATARIOS_PADRAO;

    const assunto = `Resumo do dia ${dataBRT(agora)} | AcquaXcontrol`;
    const enviados = await jaEnviados(assunto, inicio);
    let faltam = para.filter((to) => !enviados.has(to));
    if (!faltam.length) {
      return NextResponse.json({ ok: true, ignorado: 'resumo de hoje já enviado' });
    }

    const resumo = await montarResumo();
    if (resumo.secoesComErro.length && agora.getTime() - inicio.getTime() < MINUTO_ACEITA_INCOMPLETO * 60_000) {
      return NextResponse.json({ ok: false, incompleto: resumo.secoesComErro }, { status: 503 });
    }
    // O incompleto sai uma vez só, com outro assunto; se depois o resumo ficar
    // completo, ele ainda é enviado.
    const incompleto = resumo.secoesComErro.length > 0;
    const assuntoEnvio = incompleto ? `${assunto} (incompleto)` : assunto;
    if (incompleto) {
      const avisados = await jaEnviados(assuntoEnvio, inicio);
      faltam = faltam.filter((to) => !avisados.has(to));
      if (!faltam.length) {
        return NextResponse.json({ ok: false, incompleto: resumo.secoesComErro }, { status: 503 });
      }
    }
    const html = montarHtml(resumo);
    const text = textoPlano(resumo);

    const envios = [];
    for (const to of faltam) {
      const r = await sendEmail({ to, subject: assuntoEnvio, html, text });
      envios.push({ to, ...r });
      if (r.success) console.log('[DailyActivityReport] enviado:', assuntoEnvio);
      else console.error('[DailyActivityReport] falhou, tenta de novo em 15 min:', r.error);
    }

    return NextResponse.json({
      ok: envios.every((e) => e.success),
      destinatarios: faltam,
      envios,
      resumo: {
        usuariosCriados: resumo.usuariosCriados.length,
        usuariosAtualizados: resumo.usuariosAtualizados.length,
        condominiosCriados: resumo.condominiosCriados.length,
        condominiosAtualizados: resumo.condominiosAtualizados.length,
        emails: resumo.jobs.length,
        emailsEnviados: resumo.jobs.filter((j) => j.status === 'sent').length,
        emailsFalhados: resumo.falhas.length,
        emailsNaFila: resumo.pendentes,
        relatorios: resumo.relatorios.reduce((s, x) => s + x._count._all, 0),
      },
    });
  } catch (error: any) {
    console.error('[DailyActivityReport] erro:', error);
    return NextResponse.json({ error: error?.message || 'Erro interno' }, { status: 500 });
  }
}
