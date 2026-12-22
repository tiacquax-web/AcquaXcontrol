/**
 * Escopo de VISUALIZAÇÃO do usuário logado: o que ele pode ver.
 *
 * Regra (LGPD): cada pessoa só vê aquilo que tem permissão, e uma unidade nunca
 * vê informação de outra. Os vínculos (RoleAssignment) se somam:
 *   - sistema (equipe AcquaX) → tudo
 *   - empresa (administradora) → condomínios da empresa
 *   - condomínio (síndico)     → o condomínio inteiro
 *   - bloco                    → as unidades do bloco
 *   - apartamento (morador)    → somente a própria unidade
 *
 * Toda rota que recebe um ID do navegador (conta, condomínio, unidade, medidor…)
 * deve conferi-lo aqui antes de responder. Não basta estar logado, e não basta
 * ter permissão em "algum" condomínio.
 */
import prisma from '@/lib/prisma';
import { getUserContextsForActionOnEntity } from '@/lib/userContexts';
import { apartmentIdsOfBlocks, blockIdsOfComplexes, complexIdsOfCompanies } from '@/lib/scope-ids';

export interface AccessScope {
  system: boolean;
  companyIds: string[];
  complexIds: string[];
  blockIds: string[];
  apartmentIds: string[];
}

/**
 * Filtro que não encontra nada. Use no lugar de `{ in: [] }`: o `cleanWhere`
 * remove listas vazias, e o filtro removido passaria a devolver TUDO.
 */
export const NO_ACCESS_WHERE = { id: '__no_access__' } as const;

const unique = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((id): id is string => !!id))];

export async function getAccessScope(userId: string): Promise<AccessScope> {
  // A entidade/ação não muda o resultado (ver lib/userContexts.ts).
  const ctx = await getUserContextsForActionOnEntity(userId, 'apartment', 'read');
  return {
    system: !!ctx.system,
    companyIds: unique(ctx.companyIds),
    complexIds: unique(ctx.complexIds),
    blockIds: unique(ctx.blockIds),
    apartmentIds: unique(ctx.apartmentIds),
  };
}

/** Condomínios que o usuário vê por inteiro. `null` = todos. */
export async function wholeComplexIds(scope: AccessScope): Promise<string[] | null> {
  if (scope.system) return null;
  return unique([...scope.complexIds, ...(await complexIdsOfCompanies(scope.companyIds))]);
}

export async function seesWholeComplex(scope: AccessScope, complexId: string | null | undefined): Promise<boolean> {
  if (scope.system) return true;
  if (!complexId) return false;
  if (scope.complexIds.includes(complexId)) return true;
  if (scope.companyIds.length === 0) return false;
  const complex = await prisma.complex.findUnique({ where: { id: complexId }, select: { companyId: true } });
  return !!complex?.companyId && scope.companyIds.includes(complex.companyId);
}

type ApartmentPlace = { id: string; blockId: string | null; complexId: string | null; block: { complexId: string } | null };
const APARTMENT_PLACE = { id: true, blockId: true, complexId: true, block: { select: { complexId: true } } } as const;
const complexOf = (apartment: ApartmentPlace) => apartment.block?.complexId || apartment.complexId;

/**
 * Unidades que o usuário pode ver dentro de um condomínio.
 * `null` = todas; lista vazia = nenhuma (sem vínculo com o condomínio).
 */
export async function allowedApartmentIds(scope: AccessScope, complexId: string): Promise<string[] | null> {
  if (await seesWholeComplex(scope, complexId)) return null;
  const [own, blocks] = await Promise.all([
    scope.apartmentIds.length > 0
      ? prisma.apartment.findMany({ where: { id: { in: scope.apartmentIds } }, select: APARTMENT_PLACE })
      : [],
    scope.blockIds.length > 0
      ? prisma.block.findMany({ where: { id: { in: scope.blockIds }, complexId }, select: { id: true } })
      : [],
  ]);
  return unique([
    ...own.filter(apartment => complexOf(apartment) === complexId).map(apartment => apartment.id),
    ...(await apartmentIdsOfBlocks(blocks.map(block => block.id))),
  ]);
}

export async function canSeeApartment(scope: AccessScope, apartmentId: string): Promise<boolean> {
  if (scope.system || scope.apartmentIds.includes(apartmentId)) return true;
  if (!scope.blockIds.length && !scope.complexIds.length && !scope.companyIds.length) return false;
  const apartment = await prisma.apartment.findUnique({ where: { id: apartmentId }, select: APARTMENT_PLACE });
  if (!apartment) return false;
  if (apartment.blockId && scope.blockIds.includes(apartment.blockId)) return true;
  return seesWholeComplex(scope, complexOf(apartment));
}

/** Condomínios com que o usuário tem algum vínculo, mesmo que só por uma unidade. `null` = todos. */
export async function linkedComplexIds(scope: AccessScope): Promise<string[] | null> {
  const whole = await wholeComplexIds(scope);
  if (whole === null) return null;
  const [apartments, blocks] = await Promise.all([
    scope.apartmentIds.length > 0
      ? prisma.apartment.findMany({ where: { id: { in: scope.apartmentIds } }, select: APARTMENT_PLACE })
      : [],
    scope.blockIds.length > 0
      ? prisma.block.findMany({ where: { id: { in: scope.blockIds } }, select: { complexId: true } })
      : [],
  ]);
  return unique([...whole, ...apartments.map(complexOf), ...blocks.map(block => block.complexId)]);
}

