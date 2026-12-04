/**
 * "Gavetas" de leituras antigas.
 *
 * Leituras automáticas (IoT) antigas saem da coleção principal `Readings` e vão
 * para `ReadingsArchive`. O sistema inteiro continua consultando só `Readings`,
 * que fica menor (índices menores → cabem na memória do banco → tudo mais
 * rápido). Ninguém (nem morador, nem síndico) enxerga a gaveta: só a tela de
 * administração lista o que está arquivado e permite RESTAURAR um
 * condomínio/mês, devolvendo as leituras para `Readings` exatamente como eram.
 *
 * O que NUNCA é arquivado:
 *   - leituras manuais (isManualReading = true) — base das filipetas/fotos;
 *   - leituras usadas como `lastReadingId` de algum relatório de consumo.
 *
 * O trabalho é feito em lotes curtos (cada chamada respeita um limite de
 * tempo) e é idempotente: copiar → apagar da origem. Se algo falhar no meio,
 * a leitura pode existir nos dois lugares por um instante, mas nunca some.
 *
 * `ReadingsArchiveIndex` guarda um resumo pequeno (condomínio × mês → total)
 * para a tela não precisar varrer a gaveta.
 */
import prisma from '@/lib/prisma';

export const MAIN = 'Readings';
export const ARCHIVE = 'ReadingsArchive';
export const SUMMARY = 'ReadingsArchiveIndex';

const BATCH = 1000;

type RawDoc = Record<string, any>;

function toDate(v: any): Date | null {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'string') return new Date(v);
  if (typeof v === 'object' && v.$date) {
    const d = v.$date;
    if (typeof d === 'string') return new Date(d);
    if (typeof d === 'number') return new Date(d);
    if (typeof d === 'object' && d.$numberLong) return new Date(Number(d.$numberLong));
  }
  return null;
}

function idOf(v: any): string | null {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && typeof v.$oid === 'string') return v.$oid;
  return null;
}

const ejsonDate = (d: Date) => ({ $date: d.toISOString() });

