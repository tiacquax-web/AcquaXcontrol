/**
 * Medidores de cada relatório de consumo (29/12/2026).
 *
 * O relatório é um por unidade, mês e tipo. O Field grava em `medidores` a
 * leitura, o consumo e o valor de cada medidor do tipo naquela unidade. Nos
 * meses sem essa lista, a unidade com 2+ medidores ativos do tipo é montada
 * pelas leituras do mês (sem valor em R$, que nunca foi guardado por medidor).
 *
 * `findRaw`/`aggregateRaw` pelo mesmo motivo de levantamento-service.ts.
 */
import prisma from '@/lib/prisma';
import { toUtilityKey, utilityFromText } from '@/lib/utility-types';
import { isInactiveMeterStatus } from '@/lib/services/filipeta-utility-guard';
import type { MedidorDaUnidade } from '@/lib/medidores-unidade';

type Doc = Record<string, any>;

export interface RelatorioBase {
  id: string;
  apartmentId: string;
  monthRef: string;
  yearRef: string;
  utilityType?: string | null;
  medidores?: unknown;
}

const LOTE = 500;
const comoLista = (r: unknown) => (Array.isArray(r) ? (r as Doc[]) : []);
const unicos = (v: unknown[]) => [...new Set(v.filter(Boolean))] as string[];

function numero(v: any): number | null {
  if (v == null) return null;
  const bruto = typeof v === 'object' ? v.$numberDouble ?? v.$numberDecimal ?? v.$numberLong ?? v.$numberInt : v;
  const n = Number(bruto);
  return bruto == null || Number.isNaN(n) ? null : n;
}

function mesAnterior(monthRef: string, yearRef: string) {
  const m = Number(monthRef);
  return m === 1
    ? { monthRef: '12', yearRef: String(Number(yearRef) - 1) }
    : { monthRef: String(m - 1).padStart(2, '0'), yearRef };
}

async function emLotes(ids: string[], fn: (lote: string[]) => Promise<unknown>): Promise<Doc[]> {
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += LOTE) lotes.push(ids.slice(i, i + LOTE));
  return (await Promise.all(lotes.map(fn))).flatMap(comoLista);
}

export async function medidoresDosRelatorios(relatorios: RelatorioBase[]): Promise<Map<string, MedidorDaUnidade[]>> {
  const saida = new Map<string, MedidorDaUnidade[]>();
  const semLista: RelatorioBase[] = [];
  const comLista: Array<{ id: string; medidores: Doc[] }> = [];
  for (const r of relatorios) {
    if (Array.isArray(r.medidores) && r.medidores.length > 0) comLista.push({ id: r.id, medidores: r.medidores as Doc[] });
    else semLista.push(r);
  }

  const [fotos] = await Promise.all([
    emLotes(unicos(comLista.flatMap(r => r.medidores.map(m => m.readingId))), lote =>
      prisma.reading.findRaw({ filter: { _id: { $in: lote } }, options: { projection: { _id: 1, urlCover: 1 } } })),
    pelasLeituras(semLista, saida),
  ]);
  const fotoPorId = new Map(fotos.map(f => [f._id as string, (f.urlCover ?? null) as string | null]));

  for (const r of comLista) {
    saida.set(r.id, r.medidores.map(m => ({
      nome: m.nome ?? null,
      leituraAnterior: numero(m.leituraAnterior),
      leituraAtual: numero(m.leituraAtual),
      consumo: numero(m.consumo),
      valor: numero(m.valor),
      areaComum: numero(m.areaComum),
      total: numero(m.total),
      informativo: m.informativo === true,
      urlCover: fotoPorId.get(m.readingId) ?? null,
    })));
  }
  return saida;
}

