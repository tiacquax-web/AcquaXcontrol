/**
 * Normaliza o chassi (número de série) de um medidor para comparação.
 *
 * Planilhas costumam alterar o chassi: o Excel tira o zero à esquerda
 * ("00123" vira 123), transforma em número com casa decimal ("123.0"),
 * ou o valor vem com espaços, pontos ou traços. Para casar o chassi da
 * planilha com o cadastrado, ignoramos maiúsculas/minúsculas, espaços,
 * pontuação e zeros à esquerda.
 */
export function normalizeChassi(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = typeof value === 'number' ? String(Math.trunc(value)) : value.toString();
  s = s.trim().toUpperCase();
  // "12345.0" / "12345,00" vindos de célula numérica
  s = s.replace(/^(\d+)[.,]0+$/, '$1');
  s = s.replace(/[^0-9A-Z]/g, '');
  s = s.replace(/^0+(?=.)/, '');
  return s;
}
