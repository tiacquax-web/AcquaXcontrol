import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import { validateUserSession } from '@/lib/users';
import { getUserContextsForActionOnEntity } from '@/lib/userContexts';
import { findApartmentRecipientsBatch } from '@/lib/services/notification-recipients';
import { isBlockedEmailDomain } from '@/lib/services/filipeta-email-dispatcher';
import { filipetaBlockReason, loadApartmentUtilities } from '@/lib/services/filipeta-utility-guard';
import { scheduleEmailQueueProcessing } from '@/lib/services/email-queue-trigger';
import { utilityLabel } from '@/lib/utility-types';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * POST /api/user/resend-filipeta
 * Body: { reportIds: string[] }
 *
 * Reenvio INTENCIONAL da filipeta (botão "Reenviar filipetas" na conta).
 * A filipeta sai uma vez quando a conta é gerada; este é o único caminho de
 * reenvio. Cria um job novo por destinatário, marcado como reenvio
 * (payload.resend), que passa pela trava de duplicidade. A trava de medidor
 * continua valendo: unidade sem medidor de Água Quente/Gás não recebe.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const { userId, error: sessionError, status: sessionStatus } = await validateUserSession(req);
    if (sessionError || !userId) return NextResponse.json({ error: sessionError || 'Não autorizado' }, { status: sessionStatus || 401 });

    const body = await req.json().catch(() => ({}));
    const reportIds: string[] = Array.isArray(body?.reportIds) ? [...new Set(body.reportIds.map((x: unknown) => String(x)).filter(Boolean))] as string[] : [];
    if (reportIds.length === 0) return NextResponse.json({ error: 'Selecione ao menos uma unidade.' }, { status: 400 });
    if (reportIds.length > 2000) return NextResponse.json({ error: 'Selecione no máximo 2000 unidades por vez.' }, { status: 400 });

    const reports = await prisma.apartmentConsumptionReport.findMany({
      where: { id: { in: reportIds } },
      select: {
        id: true, apartmentId: true, utilityType: true, dealershipReadingId: true,
        apartment: { select: { name: true } },
        DealershipReading: { select: { complexId: true, monthRef: true, yearRef: true, type: true } },
      },
    });
    if (reports.length === 0) return NextResponse.json({ error: 'Contas não encontradas.' }, { status: 404 });

    const complexIds = [...new Set(reports.map(r => r.DealershipReading?.complexId).filter(Boolean))] as string[];
    const complexes = await prisma.complex.findMany({ where: { id: { in: complexIds } }, select: { id: true, companyId: true } });
    const contexts = await getUserContextsForActionOnEntity(userId, 'apartmentConsumptionReport', 'update');
    const allowed = complexes.every(c => contexts.system
      || contexts.complexIds.includes(c.id)
      || (!!c.companyId && contexts.companyIds.includes(c.companyId)));
    if (!allowed) return NextResponse.json({ error: 'Você não tem permissão para reenviar filipetas deste condomínio.' }, { status: 403 });

    const apartmentIds = [...new Set(reports.map(r => r.apartmentId).filter(Boolean))] as string[];
    const [recipientsByApartment, utilitiesByApartment] = await Promise.all([
      findApartmentRecipientsBatch(apartmentIds),
      loadApartmentUtilities(apartmentIds),
    ]);

    const now = new Date();
    const jobs: Prisma.EmailJobCreateManyInput[] = [];
    let semMedidor = 0;
    let semEmail = 0;
    for (const r of reports) {
      if (!r.apartmentId || !r.DealershipReading || !r.dealershipReadingId) continue;
      if (filipetaBlockReason(r.utilityType, r.apartmentId, utilitiesByApartment)) { semMedidor++; continue; }
      const recipients = (recipientsByApartment.get(r.apartmentId) ?? []).filter(x => x.email && !isBlockedEmailDomain(x.email));
      if (recipients.length === 0) { semEmail++; continue; }
      const dr = r.DealershipReading;
      for (const rec of recipients) {
        jobs.push({
          apartmentConsumptionReportId: r.id,
          dealershipReadingId: r.dealershipReadingId,
          toEmail: rec.email,
          toName: rec.name,
          subject: `Filipeta ${utilityLabel(r.utilityType || dr.type)} ${dr.monthRef}/${dr.yearRef} - ${r.apartment?.name ?? ''}`,
          monthRef: dr.monthRef,
          yearRef: dr.yearRef || '',
          complexId: dr.complexId,
          apartmentId: r.apartmentId,
          category: 'filipeta',
          status: 'pending',
          payload: { resend: true, resendAt: now.toISOString() },
          createdByUserId: userId,
        });
      }
    }

    if (jobs.length > 0) {
      await prisma.emailJob.createMany({ data: jobs });
      scheduleEmailQueueProcessing(req, `resend-filipeta:${userId}`);
    }

    return NextResponse.json({ queued: jobs.length, units: reports.length - semMedidor - semEmail, semMedidor, semEmail });
  } catch (error) {
    console.error('[resend-filipeta]', error);
    return NextResponse.json({ error: 'Erro ao reenviar as filipetas.' }, { status: 500 });
  }
}
