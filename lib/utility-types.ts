// Tipos de medição (utilidades) suportados pelo sistema.
//
// Fonte única da verdade para chaves, rótulos e unidades. O valor interno
// `water` continua sendo o mesmo do banco (enum DealershipType) e passa a
// significar "Água Fria" — assim tudo o que já estava cadastrado como água vira
// água fria automaticamente, sem precisar reescrever leituras/relatórios.
// `hot_water` (Água Quente) é o tipo novo e usa as mesmas colunas e regras da
// água fria (consumo em m³, valor em totalUnit).
export const UTILITY_KEYS = ['water', 'hot_water', 'gas', 'energy'] as const;
export type UtilityKey = (typeof UTILITY_KEYS)[number];

export const UTILITY_LABELS: Record<UtilityKey, string> = {
  water: 'Água Fria',
  hot_water: 'Água Quente',
  gas: 'Gás',
  energy: 'Energia',
};

/** Rótulo da linha de valor nos relatórios (água inclui esgoto). */
export const UTILITY_VALUE_LABELS: Record<UtilityKey, string> = {
  water: 'Água Fria/Esgoto',
  hot_water: 'Água Quente',
  gas: 'Gás',
  energy: 'Energia',
};

export const UTILITY_UNITS: Record<UtilityKey, string> = {
  water: 'm³',
  hot_water: 'm³',
  gas: 'm³',
  energy: 'kWh',
};

export function isUtilityKey(value: unknown): value is UtilityKey {
  return typeof value === 'string' && (UTILITY_KEYS as readonly string[]).includes(value);
}

/** Normaliza um valor qualquer para uma chave válida (default: água fria). */
export function toUtilityKey(value?: string | null): UtilityKey {
  return isUtilityKey(value) ? value : 'water';
}

export function utilityLabel(value?: string | null): string {
  return UTILITY_LABELS[toUtilityKey(value)];
}

export function utilityUnit(value?: string | null): string {
  return UTILITY_UNITS[toUtilityKey(value)];
}

/** Água fria e água quente são hidrômetros (m³, mesmas colunas). */
export function isWaterUtility(value?: string | null): boolean {
  const key = toUtilityKey(value);
  return key === 'water' || key === 'hot_water';
}

const normalize = (value: unknown) =>
  (value ?? '')
    .toString()
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

/**
 * Converte um texto livre (serviço da concessionária, nome/sigla de tipo de
 * medidor, parâmetro de API) para a chave do tipo de medição.
 * Retorna null quando não reconhece.
 */
export function utilityFromText(value: unknown): UtilityKey | null {
  const v = normalize(value);
  if (!v) return null;
  if (isUtilityKey(v)) return v;
  if (v === 'aq' || v.includes('quente') || v.includes('hot water') || v.includes('hot_water')) return 'hot_water';
  if (v === 'g' || v === 'gs' || v.includes('gas')) return 'gas';
  if (
    v === 'e' || v === 'en' || v === 'ee' ||
    v.includes('energia') || v.includes('energy') || v.includes('eletric') || v.includes('electric')
  ) return 'energy';
  if (
    ['a', 'ag', 'af', 'h2o', 'w'].includes(v) ||
    v.includes('agua') || v.includes('water') || v.includes('fria') || v.includes('sabesp') || v.includes('saneamento')
  ) return 'water';
  return null;
}
