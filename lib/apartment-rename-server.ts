import prisma from '@/lib/prisma'
import { getUserContextsForActionOnEntity } from '@/lib/userContexts'
import type { RenameApartment } from '@/lib/apartment-rename'

/**
 * Confere se o usuário pode alterar unidades do condomínio inteiro
 * (acesso de sistema, ao condomínio ou à empresa dona dele).
 */
export async function canRenameInComplex(userId: string, complexId: string): Promise<{ ok: boolean; complexName?: string; status: number; error?: string }> {
    const complex = await prisma.complex.findFirst({ where: { id: complexId }, select: { id: true, socialName: true, companyId: true } })
    if (!complex) return { ok: false, status: 404, error: 'Condomínio não encontrado.' }
    const contexts = await getUserContextsForActionOnEntity(userId, 'apartment', 'update')
    const allowed = contexts.system
        || contexts.complexIds.includes(complex.id)
        || (!!complex.companyId && contexts.companyIds.includes(complex.companyId))
    if (!allowed) return { ok: false, status: 403, error: 'Você não tem permissão para alterar as unidades deste condomínio.' }
    return { ok: true, status: 200, complexName: complex.socialName }
}

/** Unidades ativas do condomínio (com e sem bloco), com o nome do bloco. */
export async function loadComplexApartments(complexId: string): Promise<RenameApartment[]> {
    const blocks = await prisma.block.findMany({ where: { complexId }, select: { id: true, name: true } })
    const blockName = new Map(blocks.map(b => [b.id, b.name]))
    const apartments = await prisma.apartment.findMany({
        where: {
            OR: [
                ...(blocks.length > 0 ? [{ blockId: { in: blocks.map(b => b.id) } }] : []),
                { complexId, OR: [{ blockId: null }, { blockId: { isSet: false } }] },
            ],
        },
        select: { id: true, name: true, blockId: true },
    })
    const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' })
    return apartments
        .map(a => ({ id: a.id, name: a.name, blockId: a.blockId ?? null, blockName: a.blockId ? (blockName.get(a.blockId) ?? null) : null }))
        .sort((a, b) => collator.compare(a.blockName ?? '', b.blockName ?? '') || collator.compare(a.name, b.name))
}
