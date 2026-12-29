/** Um medidor da unidade, no formato que os cards mostram. Os valores do relatório são a soma deles. */
export interface MedidorDaUnidade {
  nome: string | null;
  leituraAnterior: number | null;
  leituraAtual: number | null;
  consumo: number | null;
  /** R$ do consumo, sem área comum. Vazio nos meses em que só há as leituras. */
  valor: number | null;
  areaComum: number | null;
  total: number | null;
  /** Mostra o consumo, mas não entra no total da unidade. */
  informativo: boolean;
  urlCover: string | null;
}

/** Os medidores, quando a unidade tem mais de um do mesmo tipo; senão null. */
export function variosMedidores(item: { medidores?: MedidorDaUnidade[] | null } | null | undefined): MedidorDaUnidade[] | null {
  return item?.medidores && item.medidores.length > 1 ? item.medidores : null;
}

/**
 * "Leitura anterior" da unidade com um medidor: a que o Field usou no cálculo;
 * sem ela, a do relatório do mês anterior (que pode ser de outro medidor).
 */
export function leituraAnteriorDaUnidade(
  item: { medidores?: MedidorDaUnidade[] | null; history?: Array<{ lastReading?: { reading?: number | null } | null }> | null } | null | undefined,
): number | null {
  if (item?.medidores?.length === 1 && item.medidores[0].leituraAnterior != null) return item.medidores[0].leituraAnterior;
  return item?.history?.[0]?.lastReading?.reading ?? null;
}
