import prisma from '@/lib/prisma';
import type { UtilityKey } from '@/lib/utility-types';
import { medidoresDosRelatorios } from '@/lib/services/medidores-relatorio';

/**
 * Dados do Levantamento de Consumo para um condomínio e vários meses.
 *
 * PERF: a tela chamava /api/meter-report uma vez POR MÊS. Cada chamada relia o
 * condomínio, os apartamentos e os 3 meses anteriores com suas leituras: em 6
 * meses, a mesma leitura era buscada até 4 vezes na coleção Readings (~11M
 * docs). Aqui cada documento é lido uma única vez para o período inteiro.
 *
 * As consultas usam `findRaw`/`aggregateRaw` porque o Prisma traduz `in` no
 * MongoDB para um `$expr` com um `$or` de uma comparação por ID, bem mais caro
 * de planejar que um `$in` nativo quando há centenas de IDs. Esses métodos NÃO
 * passam pelo filtro global de soft-delete: `deletedAt: null` é explícito aqui
 * (no filtro nativo ele cobre tanto null quanto campo ausente).
 */

export interface MesRef {
  month: string;
  year: string;
}

type Doc = Record<string, any>;

/** Meses anteriores consultados para achar a "Leitura Anterior". */
const MESES_ANTERIORES = 3;
const LOTE_IDS = 500;
const LOTE_UNIDADES = 8;

const CAMPOS_LEITURA = {
  _id: 1, apartmentId: 1, reading: 1, readAt: 1, readAtDate: 1, nextReadingDate: 1,
  readingDate: 1, readingDateNext: 1, urlCover: 1,
};

const chaveMes = (year: string, month: string) => `${year}-${month}`;
const unicos = (ids: (string | null | undefined)[]) => [...new Set(ids.filter(Boolean))] as string[];

function mesesAntes({ month, year }: MesRef, quantos: number): MesRef {
  const d = new Date(Number(year), Number(month) - 1 - quantos, 1);
  return { month: String(d.getMonth() + 1).padStart(2, '0'), year: String(d.getFullYear()) };
}

/** Filtro nativo dos meses, agrupado por ano para aproveitar o índice yearRef+monthRef. */
function filtroMeses(meses: MesRef[]) {
  const porAno = new Map<string, Set<string>>();
  for (const { month, year } of meses) {
    if (!porAno.has(year)) porAno.set(year, new Set());
    porAno.get(year)!.add(month);
  }
  return { $or: [...porAno].map(([yearRef, ms]) => ({ yearRef, monthRef: { $in: [...ms] } })) };
}

/** Números e datas chegam em Extended JSON ({ $numberDecimal }, { $date }...). */
function numero(v: any): number | null {
  if (v == null) return null;
  const bruto = typeof v === 'object' ? v.$numberDouble ?? v.$numberDecimal ?? v.$numberLong ?? v.$numberInt : v;
  const n = Number(bruto);
  return bruto == null || Number.isNaN(n) ? null : n;
}

