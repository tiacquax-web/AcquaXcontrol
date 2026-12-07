// Migração do tipo de medição de medidores (ex.: Gás → Água Quente).
//
// O tipo de um medidor é só o vínculo `Meter.typeMeterId`. Chassi, leituras
// (Reading.meterId), vínculos IoT e apartamento ficam como estão: trocar o
// tipo é uma única atualização de campo. Tudo que depende do tipo do medidor
// (importação combinada, metas de consumo, relatórios) lê o TypeMeter na hora,
// então passa a tratar o medidor como do tipo novo sem mais nada.
//
// O que guarda o tipo copiado são as contas do condomínio:
//  - DealershipReading.type (conta da concessionária do condomínio);
//  - ApartmentConsumptionReport.utilityType (conta por unidade), cujos valores
//    ficam em colunas diferentes conforme o tipo (ver lib/utils.ts).
// Essas só mudam se o usuário pedir, e só quando todos os medidores do tipo de
// origem do condomínio forem migrados juntos.

import { getUtilityConsumption, getUtilityTotalValue } from '@/lib/utils'
import { UTILITY_KEYS, UTILITY_LABELS, utilityFromText, type UtilityKey } from '@/lib/utility-types'

export const DEFAULT_ACRONYMS: Record<UtilityKey, string> = {
  water: 'AF',
  hot_water: 'AQ',
  gas: 'G',
  energy: 'E',
}

/** Tipo de medição de um TypeMeter (pelo nome ou sigla). */
export function typeMeterUtility(tm: { name?: string | null; acronym?: string | null } | null | undefined): UtilityKey | null {
  if (!tm) return null
  return utilityFromText(tm.name) ?? utilityFromText(tm.acronym)
}

/**
 * Escolhe o TypeMeter de destino entre os ativos: prefere o de nome igual ao
 * rótulo oficial (ex.: "Água Quente"), depois qualquer um do mesmo tipo.
 */
export function pickTargetTypeMeter<T extends { id: string; name: string; acronym?: string | null }>(
  typeMeters: T[],
  to: UtilityKey,
): T | null {
  const label = UTILITY_LABELS[to].toLowerCase()
  const same = typeMeters.filter(t => typeMeterUtility(t) === to)
  return same.find(t => t.name.trim().toLowerCase() === label) ?? same[0] ?? null
}

export type ReportValues = {
  consumption?: number | null
  totalUnit?: number | null
  consumptionGasValue?: number | null
  totalGasValue?: number | null
  consumptionEnergyValue?: number | null
  totalEnergyValue?: number | null
}

/**
 * Campos a gravar numa conta por unidade que muda de tipo. Lê consumo/valor
 * com a regra do tipo de origem e grava nas colunas que o tipo de destino usa.
 * As colunas genéricas (consumption/totalUnit) sempre recebem o valor, porque
 * todas as telas caem nelas quando a coluna específica está zerada.
 */
export function remapReportValues(report: ReportValues, from: UtilityKey, to: UtilityKey) {
  const consumo = getUtilityConsumption(report, from) ?? 0
  const valor = getUtilityTotalValue(report, from) ?? 0
  const data: Record<string, number | string> = {
    utilityType: to,
    consumption: consumo,
    totalUnit: valor,
  }
  if (to === 'gas') {
    data.consumptionGasValue = consumo
    data.totalGasValue = valor
  } else if (from === 'gas') {
    // Sai de gás: zera as colunas de gás para nenhuma tela somar como gás.
    data.consumptionGasValue = 0
    data.totalGasValue = 0
  }
  if (to === 'energy') {
    data.consumptionEnergyValue = valor
    data.totalEnergyValue = valor
  } else if (from === 'energy') {
    data.consumptionEnergyValue = 0
    data.totalEnergyValue = 0
  }
  return data
}

export function parseUtility(value: unknown): UtilityKey | null {
  return typeof value === 'string' && (UTILITY_KEYS as readonly string[]).includes(value) ? (value as UtilityKey) : null
}
