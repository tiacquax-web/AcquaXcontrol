// Monta as contas por unidade (ApartmentConsumptionReport) de um tipo de
// medição a partir das leituras já gravadas nos medidores, sem planilha.
//
// Caso de uso: medidores cadastrados com o tipo errado (ex.: Água Quente como
// Gás). As leituras (com foto) foram gravadas nos medidores, mas a importação
// não criou as contas daquele tipo. O Levantamento, a Filipeta e o gráfico
// leem só as contas, então sem elas a unidade aparece vazia.
//
// Regra por medidor e mês de referência:
//  - leitura do mês = a mais recente cujo mês de referência é aquele
//    (Reading.monthRef/yearRef; sem eles, o mês de readAtDate);
//  - leitura anterior = a leitura imediatamente anterior no tempo do mesmo
//    medidor (a "leitura anterior" da planilha ou a do mês anterior);
//  - consumo = atual − anterior (invertido em medidor de rotação decrescente).
// Unidade com mais de um medidor do tipo: soma os consumos e usa como leitura
// da conta (foto) a do medidor principal.

const MONTH_NAMES: Record<string, string> = {
  janeiro: '01', fevereiro: '02', marco: '03', abril: '04', maio: '05', junho: '06',
  julho: '07', agosto: '08', setembro: '09', outubro: '10', novembro: '11', dezembro: '12',
}

const fold = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/** "07", "7", "Julho", "julho" → "07". Inválido → null. */
export function normalizeMonth(value: unknown): string | null {
  const raw = fold(String(value ?? ''))
  if (!raw) return null
  if (MONTH_NAMES[raw]) return MONTH_NAMES[raw]
  if (/^\d{1,2}$/.test(raw)) {
    const n = Number(raw)
    return n >= 1 && n <= 12 ? String(n).padStart(2, '0') : null
  }
  return null
}

export type RebuildReading = {
  id: string
  meterId: string
  reading: number | null
  readAt: Date | string
  readAtDate?: string | null
  monthRef?: string | null
  yearRef?: string | null
  urlCover?: string | null
}

export type RebuildMeter = {
  id: string
  apartmentId: string
  main?: boolean | null
  rotation?: string | null
}

/** "AAAA-MM" de referência da leitura. */
export function readingRefKey(r: RebuildReading): string | null {
  const m = normalizeMonth(r.monthRef)
  const y = String(r.yearRef ?? '').trim()
  if (m && /^\d{4}$/.test(y)) return `${y}-${m}`
  const d = String(r.readAtDate ?? '').slice(0, 7)
  if (/^\d{4}-\d{2}$/.test(d)) return d
  const t = new Date(r.readAt)
  if (Number.isNaN(t.getTime())) return null
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`
}

const time = (r: RebuildReading) => new Date(r.readAt).getTime()

export type ApartmentMonth = {
  apartmentId: string
  ym: string // AAAA-MM
  consumption: number | null // null = sem leitura anterior para calcular
  lastReadingId: string
  hasPhoto: boolean
}

/**
 * Para cada unidade e mês (AAAA-MM) da lista, calcula consumo e a leitura que
 * vai na conta. Unidades sem leitura no mês ficam de fora.
 */
export function buildApartmentMonths(meters: RebuildMeter[], readings: RebuildReading[], months: string[]): ApartmentMonth[] {
  const wanted = new Set(months)
  const byMeter = new Map<string, RebuildReading[]>()
  for (const r of readings) {
    if (r.reading == null || !Number.isFinite(Number(r.reading))) continue
    const list = byMeter.get(r.meterId) ?? []
    list.push(r)
    byMeter.set(r.meterId, list)
  }

  type MeterMonth = { meter: RebuildMeter; current: RebuildReading; consumption: number | null }
  const perApt = new Map<string, MeterMonth[]>() // chave: apt|ym

  for (const meter of meters) {
    const list = (byMeter.get(meter.id) ?? []).slice().sort((a, b) => time(a) - time(b))
    if (list.length === 0) continue
    // Leitura do mês: a mais recente de cada mês de referência.
    const latestByMonth = new Map<string, number>() // ym → índice em list
    list.forEach((r, i) => {
      const k = readingRefKey(r)
      if (!k || !wanted.has(k)) return
      const prev = latestByMonth.get(k)
      if (prev === undefined || time(list[prev]) <= time(r)) latestByMonth.set(k, i)
    })
    for (const [ym, idx] of latestByMonth) {
      const current = list[idx]
      // Anterior: a última leitura antes desta no tempo (ignora mesma data/hora).
      let previous: RebuildReading | undefined
      for (let j = idx - 1; j >= 0; j--) {
        if (time(list[j]) < time(current)) { previous = list[j]; break }
      }
      let consumption: number | null = null
      if (previous) {
        const diff = meter.rotation === 'Decrescente'
          ? Number(previous.reading) - Number(current.reading)
          : Number(current.reading) - Number(previous.reading)
        consumption = Math.round(Math.max(0, diff) * 1000) / 1000
      }
      const key = `${meter.apartmentId}|${ym}`
      const arr = perApt.get(key) ?? []
      arr.push({ meter, current, consumption })
      perApt.set(key, arr)
    }
  }

  const out: ApartmentMonth[] = []
  for (const [key, arr] of perApt) {
    const [apartmentId, ym] = key.split('|')
    // Foto/leitura da conta: medidor principal; empate → o que tem foto.
    const pick = arr.slice().sort((a, b) =>
      Number(!!b.meter.main) - Number(!!a.meter.main) || Number(!!b.current.urlCover) - Number(!!a.current.urlCover)
    )[0]
    const known = arr.filter(a => a.consumption != null)
    out.push({
      apartmentId,
      ym,
      consumption: known.length > 0 ? Math.round(known.reduce((s, a) => s + (a.consumption ?? 0), 0) * 1000) / 1000 : null,
      lastReadingId: pick.current.id,
      hasPhoto: !!pick.current.urlCover,
    })
  }
  return out
}

/** Lista de meses AAAA-MM entre dois meses (inclusive). Máx. 36. */
export function monthRange(from: string, to: string): string[] {
  const re = /^(\d{4})-(\d{2})$/
  const a = re.exec(from)
  const b = re.exec(to)
  if (!a || !b) return []
  let y = Number(a[1]); let m = Number(a[2])
  const endY = Number(b[1]); const endM = Number(b[2])
  const out: string[] = []
  while ((y < endY || (y === endY && m <= endM)) && out.length < 36) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m++
    if (m > 12) { m = 1; y++ }
  }
  return out
}
