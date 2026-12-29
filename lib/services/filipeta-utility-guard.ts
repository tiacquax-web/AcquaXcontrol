/**
 * lib/services/filipeta-utility-guard.ts
 *
 * Trava de segurança das filipetas: uma unidade só recebe extrato de Água
 * Quente (ou Gás) se tiver um medidor ativo desse tipo.
 *
 * Por quê: depois da migração Gás → Água Quente do Livre-Wish Panambi, uma
 * moradora de um bloco sem água quente recebeu filipeta de água quente. A
 * conta por unidade estava marcada como água quente, mas a unidade não tem
 * esse medidor. Com esta trava, o e-mail é cancelado (com o motivo registrado
 * no próprio job) em vez de ir para o morador.
 *
 * Água fria e energia não passam pela trava: há condomínios antigos com contas
 * de água sem medidor cadastrado, e energia não usa medidor no sistema.
 */

import prisma from '@/lib/prisma';
import { toUtilityKey, utilityFromText, UTILITY_LABELS, type UtilityKey } from '@/lib/utility-types';

const GUARDED: UtilityKey[] = ['hot_water', 'gas'];

export function isInactiveMeterStatus(status: string | null | undefined): boolean {
  const v = String(status ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!v) return false;
  return /^(inativ|desativ|substitu|retirad|removid|baixad|inactive|disabled)/.test(v);
}

/** Tipos de medição que cada unidade tem (medidores ativos). Medidor sem tipo conta como água fria. */
export async function loadApartmentUtilities(apartmentIds: string[]): Promise<Map<string, Set<UtilityKey>>> {
  const ids = [...new Set(apartmentIds.filter(Boolean))];
  const result = new Map<string, Set<UtilityKey>>();
  if (ids.length === 0) return result;

  const meters = await prisma.meter.findMany({
    where: { apartmentId: { in: ids }, deletedAt: null },
    select: { apartmentId: true, typeMeterId: true, status: true },
  });
  const typeIds = [...new Set(meters.map(m => m.typeMeterId).filter(Boolean))] as string[];
  // findRaw: inclui tipos excluídos depois (o medidor pode apontar para um deles).
  const rawTypes = typeIds.length === 0 ? [] : ((await prisma.typeMeter.findRaw({
    filter: { _id: { $in: typeIds } },
    options: { projection: { _id: 1, name: 1, acronym: 1 } },
  })) as unknown as Array<{ _id: string; name?: string; acronym?: string }>);
  const typeById = new Map(rawTypes.map(t => [String(t._id), utilityFromText(t.name) ?? utilityFromText(t.acronym)]));

  for (const m of meters) {
    if (!m.apartmentId) continue;
    // Medidor inativado/substituído/retirado não dá direito a filipeta do tipo.
    if (isInactiveMeterStatus(m.status)) continue;
    const utility = m.typeMeterId ? (typeById.get(m.typeMeterId) ?? null) : 'water';
    if (!utility) continue;
    if (!result.has(m.apartmentId)) result.set(m.apartmentId, new Set());
    result.get(m.apartmentId)!.add(utility);
  }
  return result;
}

/**
 * Motivo para NÃO enviar a filipeta, ou null quando pode enviar.
 * Só bloqueia Água Quente e Gás quando a unidade não tem medidor desse tipo.
 */
export function filipetaBlockReason(
  utilityType: string | null | undefined,
  apartmentId: string | null | undefined,
  utilitiesByApartment: Map<string, Set<UtilityKey>>,
): string | null {
  if (!utilityType || !apartmentId) return null;
  const utility = toUtilityKey(utilityType);
  if (!GUARDED.includes(utility)) return null;
  if (utilitiesByApartment.get(apartmentId)?.has(utility)) return null;
  return `Unidade sem medidor de ${UTILITY_LABELS[utility]}: filipeta não enviada`;
}

/**
 * Filipeta repetida: o mesmo destinatário já recebeu a filipeta desta unidade,
 * deste mês e deste tipo (Água Fria/Quente/Gás/Energia) por outro job.
 *
 * Acontece quando a conta é reimportada ou regerada: as contas por unidade são
 * recriadas com ids novos e ganham jobs novos, e o morador recebia o mesmo
 * extrato de novo. Errata (reenvio corrigido marcado de propósito) passa.
 */
export async function filipetaDuplicateReason(job: {
  id: string;
  toEmail: string;
  apartmentId?: string | null;
  monthRef: string;
  yearRef: string;
  subject?: string | null;
  payload?: unknown;
}, utilityType: string | null | undefined): Promise<string | null> {
  if (!job.apartmentId) return null;
  const payload = (job.payload || {}) as Record<string, unknown>;
  // Errata e reenvio pedido pelo botão "Reenviar filipetas" passam.
  if (payload.errata || payload.resend || /errata/i.test(String(job.subject || ''))) return null;

  const siblings = await prisma.emailJob.findMany({
    where: {
      id: { not: job.id },
      apartmentId: job.apartmentId,
      monthRef: job.monthRef,
      yearRef: job.yearRef,
      toEmail: { equals: job.toEmail, mode: 'insensitive' },
      status: 'sent',
      apartmentConsumptionReportId: { not: null },
    },
    select: { apartmentConsumptionReportId: true },
  });
  const reportIds = [...new Set(siblings.map(s => s.apartmentConsumptionReportId).filter(Boolean))] as string[];
  if (reportIds.length === 0) return null;

  // findRaw: inclui contas excluídas/substituídas (o envio anterior conta igual).
  const reports = (await prisma.apartmentConsumptionReport.findRaw({
    filter: { _id: { $in: reportIds } },
    options: { projection: { _id: 1, utilityType: 1 } },
  })) as unknown as Array<{ _id: string; utilityType?: string | null }>;
  const mine = toUtilityKey(utilityType);
  if (reports.some(r => toUtilityKey(r.utilityType) === mine)) {
    return `Duplicado: filipeta de ${UTILITY_LABELS[mine]} ${job.monthRef}/${job.yearRef} já enviada a este destinatário`;
  }
  return null;
}
