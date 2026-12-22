import { NextRequest, NextResponse } from 'next/server';
import { validateUserSession } from '@/lib/users';
import { getUserContextsForActionOnEntity } from '@/lib/userContexts';

/** Rotas exclusivas da equipe AcquaX. Devolve a resposta de recusa, ou `null` se pode seguir. */
export async function denyUnlessSystem(req: NextRequest): Promise<NextResponse | null> {
  const { userId } = await validateUserSession(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { system } = await getUserContextsForActionOnEntity(userId, 'complex', 'read');
  return system ? null : NextResponse.json({ error: 'Acesso restrito à equipe AcquaX.' }, { status: 403 });
}
