/**
 * /api/admin/trash — Lixeira (só equipe AcquaX: usuários de sistema).
 *
 * A exclusão no sistema é lógica (lib/prisma.ts transforma delete em deletedAt = agora;
 * medidores também ficam com status "Inativo"). Esta rota lista o que foi excluído e
 * permite recuperar.
 *
 * GET  ?type=meter|apartment|block&search=...  -> itens excluídos, mais recentes primeiro
 * POST { type, id }                            -> recupera o item
 */
import { NextRequest, NextResponse } from 'next/server';
import { validateUserSession } from '@/lib/users';
import { getUserContexts } from '@/lib/userContexts';
import prisma from '@/lib/prisma';

export const runtime = 'nodejs';

const TYPES = ['meter', 'apartment', 'block'] as const;
type TrashType = (typeof TYPES)[number];
const LIMIT = 200;

async function requireSystem(req: NextRequest): Promise<{ userId?: string; denied?: NextResponse }> {
  const { userId } = await validateUserSession(req);
  if (!userId) return { denied: NextResponse.json({ error: 'Não autorizado' }, { status: 401 }) };
  const ctx = await getUserContexts(userId);
  if (!ctx.system) return { denied: NextResponse.json({ error: 'Acesso restrito à equipe AcquaX.' }, { status: 403 }) };
  return { userId };
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Ids dos documentos excluídos. findRaw não passa pelo filtro global de soft delete. */
async function deletedIds(type: TrashType, search?: string): Promise<string[]> {
  const filter: any = { deletedAt: { $exists: true, $ne: null } };
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: 'i' };
    filter.$or = type === 'meter' ? [{ register: rx }, { location: rx }] : [{ name: rx }];
  }
  const options = { projection: { _id: 1 }, sort: { deletedAt: -1 }, limit: LIMIT };
  const model: any = type === 'meter' ? prisma.meter : type === 'apartment' ? prisma.apartment : prisma.block;
  const raw = (await model.findRaw({ filter, options })) as unknown as { _id: any }[];
  return raw.map((d) => String(d._id?.$oid ?? d._id));
}

const userSelect = { select: { name: true, email: true } } as const;

async function loadItem(type: TrashType, id: string) {
  // findUnique não recebe o filtro de soft delete (ver lib/prisma.ts), então acha o excluído.
  if (type === 'meter') {
    const m = await prisma.meter.findUnique({
      where: { id },
      include: {
        apartment: { include: { block: { include: { complex: true } } } },
        typeMeter: true,
        updatedByUser: userSelect,
      },
    });
    if (!m) return null;
    let complexName = m.apartment?.block?.complex?.socialName ?? null;
    if (!complexName && m.complexId) {
      const c = await prisma.complex.findUnique({ where: { id: m.complexId } });
      complexName = c?.socialName ?? null;
    }
    return {
      id: m.id,
      title: m.register,
      subtitle: [m.typeMeter?.name, m.location].filter(Boolean).join(' · '),
      complex: complexName,
      block: m.apartment?.block?.name ?? null,
      apartment: m.apartment?.name ?? null,
      deletedAt: m.deletedAt,
      deletedBy: m.updatedByUser?.name || m.updatedByUser?.email || null,
    };
  }
  if (type === 'apartment') {
    const a = await prisma.apartment.findUnique({
      where: { id },
      include: { block: { include: { complex: true } }, updatedByUser: userSelect },
    });
    if (!a) return null;
    return {
      id: a.id,
      title: a.name,
      subtitle: '',
      complex: a.block?.complex?.socialName ?? null,
      block: a.block?.name ?? null,
      apartment: a.name,
      deletedAt: a.deletedAt,
      deletedBy: a.updatedByUser?.name || a.updatedByUser?.email || null,
    };
  }
  const b = await prisma.block.findUnique({
    where: { id },
    include: { complex: true, updatedByUser: userSelect },
  });
  if (!b) return null;
  return {
    id: b.id,
    title: b.name,
    subtitle: '',
    complex: b.complex?.socialName ?? null,
    block: b.name,
    apartment: null,
    deletedAt: b.deletedAt,
    deletedBy: b.updatedByUser?.name || b.updatedByUser?.email || null,
  };
}

