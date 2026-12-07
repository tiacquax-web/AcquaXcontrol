/**
 * Miniatura de foto de medidor (07/12/2026).
 *
 * O Levantamento carregava a foto ORIGINAL (varios MB) em cada miniatura de
 * 80px, e cada foto passava pelo CDN, que hoje e servido por uma funcao do
 * AcquaX Field sem cache: dezenas de fotos grandes de uma vez travavam a tela.
 *
 * Aqui a foto e baixada uma vez (direto do bucket B2 quando ha credenciais,
 * senao pelo CDN), reduzida com sharp e devolvida em WebP com cache: o CDN da
 * Vercel guarda a miniatura e a proxima visita nem chega ao servidor.
 *
 * GET /api/fotos/thumb?u=<url da foto>&w=160
 *
 * So aceita fotos do bucket (cdn.acquaxcontrol.com.br, rota /api/arquivo do
 * Field ou link do Backblaze) — que ja sao publicas no CDN —, entao nao vira
 * um proxy aberto. Se a reducao falhar, redireciona para a foto original para
 * a imagem nunca ficar quebrada por causa da miniatura.
 */
import { NextRequest, NextResponse } from 'next/server';
import sharp from 'sharp';
import { normalizePhotoUrl, photoKeyFromUrl } from '@/lib/photo-url';
import { getPhoto, isPhotoStorageConfigured } from '@/lib/services/photo-storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

async function baixarOriginal(key: string, publica: string): Promise<Buffer | null> {
  if (isPhotoStorageConfigured()) {
    try {
      const direto = await getPhoto(key);
      if (direto) return direto;
    } catch (e) {
      console.warn('[fotos/thumb] B2 falhou, tentando o CDN:', (e as Error)?.message);
    }
  }
  const r = await fetch(publica, { cache: 'no-store' });
  if (!r.ok) return null;
  return Buffer.from(await r.arrayBuffer());
}

export async function GET(req: NextRequest) {
  const alvo = req.nextUrl.searchParams.get('u') || '';
  const largura = Math.min(Math.max(Number(req.nextUrl.searchParams.get('w')) || 160, 40), 1600);

  const publica = normalizePhotoUrl(alvo);
  const key = photoKeyFromUrl(publica);
  if (!key) {
    return NextResponse.json({ error: 'Origem não permitida' }, { status: 400 });
  }

  try {
    const original = await baixarOriginal(key, publica);
    if (!original) {
      return NextResponse.json({ error: 'Foto não encontrada' }, { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
    }
    const miniatura = await sharp(original)
      .rotate()
      .resize({ width: largura, withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();

    return new NextResponse(new Uint8Array(miniatura), {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        // A foto pode ser trocada mantendo o mesmo link (aba Fotos), então o
        // cache é de 1 dia, revalidado em segundo plano depois disso.
        'Cache-Control': 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800',
        'X-Miniatura': `${largura}px ${Math.round(miniatura.length / 1024)}KB (original ${Math.round(original.length / 1024)}KB)`,
      },
    });
  } catch (e) {
    console.error('[fotos/thumb]', e);
    return NextResponse.redirect(publica, { status: 302 });
  }
}
