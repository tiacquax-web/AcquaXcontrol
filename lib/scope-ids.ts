import prisma from '@/lib/prisma';

/**
 * PERF: resolve escopos (empresa → condomínios → blocos → apartamentos) em
 * listas de IDs, para trocar filtros RELACIONAIS do Prisma por filtros
 * ESCALARES indexados.
 *
 * Por quê: no MongoDB, um filtro como
 *   `{ apartment: { block: { complexId: X } } }`
 * obriga o Prisma a fazer $lookup em CADA documento da coleção antes de
 * filtrar (COLLSCAN). Em ApartmentConsumptionReport (~360k docs) isso custa
 * dezenas de segundos e sobrecarrega o banco. Já `{ apartmentId: { in: [...] } }`
 * usa índice e responde em milissegundos.
 *
 * Equivalência: um filtro relacional do Prisma NÃO considera `deletedAt` dos
 * registros relacionados (o soft-delete global só se aplica à coleção
 * consultada). Por isso usamos `findRaw`, que não passa pelo filtro global de
 * soft-delete — o resultado é exatamente o mesmo conjunto do filtro relacional.
 */

function idsFrom(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  for (const row of rows as any[]) {
    const id = row?._id;
    if (typeof id === 'string') out.push(id);
    else if (id && typeof id === 'object' && typeof id.$oid === 'string') out.push(id.$oid);
  }
  return out;
}

/** IDs de condomínios de uma ou mais empresas (inclui arquivados). */
export async function complexIdsOfCompanies(companyIds: string[]): Promise<string[]> {
  const ids = [...new Set(companyIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await prisma.complex.findRaw({
    filter: { companyId: { $in: ids } },
    options: { projection: { _id: 1 } },
  });
  return idsFrom(rows);
}

/** IDs de blocos de um ou mais condomínios (inclui arquivados). */
export async function blockIdsOfComplexes(complexIds: string[]): Promise<string[]> {
  const ids = [...new Set(complexIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await prisma.block.findRaw({
    filter: { complexId: { $in: ids } },
    options: { projection: { _id: 1 } },
  });
  return idsFrom(rows);
}

/** IDs de apartamentos de um ou mais blocos (inclui arquivados). */
export async function apartmentIdsOfBlocks(blockIds: string[]): Promise<string[]> {
  const ids = [...new Set(blockIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await prisma.apartment.findRaw({
    filter: { blockId: { $in: ids } },
    options: { projection: { _id: 1 } },
  });
  return idsFrom(rows);
}

/** Equivalente escalar de `{ apartment: { block: { complexId: { in } } } }`. */
export async function apartmentIdsOfComplexes(complexIds: string[]): Promise<string[]> {
  return apartmentIdsOfBlocks(await blockIdsOfComplexes(complexIds));
}

/** Equivalente escalar de `{ apartment: { block: { complex: { companyId: { in } } } } }`. */
export async function apartmentIdsOfCompanies(companyIds: string[]): Promise<string[]> {
  return apartmentIdsOfComplexes(await complexIdsOfCompanies(companyIds));
}
