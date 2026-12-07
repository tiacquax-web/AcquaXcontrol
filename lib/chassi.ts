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

/**
 * Distância de edição (Levenshtein) entre dois chassis já normalizados.
 * Para cedo quando passa de `max` (só nos interessa "parecido ou não").
 */
export function chassiDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Procura, entre os medidores candidatos (do mesmo apartamento e do mesmo tipo),
 * um cujo chassi seja quase igual ao digitado na planilha — um caractere
 * faltando, sobrando ou trocado (ex.: "JDE201" digitado para "JADE201").
 * Chassis longos (10+ caracteres) toleram até 2 diferenças.
 *
 * Só devolve o medidor quando há exatamente UM candidato parecido; se houver
 * mais de um, ou nenhum, devolve null (melhor não importar do que importar
 * no medidor errado). Chassis com menos de 4 caracteres nunca são aproximados.
 */
export function findSimilarChassi<T extends { register?: string | null }>(
  typed: unknown,
  candidates: T[],
): T | null {
  const wanted = normalizeChassi(typed);
  if (wanted.length < 4) return null;
  const maxDist = wanted.length >= 10 ? 2 : 1;
  const close = candidates.filter(m => {
    const reg = normalizeChassi(m.register);
    if (reg.length < 4) return false;
    return chassiDistance(wanted, reg, maxDist) <= maxDist;
  });
  return close.length === 1 ? close[0] : null;
}
