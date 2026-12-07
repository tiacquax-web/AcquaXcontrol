/**
 * Endereços das fotos de medidor (Reading.urlCover) — seguro para o navegador.
 *
 * 07/12/2026 — "as fotos estão demorando muito a abrir" e "Bosque Araguaia,
 * dezembro, que veio do Field, a foto não abre":
 *
 * 1. Foto que não abre: desde 24/11 o AcquaX Field guarda a foto como rota
 *    interna dele ("/api/arquivo/<objeto>?t=<token>&v=<carimbo>") e as leituras
 *    publicadas em dez/2026 chegaram ao Control com esse caminho RELATIVO. No
 *    Control esse caminho não existe e a imagem quebra. Aqui qualquer link do
 *    bucket (rota interna do Field, absoluta ou relativa, ou link direto do
 *    Backblaze) volta para o endereço público do CDN, o mesmo das fotos antigas.
 *
 * 2. Lentidão: a tela carregava a foto ORIGINAL (vários MB) em cada miniatura
 *    de 80px. `photoThumbUrl` aponta para /api/fotos/thumb, que devolve a foto
 *    reduzida em WebP com cache longo.
 */

export const PHOTO_CDN_HOST = 'cdn.acquaxcontrol.com.br';
export const PHOTO_CDN_ORIGIN = `https://${PHOTO_CDN_HOST}`;

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function encodeKey(key: string): string {
  return key
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => encodeURIComponent(s))
    .join('/');
}

/** Pega o ?v=<carimbo> (versão da foto) para o navegador não reaproveitar a antiga. */
function versionParam(url: string): string | null {
  const m = url.match(/[?&]v=([^&#]*)/);
  return m && m[1] ? safeDecode(m[1]) : null;
}

/**
 * Caminho do objeto no bucket a partir de um link de foto, ou null se o link
 * não for do bucket de fotos (ex.: data:, outro site).
 */
export function photoKeyFromUrl(url: string | null | undefined): string | null {
  const u = String(url ?? '').trim();
  if (!u || /^(data|blob):/i.test(u)) return null;

  // Rota interna do AcquaX Field: /api/arquivo/<objeto>[?t=...&v=...]
  // (relativa, ou absoluta em qualquer domínio)
  const interna = u.match(/^(?:https?:\/\/[^/]+)?\/api\/arquivo\/([^?#]+)/i);
  if (interna) return safeDecode(interna[1]).replace(/^\/+/, '') || null;

  // Link direto do Backblaze: https://f005.backblazeb2.com/file/<bucket>/<objeto>
  const b2 = u.match(/^https?:\/\/[^/]*backblazeb2\.com\/file\/[^/]+\/([^?#]+)/i);
  if (b2) return safeDecode(b2[1]).replace(/^\/+/, '') || null;

  // CDN: https://cdn.acquaxcontrol.com.br/<objeto>
  try {
    const parsed = new URL(u);
    if (parsed.host.toLowerCase() !== PHOTO_CDN_HOST) return null;
    return safeDecode(parsed.pathname).replace(/^\/+/, '') || null;
  } catch {
    return null;
  }
}

/**
 * Endereço público e absoluto da foto. Links do bucket viram link do CDN;
 * qualquer outro link volta como veio.
 */
export function normalizePhotoUrl(url: string | null | undefined): string {
  const u = String(url ?? '').trim();
  if (!u) return '';
  const key = photoKeyFromUrl(u);
  if (!key) return u;
  // Já é do CDN: mantém exatamente como está (inclusive ?v=)
  if (/^https?:\/\/cdn\.acquaxcontrol\.com\.br\//i.test(u)) return u;
  const v = versionParam(u);
  return `${PHOTO_CDN_ORIGIN}/${encodeKey(key)}${v ? `?v=${encodeURIComponent(v)}` : ''}`;
}

/**
 * Miniatura da foto (WebP reduzido) para listas e tabelas. Fotos fora do CDN
 * (ex.: data: de leituras antigas) voltam como estão.
 */
export function photoThumbUrl(url: string | null | undefined, width = 160): string {
  const full = normalizePhotoUrl(url);
  if (!full || !photoKeyFromUrl(full)) return full;
  return `/api/fotos/thumb?u=${encodeURIComponent(full)}&w=${Math.round(width)}`;
}