function anyOf(conditions: Record<string, any>[]): Record<string, any> {
  const filled = conditions.filter(condition => Object.values(condition).every(value => value.in.length > 0));
  return filled.length > 0 ? { OR: filled } : { ...NO_ACCESS_WHERE };
}

/**
 * Filtros prontos por tipo de registro. Junte com `AND: [filtro]`, nunca com
 * spread, para que um filtro vindo da tela não sobrescreva o do escopo.
 */
export async function reportScopeWhere(scope: AccessScope): Promise<Record<string, any>> {
  if (scope.system) return {};
  const whole = (await wholeComplexIds(scope))!;
  return anyOf([
    { complexId: { in: whole } },
    { apartmentId: { in: unique([...scope.apartmentIds, ...(await apartmentIdsOfBlocks(scope.blockIds))]) } },
  ]);
}

export async function apartmentScopeWhere(scope: AccessScope): Promise<Record<string, any>> {
  if (scope.system) return {};
  const whole = (await wholeComplexIds(scope))!;
  return anyOf([
    { complexId: { in: whole } },
    // Unidades antigas não têm complexId gravado: chega-se a elas pelo bloco.
    { blockId: { in: unique([...scope.blockIds, ...(await blockIdsOfComplexes(whole))]) } },
    { id: { in: scope.apartmentIds } },
  ]);
}

export async function blockScopeWhere(scope: AccessScope): Promise<Record<string, any>> {
  if (scope.system) return {};
  return anyOf([{ complexId: { in: (await wholeComplexIds(scope))! } }, { id: { in: scope.blockIds } }]);
}

export async function complexScopeWhere(scope: AccessScope): Promise<Record<string, any>> {
  if (scope.system) return {};
  return anyOf([{ id: { in: (await wholeComplexIds(scope))! } }]);
}

export async function meterScopeWhere(scope: AccessScope): Promise<Record<string, any>> {
  if (scope.system) return {};
  return anyOf([
    { complexId: { in: (await wholeComplexIds(scope))! } },
    { companyId: { in: scope.companyIds } },
    { blockId: { in: scope.blockIds } },
    { apartmentId: { in: scope.apartmentIds } },
  ]);
}

/** Dos medidores pedidos, só os que o usuário pode ver. */
export async function filterVisibleMeterIds(scope: AccessScope, meterIds: string[]): Promise<string[]> {
  if (scope.system) return meterIds;
  const meters = await prisma.meter.findMany({
    where: { AND: [{ id: { in: meterIds } }, await meterScopeWhere(scope)] },
    select: { id: true },
  });
  return meters.map(meter => meter.id);
}

/** Usuários com vínculo em algum lugar que o solicitante administra. `null` = todos. */
export async function visibleUserIds(scope: AccessScope): Promise<string[] | null> {
  if (scope.system) return null;
  const complexIds = (await wholeComplexIds(scope))!;
  const blockIds = unique([...scope.blockIds, ...(await blockIdsOfComplexes(complexIds))]);
  const withoutBlock = complexIds.length > 0
    ? await prisma.apartment.findMany({ where: { complexId: { in: complexIds } }, select: { id: true } })
    : [];
  const apartmentIds = unique([
    ...scope.apartmentIds,
    ...withoutBlock.map(apartment => apartment.id),
    ...(await apartmentIdsOfBlocks(blockIds)),
  ]);
  // findRaw com $in: a lista pode ter milhares de unidades e o `in` do Prisma vira um $or gigante.
  const rows = await prisma.roleAssignment.findRaw({
    filter: {
      deletedAt: null,
      $or: [
        { contextType: 'company', contextId: { $in: scope.companyIds } },
        { contextType: 'complex', contextId: { $in: complexIds } },
        { contextType: 'block', contextId: { $in: blockIds } },
        { contextType: 'apartment', contextId: { $in: apartmentIds } },
      ],
    },
    options: { projection: { userId: 1 } },
  });
  return unique((rows as unknown as { userId?: string }[]).map(row => row.userId));
}

/**
 * Usuários cuja senha o solicitante pode redefinir. `null` = todos.
 * Nunca inclui a equipe AcquaX: redefinir a senha dela daria acesso ao sistema inteiro.
 */
export async function resettableUserIds(scope: AccessScope): Promise<string[] | null> {
  const visible = await visibleUserIds(scope);
  if (visible === null) return null;
  const assignments = visible.length > 0
    ? await prisma.roleAssignment.findMany({
        where: { userId: { in: visible } },
        select: { userId: true, contextType: true, Role: { select: { name: true } } },
      })
    : [];
  const team = new Set(assignments
    .filter(a => a.contextType === 'system'
      || ['administrador', 'programador', 'master', 'admin'].includes(a.Role?.name?.toLowerCase() || ''))
    .map(a => a.userId));
  return visible.filter(id => !team.has(id));
}
