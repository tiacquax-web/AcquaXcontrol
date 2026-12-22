/**
 * GET /api/levantamento?complex_id=..&from=AAAA-MM&to=AAAA-MM&utility_type=..[&apartment_id=..]
 *
 * Todos os meses do Levantamento de Consumo em uma única chamada.
 * Ver lib/services/levantamento-service.ts.
 */
import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { validateUserSession } from '@/lib/users';
import { getUserContextsForActionOnEntity } from '@/lib/userContexts';
import { isUtilityKey } from '@/lib/utility-types';
import { gerarLevantamento, type MesRef } from '@/lib/services/levantamento-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_MESES = 36;

function mesesEntre(from: string, to: string): MesRef[] | null {
  const formato = /^(\d{4})-(0[1-9]|1[0-2])$/;
  const a = from.match(formato);
  const b = to.match(formato);
  if (!a || !b) return null;
  const inicio = Number(a[1]) * 12 + Number(a[2]) - 1;
  const fim = Number(b[1]) * 12 + Number(b[2]) - 1;
  if (fim < inicio || fim - inicio >= MAX_MESES) return null;
  return Array.from({ length: fim - inicio + 1 }, (_, i) => ({
    year: String(Math.floor((inicio + i) / 12)),
    month: String(((inicio + i) % 12) + 1).padStart(2, '0'),
  }));
}

type Contextos = Awaited<ReturnType<typeof getUserContextsForActionOnEntity>>;

/** Vê o condomínio inteiro: sistema, empresa, condomínio ou bloco dele. */
async function veCondominioInteiro(ctx: Contextos, complexId: string): Promise<boolean> {
  if (ctx.system || ctx.complexIds.includes(complexId)) return true;
  if (ctx.companyIds.length > 0) {
    const cx = await prisma.complex.findUnique({ where: { id: complexId }, select: { companyId: true } });
    if (cx?.companyId && ctx.companyIds.includes(cx.companyId)) return true;
  }
  if (ctx.blockIds.length > 0) {
    const bloco = await prisma.block.findFirst({ where: { id: { in: ctx.blockIds }, complexId }, select: { id: true } });
    if (bloco) return true;
  }
  return false;
}

function levantamentoDeExemplo({ month, year }: MesRef) {
  return {
    month,
    year,
    dealershipReading: null,
    items: [{
      id: `preview-report-${year}-${month}`,
      monthRef: month,
      yearRef: year,
      consumption: 12.5,
      totalUnit: 150,
      partial: 1,
      apartmentId: 'preview-apt',
      apartment: { id: 'preview-apt', name: '101', block: { id: 'preview-block', name: 'Bloco A' } },
      lastReading: { id: 'preview-reading', reading: 123.456, readAtDate: `${year}-${month}-10`, urlCover: null },
      history: [],
      dealershipReading: null,
    }],
  };
}

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const { userId, error } = await validateUserSession(req);
    if (error || !userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const params = req.nextUrl.searchParams;
    const complexId = params.get('complex_id');
    const apartmentId = params.get('apartment_id');
    const utilityType = params.get('utility_type');
    const meses = mesesEntre(params.get('from') || '', params.get('to') || '');

    if (!complexId || !meses || !isUtilityKey(utilityType)) {
      return NextResponse.json(
        { error: `Informe complex_id, utility_type e from/to (AAAA-MM, até ${MAX_MESES} meses)` },
        { status: 400 },
      );
    }

    const contextos = await getUserContextsForActionOnEntity(userId, 'apartmentConsumptionReport', 'read');

    // "Ver como morador": unidade fictícia usada por administradores no preview.
    if (apartmentId?.startsWith('preview-') && contextos.system) {
      return NextResponse.json({ months: meses.map(levantamentoDeExemplo) });
    }

    let apartmentIds: string[] | undefined = apartmentId ? [apartmentId] : undefined;
    if (!(await veCondominioInteiro(contextos, complexId))) {
      // Morador: somente as próprias unidades.
      apartmentIds = contextos.apartmentIds.filter((id): id is string => !!id && (!apartmentId || id === apartmentId));
    }

    return NextResponse.json({ months: await gerarLevantamento({ complexId, meses, utilityType, apartmentIds }) });
  } catch (e) {
    console.error('[API levantamento]', e);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