function dataIso(v: any): string | null {
  const bruto = v?.$date?.$numberLong != null ? Number(v.$date.$numberLong) : v?.$date ?? v;
  if (bruto == null) return null;
  const d = new Date(bruto);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const comoLista = (r: unknown) => (Array.isArray(r) ? (r as Doc[]) : []);

async function emLotes<T, R>(itens: T[], tamanho: number, fn: (lote: T[]) => Promise<R[]>): Promise<R[]> {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return (await Promise.all(lotes.map(fn))).flat();
}

const temData = (l: Doc | null | undefined) => !!(l && (l.readAtDate || l.readingDate || l.readAt));

function formatarLeitura(l: Doc) {
  const readAt = dataIso(l.readAt);
  return {
    id: l._id,
    reading: numero(l.reading),
    readAt,
    readAtDate: l.readAtDate || l.readingDate || readAt,
    readingDate: l.readingDate || l.readAtDate || null,
    readingDateNext: l.readingDateNext || l.nextReadingDate || null,
    nextReadingDate: l.nextReadingDate || l.readingDateNext || null,
    urlCover: l.urlCover ?? null,
  };
}

/**
 * Relatórios importados podem não ter a leitura vinculada. Usa a leitura mais
 * recente da unidade no mês e, se não houver, a mais recente da unidade.
 */
async function buscarLeiturasSubstitutas(semLeitura: Doc[]) {
  const doMes = new Map<string, Doc>();
  const maisRecente = new Map<string, Doc>();
  if (semLeitura.length === 0) return { doMes, maisRecente };

  const chave = (r: Doc) => `${r.apartmentId}|${chaveMes(r.yearRef, r.monthRef)}`;
  const encontradas = comoLista(await prisma.reading.aggregateRaw({
    pipeline: [
      {
        $match: {
          apartmentId: { $in: unicos(semLeitura.map(r => r.apartmentId)) },
          ...filtroMeses(semLeitura.map(r => ({ month: r.monthRef, year: r.yearRef }))),
          deletedAt: null,
        },
      },
      { $project: { ...CAMPOS_LEITURA, monthRef: 1, yearRef: 1 } },
      { $sort: { readAt: -1 } },
      {
        $group: {
          _id: { apartmentId: '$apartmentId', yearRef: '$yearRef', monthRef: '$monthRef' },
          leitura: { $first: '$$ROOT' },
        },
      },
    ],
    options: { allowDiskUse: true },
  }));
  // Sem foto: esta leitura é achada só por unidade e mês, então pode ser de outro
  // tipo (água/gás) e a tela mostraria a foto do medidor errado.
  for (const { leitura } of encontradas) doMes.set(chave(leitura), { ...leitura, urlCover: null });

  const faltando = unicos(semLeitura.filter(r => !doMes.has(chave(r))).map(r => r.apartmentId));
  for (let i = 0; i < faltando.length; i += LOTE_UNIDADES) {
    await Promise.all(faltando.slice(i, i + LOTE_UNIDADES).map(async apartmentId => {
      const [leitura] = comoLista(await prisma.reading.findRaw({
        filter: { apartmentId, deletedAt: null },
        options: { sort: { readAt: -1 }, limit: 1, projection: CAMPOS_LEITURA },
      }));
      if (leitura) maisRecente.set(apartmentId, leitura);
    }));
  }
  return { doMes, maisRecente };
}

export async function gerarLevantamento({ complexId, meses, utilityType, apartmentIds }: {
  complexId: string;
  meses: MesRef[];
  utilityType: UtilityKey;
  /** Quando informado, limita às unidades listadas (morador). */
  apartmentIds?: string[];
}) {
  const inicio = Date.now();
  const tempos: Record<string, number> = {};
  const medir = async <T,>(nome: string, p: Promise<T>): Promise<T> => {
    const t = Date.now();
    try {
      return await p;
    } finally {
      tempos[nome] = Date.now() - t;
    }
  };

  // ── 1. Relatórios do período e contas da concessionária ────────────────────
  const [relatorios, contas] = await Promise.all([
    medir('relatorios', prisma.apartmentConsumptionReport.findRaw({
      filter: {
        complexId,
        ...filtroMeses(meses),
        utilityType,
        deletedAt: null,
        ...(apartmentIds ? { apartmentId: { $in: apartmentIds } } : {}),
      },
      options: {
        projection: {
          _id: 1, monthRef: 1, yearRef: 1, utilityType: 1, apartmentId: 1, lastReadingId: 1, dealershipReadingId: 1,
          consumption: 1, totalUnit: 1, partial: 1,
          consumptionGasValue: 1, totalGasValue: 1, consumptionEnergyValue: 1, totalEnergyValue: 1, medidores: 1,
        },
      },
    }).then(comoLista)),
    medir('contas', prisma.dealershipReading.findRaw({
      filter: { complexId, ...filtroMeses(meses), type: utilityType, deletedAt: null },
      options: {
        projection: { _id: 1, monthRef: 1, yearRef: 1, readingDate: 1, readingDateNext: 1, totalDays: 1, coeficiente: 1 },
      },
    }).then(comoLista)),
  ]);

  const idsUnidades = unicos(relatorios.map(r => r.apartmentId));

  // ── 2. Unidades/blocos e relatórios anteriores ─────────────────────────────
  // Os anteriores são buscados por unidade (não por condomínio) porque
  // relatórios antigos podem não ter o complexId gravado.
  const mesesHistorico = meses.flatMap(m =>
    Array.from({ length: MESES_ANTERIORES }, (_, i) => mesesAntes(m, i + 1)));

  const [unidades, historico] = idsUnidades.length === 0 ? [[], []] : await Promise.all([
    medir('unidades', (async () => {
      const aptos = comoLista(await prisma.apartment.findRaw({
        filter: { _id: { $in: idsUnidades } },
        options: { projection: { _id: 1, name: 1, blockId: 1 } },
      }));
      const blocos = comoLista(await prisma.block.findRaw({
        filter: { _id: { $in: unicos(aptos.map(a => a.blockId)) } },
        options: { projection: { _id: 1, name: 1 } },
      }));
      const blocoPorId = new Map(blocos.map(b => [b._id, { id: b._id, name: b.name }]));
      return aptos.map(a => ({ id: a._id as string, name: a.name as string, block: blocoPorId.get(a.blockId) ?? null }));
    })()),
    medir('historico', emLotes(idsUnidades, LOTE_IDS, async lote => comoLista(
      await prisma.apartmentConsumptionReport.findRaw({
        filter: { apartmentId: { $in: lote }, ...filtroMeses(mesesHistorico), utilityType, deletedAt: null },
        options: { projection: { _id: 1, apartmentId: 1, monthRef: 1, yearRef: 1, lastReadingId: 1 } },
      })))),
  ]);

  const unidadePorId = new Map(unidades.map(u => [u.id, u]));
  const historicoPorUnidadeMes = new Map<string, Doc>();
  for (const h of historico) {
    const k = `${h.apartmentId}|${chaveMes(h.yearRef, h.monthRef)}`;
    if (!historicoPorUnidadeMes.has(k)) historicoPorUnidadeMes.set(k, h);
  }
  const anteriorDe = (r: Doc): Doc | null => {
    for (let i = 1; i <= MESES_ANTERIORES; i++) {
      const m = mesesAntes({ month: r.monthRef, year: r.yearRef }, i);
      const h = historicoPorUnidadeMes.get(`${r.apartmentId}|${chaveMes(m.year, m.month)}`);
      if (h) return h;
    }
    return null;
  };

  // ── 3. Leituras: só as que aparecem na tela, cada uma lida uma vez ─────────
  const idsLeituras = unicos(relatorios.flatMap(r => [r.lastReadingId, anteriorDe(r)?.lastReadingId]));
  const leituras = await medir('leituras', emLotes(idsLeituras, LOTE_IDS, async lote => comoLista(
    await prisma.reading.findRaw({ filter: { _id: { $in: lote } }, options: { projection: CAMPOS_LEITURA } }))));
  const leituraPorId = new Map(leituras.map(l => [l._id as string, l]));

  const semLeitura = relatorios.filter(r => !temData(leituraPorId.get(r.lastReadingId)));
  const { doMes, maisRecente } = await medir('substitutas', buscarLeiturasSubstitutas(semLeitura));

  const medidores = await medir('medidores', medidoresDosRelatorios(relatorios.map(r => ({
    id: r._id, apartmentId: r.apartmentId, monthRef: r.monthRef, yearRef: r.yearRef, utilityType: r.utilityType, medidores: r.medidores,
  }))));

  // ── 4. Montagem por mês ────────────────────────────────────────────────────
  const formatarConta = (c: Doc) => ({
    id: c._id as string,
    readingDate: c.readingDate ?? null,
    readingDateNext: c.readingDateNext ?? null,
    totalDays: numero(c.totalDays),
    coeficiente: c.coeficiente ?? null,
  });

  const porMes = new Map(meses.map(m => {
    const k = chaveMes(m.year, m.month);
    const contasDoMes = contas.filter(c => chaveMes(c.yearRef, c.monthRef) === k).map(formatarConta);
    return [k, { ...m, contas: contasDoMes, items: [] as Doc[] }];
  }));

  for (const r of relatorios) {
    const k = chaveMes(r.yearRef, r.monthRef);
    const mes = porMes.get(k);
    if (!mes) continue;
    const vinculada = leituraPorId.get(r.lastReadingId);
    const leitura = temData(vinculada)
      ? vinculada
      : doMes.get(`${r.apartmentId}|${k}`) ?? maisRecente.get(r.apartmentId) ?? vinculada;
    const anterior = anteriorDe(r);
    const leituraAnterior = anterior ? leituraPorId.get(anterior.lastReadingId) : null;

    mes.items.push({
      id: r._id,
      monthRef: r.monthRef,
      yearRef: r.yearRef,
      utilityType: r.utilityType,
      apartmentId: r.apartmentId,
      consumption: numero(r.consumption),
      totalUnit: numero(r.totalUnit),
      partial: numero(r.partial),
      consumptionGasValue: numero(r.consumptionGasValue),
      totalGasValue: numero(r.totalGasValue),
      consumptionEnergyValue: numero(r.consumptionEnergyValue),
      totalEnergyValue: numero(r.totalEnergyValue),
      apartment: unidadePorId.get(r.apartmentId) ?? null,
      lastReading: leitura ? formatarLeitura(leitura) : null,
      medidores: medidores.get(r._id) ?? null,
      history: anterior ? [{
        monthRef: anterior.monthRef,
        yearRef: anterior.yearRef,
        lastReading: leituraAnterior
          ? { reading: numero(leituraAnterior.reading), readAtDate: leituraAnterior.readAtDate ?? null }
          : null,
      }] : [],
      dealershipReading: mes.contas.find(c => c.id === r.dealershipReadingId) ?? mes.contas[0] ?? null,
    });
  }

  // Aparece nos logs da Vercel: mostra qual etapa pesou se a tela voltar a demorar.
  console.log(`[levantamento] ${Date.now() - inicio}ms meses=${meses.length} relatorios=${relatorios.length} ` +
    `leituras=${idsLeituras.length} semLeitura=${semLeitura.length} ` +
    Object.entries(tempos).map(([k, v]) => `${k}=${v}ms`).join(' '));

  return [...porMes.values()].map(({ contas: contasDoMes, ...m }) => ({ ...m, dealershipReading: contasDoMes[0] ?? null }));
}