async function pelasLeituras(relatorios: RelatorioBase[], saida: Map<string, MedidorDaUnidade[]>) {
  if (relatorios.length === 0) return;
  const medidores = (await emLotes(unicos(relatorios.map(r => r.apartmentId)), lote => prisma.meter.findRaw({
    filter: { apartmentId: { $in: lote }, deletedAt: null },
    options: { projection: { _id: 1, apartmentId: 1, register: 1, typeMeterId: 1, status: 1, location: 1, rotation: 1 } },
  }))).filter(m => !isInactiveMeterStatus(m.status));

  // Só interessa a unidade com 2+ medidores: na maioria dos condomínios para aqui.
  const porUnidade = new Map<string, Doc[]>();
  for (const m of medidores) porUnidade.set(m.apartmentId, [...(porUnidade.get(m.apartmentId) ?? []), m]);
  const candidatos = [...porUnidade.values()].filter(l => l.length > 1).flat();
  if (candidatos.length === 0) return;

  const tipos = comoLista(await prisma.typeMeter.findRaw({
    filter: { _id: { $in: unicos(candidatos.map(m => m.typeMeterId)) } },
    options: { projection: { _id: 1, name: 1, acronym: 1 } },
  }));
  const tipoPorId = new Map(tipos.map(t => [t._id as string, utilityFromText(t.name) ?? utilityFromText(t.acronym)]));
  const grupos = new Map<string, Doc[]>();
  for (const m of candidatos) {
    let tipo = m.typeMeterId ? tipoPorId.get(m.typeMeterId) ?? null : 'water';
    if (tipo === 'water' && /quente/i.test(m.location ?? '')) tipo = 'hot_water';
    if (!tipo) continue;
    const k = `${m.apartmentId}|${tipo}`;
    grupos.set(k, [...(grupos.get(k) ?? []), m]);
  }

  const alvos = relatorios
    .map(r => ({ r, medidores: grupos.get(`${r.apartmentId}|${toUtilityKey(r.utilityType)}`) ?? [] }))
    .filter(a => a.medidores.length > 1);
  if (alvos.length === 0) return;

  const meses = new Map<string, { monthRef: string; yearRef: string }>();
  for (const { r } of alvos) {
    for (const m of [{ monthRef: r.monthRef, yearRef: r.yearRef }, mesAnterior(r.monthRef, r.yearRef)]) meses.set(`${m.yearRef}-${m.monthRef}`, m);
  }
  const leituras = await emLotes(unicos(alvos.flatMap(a => a.medidores.map(m => m._id))), lote => prisma.reading.aggregateRaw({
    pipeline: [
      { $match: { meterId: { $in: lote }, $or: [...meses.values()], isPreReading: { $ne: true }, deletedAt: null } },
      { $project: { meterId: 1, monthRef: 1, yearRef: 1, reading: 1, readAt: 1, urlCover: 1 } },
      { $sort: { readAt: -1 } },
      { $group: { _id: { m: '$meterId', y: '$yearRef', r: '$monthRef' }, reading: { $first: '$reading' }, urlCover: { $first: '$urlCover' } } },
    ],
    options: { allowDiskUse: true },
  }));
  const leitura = new Map(leituras.map(l => [`${l._id.m}|${l._id.y}-${l._id.r}`, l]));

  const ordem = new Intl.Collator('pt-BR', { numeric: true });
  for (const { r, medidores: ms } of alvos) {
    const antes = mesAnterior(r.monthRef, r.yearRef);
    const lidos = ms
      .filter(m => leitura.has(`${m._id}|${r.yearRef}-${r.monthRef}`))
      .sort((a, b) => ordem.compare(a.register ?? '', b.register ?? ''));
    if (lidos.length < 2) continue;
    saida.set(r.id, lidos.map(m => {
      const atual = leitura.get(`${m._id}|${r.yearRef}-${r.monthRef}`)!;
      const leituraAtual = numero(atual.reading);
      const leituraAnterior = numero(leitura.get(`${m._id}|${antes.yearRef}-${antes.monthRef}`)?.reading);
      const diferenca = leituraAtual != null && leituraAnterior != null ? leituraAtual - leituraAnterior : null;
      return {
        nome: m.register ?? null,
        leituraAnterior,
        leituraAtual,
        consumo: diferenca == null ? null : Math.max(0, m.rotation === 'Decrescente' ? -diferenca : diferenca),
        valor: null,
        areaComum: null,
        total: null,
        informativo: false,
        urlCover: atual.urlCover ?? null,
      };
    }));
  }
}
