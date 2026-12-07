import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { validateUserSession } from '@/lib/users'
import { canRenameInComplex, loadComplexApartments } from '@/lib/apartment-rename-server'
import { needsTemporaryName, validateRename, type RenameInputRow } from '@/lib/apartment-rename'

export const maxDuration = 60

const MAX_ROWS = 5000

/**
 * Troca de nomenclatura em massa.
 * Body: { complexId, rows: RenameInputRow[], apply?: boolean }
 *  - apply=false (padrão): só valida e devolve a prévia linha a linha.
 *  - apply=true: valida de novo e, se não houver nenhum erro, grava tudo numa
 *    única transação (tudo ou nada).
 */
export async function POST(req: NextRequest): Promise<Response> {
    try {
        const { userId, error: sessionError, status: sessionStatus } = await validateUserSession(req)
        if (sessionError || !userId) return NextResponse.json({ error: sessionError || 'Sessão expirada. Entre de novo.' }, { status: sessionStatus || 401 })

        const body = await req.json().catch(() => null)
        const complexId: string | undefined = body?.complexId
        const apply = body?.apply === true
        const rawRows: unknown = body?.rows
        if (!complexId) return NextResponse.json({ error: 'Selecione o condomínio.' }, { status: 400 })
        if (!Array.isArray(rawRows) || rawRows.length === 0) return NextResponse.json({ error: 'A planilha não tem linhas.' }, { status: 400 })
        if (rawRows.length > MAX_ROWS) return NextResponse.json({ error: `A planilha tem linhas demais (máx. ${MAX_ROWS}).` }, { status: 400 })

        const rows: RenameInputRow[] = rawRows.map((r: any, i: number) => ({
            line: Number.isFinite(Number(r?.line)) ? Number(r.line) : i + 2,
            id: r?.id != null ? String(r.id) : null,
            block: r?.block != null ? String(r.block) : null,
            currentName: r?.currentName != null ? String(r.currentName) : null,
            newName: r?.newName != null ? String(r.newName) : null,
        }))

        const access = await canRenameInComplex(userId, complexId)
        if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

        const apartments = await loadComplexApartments(complexId)
        const result = validateRename(apartments, rows)

        if (!apply) return NextResponse.json({ ...result, applied: false })

        if (result.summary.errors > 0) {
            return NextResponse.json({ ...result, applied: false, error: 'Corrija os erros da planilha antes de aplicar. Nenhuma unidade foi alterada.' }, { status: 422 })
        }
        if (result.plan.length === 0) {
            return NextResponse.json({ ...result, applied: false, error: 'Nenhuma unidade com nome novo para trocar.' }, { status: 400 })
        }

        const plan = result.plan
        const temp = needsTemporaryName(plan)
        const now = new Date()
        const started = Date.now()

        // Tudo ou nada: se qualquer gravação falhar, o Mongo desfaz a transação inteira.
        await prisma.$transaction(async (tx) => {
            // 1) Quem vai assumir um nome que outra unidade do bloco ainda usa
            //    (troca em cadeia) recebe antes um nome provisório único.
            for (const p of plan) {
                if (!temp.has(p.id)) continue
                await tx.apartment.update({ where: { id: p.id }, data: { name: `__renomeando__${p.id}` } })
            }
            // 2) Nomes finais.
            for (const p of plan) {
                await tx.apartment.update({ where: { id: p.id }, data: { name: p.to, updatedByUserId: userId, updatedAt: now } })
            }
            // 3) Cópias do nome guardadas em agendamentos (campo desnormalizado).
            //    Só toca nas unidades que de fato têm agendamentos.
            const ids = plan.map(p => p.id)
            const tasks = await tx.scheduledTask.findMany({ where: { apartmentId: { in: ids } }, select: { apartmentId: true }, distinct: ['apartmentId'] })
            const schedules = await tx.recurringSchedule.findMany({ where: { apartmentId: { in: ids } }, select: { apartmentId: true }, distinct: ['apartmentId'] })
            const newName = new Map(plan.map(p => [p.id, p.to]))
            for (const t of tasks) {
                if (t.apartmentId) await tx.scheduledTask.updateMany({ where: { apartmentId: t.apartmentId }, data: { apartmentName: newName.get(t.apartmentId) } })
            }
            for (const s of schedules) {
                if (s.apartmentId) await tx.recurringSchedule.updateMany({ where: { apartmentId: s.apartmentId }, data: { apartmentName: newName.get(s.apartmentId) } })
            }
        }, { maxWait: 10_000, timeout: 55_000 })

        console.log(`[bulk-rename] complex=${complexId} user=${userId} renamed=${plan.length} temp=${temp.size} ms=${Date.now() - started}`)

        return NextResponse.json({ ...result, applied: true, renamed: plan.length })
    } catch (error: any) {
        console.error('[bulk-rename]', error)
        const msg = error?.code === 'P2002'
            ? 'Algum nome novo já está em uso no mesmo bloco (talvez alguém tenha alterado unidades agora). Nenhuma unidade foi alterada; gere a prévia de novo.'
            : error?.code === 'P2028'
                ? 'A troca demorou demais e foi cancelada. Nenhuma unidade foi alterada; tente com menos linhas por vez.'
                : 'Erro ao renomear as unidades. Nenhuma unidade foi alterada; tente de novo.'
        return NextResponse.json({ error: msg }, { status: 500 })
    }
}