export async function GET(req: NextRequest) {
  const { denied } = await requireSystem(req);
  if (denied) return denied;
  const sp = req.nextUrl.searchParams;
  const type = (sp.get('type') || 'meter') as TrashType;
  if (!TYPES.includes(type)) return NextResponse.json({ error: 'Tipo inválido' }, { status: 400 });
  const search = sp.get('search')?.trim() || undefined;
  try {
    const ids = await deletedIds(type, search);
    const items = (await Promise.all(ids.map((id) => loadItem(type, id)))).filter(Boolean);
    return NextResponse.json({ items, limit: LIMIT });
  } catch (e: any) {
    console.error('[TRASH] GET', e);
    return NextResponse.json({ error: 'Erro ao carregar a lixeira' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { userId, denied } = await requireSystem(req);
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  const type = body?.type as TrashType;
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!TYPES.includes(type) || !id) return NextResponse.json({ error: 'Dados inválidos' }, { status: 400 });

  try {
    if (type === 'meter') {
      const m = await prisma.meter.findUnique({ where: { id } });
      if (!m || !m.deletedAt) return NextResponse.json({ error: 'Medidor não está na lixeira' }, { status: 404 });
      // A exclusão troca o status para "Inativo". Tenta voltar como "Ativo"; se já existir outro
      // medidor ativo com o mesmo chassi (@@unique register+status), recupera como "Inativo".
      // Medidores excluídos ficam todos "Inativo", então um excluído antigo com o mesmo chassi
      // poderia bloquear; por isso checamos conflitos só entre não excluídos.
      const ativoMesmoChassi = await prisma.meter.findFirst({ where: { register: m.register, status: 'Ativo', id: { not: id } } });
      const status = ativoMesmoChassi ? 'Inativo' : 'Ativo';
      await prisma.meter.update({ where: { id }, data: { deletedAt: null, status, updatedByUserId: userId } });
      console.log('[TRASH] restore meter', JSON.stringify({ userId, id, register: m.register, status }));
      return NextResponse.json({
        ok: true,
        status,
        message: status === 'Ativo'
          ? `Medidor ${m.register} recuperado como Ativo.`
          : `Medidor ${m.register} recuperado como Inativo, porque já existe outro medidor ativo com esse chassi.`,
      });
    }
    if (type === 'apartment') {
      const a = await prisma.apartment.findUnique({ where: { id } });
      if (!a || !a.deletedAt) return NextResponse.json({ error: 'Apartamento não está na lixeira' }, { status: 404 });
      await prisma.apartment.update({ where: { id }, data: { deletedAt: null, updatedByUserId: userId } });
      console.log('[TRASH] restore apartment', JSON.stringify({ userId, id, name: a.name }));
      return NextResponse.json({ ok: true, message: `Apartamento ${a.name} recuperado.` });
    }
    const b = await prisma.block.findUnique({ where: { id } });
    if (!b || !b.deletedAt) return NextResponse.json({ error: 'Bloco não está na lixeira' }, { status: 404 });
    await prisma.block.update({ where: { id }, data: { deletedAt: null, updatedByUserId: userId } });
    console.log('[TRASH] restore block', JSON.stringify({ userId, id, name: b.name }));
    return NextResponse.json({ ok: true, message: `Bloco ${b.name} recuperado. Os apartamentos dele, se também foram excluídos, aparecem na aba Apartamentos.` });
  } catch (e: any) {
    console.error('[TRASH] POST', e);
    if (e?.code === 'P2002') {
      return NextResponse.json({ error: 'Já existe outro registro igual ativo (mesmo nome/chassi). Exclua ou renomeie o outro antes de recuperar.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Erro ao recuperar' }, { status: 500 });
  }
}
