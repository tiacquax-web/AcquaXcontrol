/**
 * /api/admin/reading-archive — "gavetas" de leituras antigas (só equipe AcquaX: usuários de sistema).
 *
 * GET  ?list=complexes                         -> condomínios para o seletor
 * GET  ?count=1&complexId=..&before=AAAA-MM-DD -> quantas leituras seriam arquivadas
 * GET                                          -> resumo da gaveta (condomínio × mês)
 * POST { action: 'archive', complexId, before, cursor? } -> move um lote; repita até done
 * POST { action: 'restore', complexId, month }           -> devolve um lote; repita até done
 */
import { NextRequest, NextResponse } from 'next/server';
import { validateUserSession } from '@/lib/users';
import { getUserContexts } from '@/lib/userContexts';
import prisma from '@/lib/prisma';
import { archiveStep, archiveSummary, countArchivable, restoreStep } from '@/lib/services/reading-archive-service';

export const runtime = 'nodejs';
export const maxDuration = 300;

async function requireSystem(req: NextRequest): Promise<NextResponse | null> {
  const { userId } = await validateUserSession(req);
  if (!userId) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  const ctx = await getUserContexts(userId);
  if (!ctx.system) return NextResponse.json({ error: 'Acesso restrito à equipe AcquaX.' }, { status: 403 });
  return null;
}

function parseBefore(v: unknown): Date | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  if (isNaN(d.getTime())) return null;
  // Trava de segurança: nunca arquiva o último ano.
  const limite = new Date();
  limite.setUTCFullYear(limite.getUTCFullYear() - 1);
  return d > limite ? null : d;
}

export async function GET(req: NextRequest) {
  const denied = await requireSystem(req);
  if (denied) return denied;
  const sp = req.nextUrl.searchParams;
  try {
    if (sp.get('list') === 'complexes') {
      const complexes = await prisma.complex.findMany({
        select: { id: true, socialName: true, aliasName: true },
        orderBy: { socialName: 'asc' },
      });
      return NextResponse.json({
        complexes: complexes.map((c) => ({ id: c.id, name: c.aliasName || c.socialName })),
      });
    }
    if (sp.get('count')) {
      const complexId = sp.get('complexId') || '';
      const before = parseBefore(sp.get('before'));
      if (!complexId || !before) return NextResponse.json({ error: 'Condomínio e data de corte (com pelo menos 1 ano) são obrigatórios.' }, { status: 400 });
      return NextResponse.json({ count: await countArchivable(complexId, before) });
    }
    return NextResponse.json({ rows: await archiveSummary() });
  } catch (e: any) {
    console.error('[reading-archive GET]', e);
    return NextResponse.json({ error: 'Erro ao consultar a gaveta.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireSystem(req);
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  try {
    if (body.action === 'archive') {
      const before = parseBefore(body.before);
      if (!body.complexId || !before) {
        return NextResponse.json({ error: 'Condomínio e data de corte (com pelo menos 1 ano) são obrigatórios.' }, { status: 400 });
      }
      const result = await archiveStep(String(body.complexId), before, typeof body.cursor === 'string' ? body.cursor : null);
      return NextResponse.json(result);
    }
    if (body.action === 'restore') {
      if (!body.complexId || typeof body.month !== 'string' || !/^\d{4}-\d{2}$/.test(body.month)) {
        return NextResponse.json({ error: 'Condomínio e mês (AAAA-MM) são obrigatórios.' }, { status: 400 });
      }
      const result = await restoreStep(String(body.complexId), body.month);
      return NextResponse.json(result);
    }
    return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
  } catch (e: any) {
    console.error('[reading-archive POST]', e);
    return NextResponse.json({ error: e?.message || 'Erro ao processar.' }, { status: 500 });
  }
}