function ym(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthRange(ymStr: string): { start: Date; end: Date } {
  const [y, m] = ymStr.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
}

async function runCommand(cmd: Record<string, any>): Promise<any> {
  return prisma.$runCommandRaw(cmd as any);
}

async function findDocs(collection: string, filter: RawDoc, opts: { projection?: RawDoc; sort?: RawDoc; limit?: number } = {}): Promise<RawDoc[]> {
  const res = await runCommand({
    find: collection,
    filter,
    ...(opts.projection ? { projection: opts.projection } : {}),
    ...(opts.sort ? { sort: opts.sort } : {}),
    // singleBatch: sem batchSize o Mongo devolveria só 101 docs no 1º lote.
    ...(opts.limit ? { limit: opts.limit, batchSize: opts.limit } : { batchSize: 100_000 }),
    singleBatch: true,
  });
  return (res?.cursor?.firstBatch ?? []) as RawDoc[];
}

async function count(collection: string, query: RawDoc): Promise<number> {
  const res = await runCommand({ count: collection, query });
  return Number(res?.n ?? 0);
}

let indexesEnsured = false;
async function ensureIndexes() {
  if (indexesEnsured) return;
  await runCommand({
    createIndexes: ARCHIVE,
    indexes: [{ key: { complexId: 1, readAt: 1 }, name: 'complexId_1_readAt_1' }],
  });
  await runCommand({
    createIndexes: SUMMARY,
    indexes: [{ key: { complexId: 1, ym: 1 }, name: 'complexId_1_ym_1' }],
  });
  indexesEnsured = true;
}

async function bumpSummary(complexId: string, deltas: Map<string, number>, complexName?: string) {
  if (deltas.size === 0) return;
  const updates = [...deltas.entries()].map(([month, n]) => ({
    q: { _id: `${complexId}|${month}` },
    u: {
      $inc: { count: n },
      $set: { complexId, ym: month, updatedAt: ejsonDate(new Date()), ...(complexName ? { complexName } : {}) },
    },
    upsert: true,
  }));
  await runCommand({ update: SUMMARY, updates });
  // Remove linhas zeradas (mês totalmente restaurado).
  await runCommand({ delete: SUMMARY, deletes: [{ q: { complexId, count: { $lte: 0 } }, limit: 0 }] });
}

/** Filtro das leituras que PODEM ir para a gaveta (antes de excluir as referenciadas). */
function archivableFilter(complexId: string, before: Date, after?: Date | null): RawDoc {
  return {
    complexId,
    readAt: { $lt: ejsonDate(before), ...(after ? { $gt: ejsonDate(after) } : {}) },
    isManualReading: { $ne: true },
  };
}

/** Quantas leituras desse condomínio seriam candidatas (inclui as protegidas, que serão puladas). */
export async function countArchivable(complexId: string, before: Date): Promise<number> {
  return count(MAIN, archivableFilter(complexId, before));
}

export interface ArchiveStepResult {
  moved: number;
  protectedSkipped: number;
  cursor: string | null;
  done: boolean;
}

/**
 * Move leituras antigas de um condomínio para a gaveta, por até `budgetMs`.
 * `cursor` = readAt (ISO) da última leitura já analisada; passe de volta na
 * próxima chamada até `done = true`.
 */
export async function archiveStep(complexId: string, before: Date, cursor: string | null, budgetMs = 45_000): Promise<ArchiveStepResult> {
  await ensureIndexes();
  const started = Date.now();
  const complex = await prisma.complex.findUnique({ where: { id: complexId }, select: { socialName: true, aliasName: true } });
  const complexName = complex?.aliasName || complex?.socialName || undefined;

  let after = cursor ? new Date(cursor) : null;
  let moved = 0;
  let protectedSkipped = 0;

  while (Date.now() - started < budgetMs) {
    let batch = await findDocs(MAIN, archivableFilter(complexId, before, after), {
      projection: { _id: 1, readAt: 1 },
      sort: { readAt: 1 },
      limit: BATCH,
    });
    if (batch.length === 0) {
      return { moved, protectedSkipped, cursor: after ? after.toISOString() : null, done: true };
    }

    // Empate de horário na borda do lote: traz todas as leituras com o mesmo
    // readAt da última, para o cursor (readAt > último) não pular nenhuma.
    const lastTs = toDate(batch[batch.length - 1].readAt)!;
    if (batch.length === BATCH) {
      const ties = await findDocs(MAIN, { ...archivableFilter(complexId, before), readAt: ejsonDate(lastTs) }, {
        projection: { _id: 1, readAt: 1 },
      });
      const seen = new Set(batch.map((d) => idOf(d._id)));
      for (const t of ties) if (!seen.has(idOf(t._id))) batch.push(t);
    }

    const ids = batch.map((d) => idOf(d._id)).filter(Boolean) as string[];

    // Protege leituras usadas por relatórios de consumo (filipeta/levantamento).
    const referenced = await findDocs('ApartmentConsumptionReports', { lastReadingId: { $in: ids } }, {
      projection: { lastReadingId: 1 },
    });
    const protectedIds = new Set(referenced.map((r) => r.lastReadingId).filter(Boolean));
    const toMove = batch.filter((d) => !protectedIds.has(idOf(d._id)));
    protectedSkipped += batch.length - toMove.length;

    if (toMove.length > 0) {
      const moveIds = toMove.map((d) => idOf(d._id)) as string[];
      // 1) copia para a gaveta (no servidor do banco, sem trafegar os dados)
      await runCommand({
        aggregate: MAIN,
        pipeline: [
          { $match: { _id: { $in: moveIds } } },
          { $addFields: { archivedAt: '$$NOW' } },
          { $merge: { into: ARCHIVE, on: '_id', whenMatched: 'replace', whenNotMatched: 'insert' } },
        ],
        cursor: {},
      });
      // 2) confere que tudo chegou antes de apagar da coleção principal
      const copied = await count(ARCHIVE, { _id: { $in: moveIds } });
      if (copied !== moveIds.length) {
        throw new Error(`Cópia incompleta para a gaveta (${copied}/${moveIds.length}). Nada foi apagado deste lote.`);
      }
      // 3) remove da coleção principal
      await runCommand({ delete: MAIN, deletes: [{ q: { _id: { $in: moveIds } }, limit: 0 }] });

      const deltas = new Map<string, number>();
      for (const d of toMove) {
        const dt = toDate(d.readAt);
        if (!dt) continue;
        const k = ym(dt);
        deltas.set(k, (deltas.get(k) ?? 0) + 1);
      }
      await bumpSummary(complexId, deltas, complexName);
      moved += toMove.length;
    }

    after = lastTs;
  }

  return { moved, protectedSkipped, cursor: after ? after.toISOString() : null, done: false };
}

export interface RestoreStepResult {
  restored: number;
  done: boolean;
}

/** Devolve as leituras de um condomínio/mês (AAAA-MM) da gaveta para `Readings`. */
export async function restoreStep(complexId: string, month: string, budgetMs = 45_000): Promise<RestoreStepResult> {
  await ensureIndexes();
  const started = Date.now();
  const { start, end } = monthRange(month);
  const filter = { complexId, readAt: { $gte: ejsonDate(start), $lt: ejsonDate(end) } };
  let restored = 0;

  while (Date.now() - started < budgetMs) {
    const batch = await findDocs(ARCHIVE, filter, { projection: { _id: 1 }, limit: BATCH });
    if (batch.length === 0) {
      // Garante que o resumo some quando o mês foi todo restaurado.
      await runCommand({ delete: SUMMARY, deletes: [{ q: { _id: `${complexId}|${month}` }, limit: 1 }] });
      return { restored, done: true };
    }
    const ids = batch.map((d) => idOf(d._id)).filter(Boolean) as string[];
    await runCommand({
      aggregate: ARCHIVE,
      pipeline: [
        { $match: { _id: { $in: ids } } },
        { $unset: 'archivedAt' },
        { $merge: { into: MAIN, on: '_id', whenMatched: 'replace', whenNotMatched: 'insert' } },
      ],
      cursor: {},
    });
    const copied = await count(MAIN, { _id: { $in: ids } });
    if (copied !== ids.length) {
      throw new Error(`Restauração incompleta (${copied}/${ids.length}). Nada foi apagado da gaveta neste lote.`);
    }
    await runCommand({ delete: ARCHIVE, deletes: [{ q: { _id: { $in: ids } }, limit: 0 }] });
    await bumpSummary(complexId, new Map([[month, -ids.length]]));
    restored += ids.length;
  }
  return { restored, done: false };
}

export interface ArchiveSummaryRow {
  complexId: string;
  complexName: string;
  month: string; // AAAA-MM
  count: number;
}

/** Lista o que está na gaveta (condomínio × mês). */
export async function archiveSummary(): Promise<ArchiveSummaryRow[]> {
  const rows = await findDocs(SUMMARY, { count: { $gt: 0 } }, { sort: { complexName: 1, ym: -1 }, limit: 5000 });
  return rows.map((r) => ({
    complexId: r.complexId,
    complexName: r.complexName || r.complexId,
    month: r.ym,
    count: Number(r.count?.$numberLong ?? r.count?.$numberInt ?? r.count ?? 0),
  }));
}
