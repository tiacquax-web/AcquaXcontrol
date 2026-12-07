import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { validateUserSession } from '@/lib/users'
import { getUserContextsForActionOnEntity } from '@/lib/userContexts'
import { loadComplexApartments } from '@/lib/apartment-rename-server'
import { UTILITY_LABELS } from '@/lib/utility-types'
import { DEFAULT_ACRONYMS, parseUtility, pickTargetTypeMeter, remapReportValues, typeMeterUtility } from '@/lib/meter-type-migration'

export const maxDuration = 60

/**
 * Migra o tipo de medição de medidores de um condomínio (ex.: Gás → Água Quente).
 * Body: { complexId, from, to, meterIds?: string[], includeBills?: boolean, apply?: boolean }
 *  - apply=false (padrão): devolve a prévia (medidores do tipo de origem, contas afetadas).
 *  - apply=true: troca o tipo dos medidores escolhidos (meterIds) e, se
 *    includeBills, também as contas do condomínio do tipo de origem.
 * Chassi, leituras, histórico e vínculos dos medidores não mudam.
 * Pode ser repetido sem efeito colateral: o que já foi migrado não é mais do
 * tipo de origem e fica de fora.
 */
export async function POST(req: NextRequest): Promise<Response> {
    try {
        const { userId, error: sessionError, status: sessionStatus } = await validateUserSession(req)
        if (sessionError || !userId) return NextResponse.json({ error: sessionError || 'Sessão expirada. Entre de novo.' }, { status: sessionStatus || 401 })

        const body = await req.json().catch(() => null)
        const complexId: string | undefined = body?.complexId
        const from = parseUtility(body?.from)
        const to = parseUtility(body?.to)
        const apply = body?.apply === true
        const includeBills = body?.includeBills === true
        if (!complexId) return NextResponse.json({ error: 'Selecione o condomínio.' }, { status: 400 })
        if (!from || !to) return NextResponse.json({ error: 'Escolha o tipo atual e o tipo novo.' }, { status: 400 })
        if (from === to) return NextResponse.json({ error: 'O tipo novo precisa ser diferente do atual.' }, { status: 400 })

        const complex = await prisma.complex.findFirst({ where: { id: complexId }, select: { id: true, socialName: true, companyId: true } })
        if (!complex) return NextResponse.json({ error: 'Condomínio não encontrado.' }, { status: 404 })
        const contexts = await getUserContextsForActionOnEntity(userId, 'meter', 'update')
        const allowed = contexts.system
            || contexts.complexIds.includes(complex.id)
            || (!!complex.companyId && contexts.companyIds.includes(complex.companyId))
        if (!allowed) return NextResponse.json({ error: 'Você não tem permissão para alterar os medidores deste condomínio.' }, { status: 403 })

        // Medidores do condomínio (pelas unidades, sem filtro relacional) e do tipo de origem.
        const apartments = await loadComplexApartments(complexId)
        const aptById = new Map(apartments.map(a => [a.id, a]))
        const apartmentIds = apartments.map(a => a.id)
        // Ativos (para escolher o destino) e todos, inclusive excluídos (um medidor
        // pode apontar para um tipo que foi excluído depois). findRaw não passa
        // pelo filtro global de excluídos do lib/prisma.ts.
        const typeMeters = await prisma.typeMeter.findMany({ select: { id: true, name: true, acronym: true } })
        const rawTypeMeters = (await prisma.typeMeter.findRaw({ filter: {}, options: { projection: { _id: 1, name: 1, acronym: 1 } } })) as unknown as Array<{ _id: string; name?: string; acronym?: string }>
        const allTypeMeters = rawTypeMeters.map(t => ({ id: String(t._id), name: t.name ?? '', acronym: t.acronym ?? '' }))
        const tmById = new Map(allTypeMeters.map(t => [t.id, t]))

        const meters = apartmentIds.length === 0 ? [] : await prisma.meter.findMany({
            where: { apartmentId: { in: apartmentIds } },
            select: { id: true, register: true, status: true, location: true, apartmentId: true, typeMeterId: true },
        })
        const sourceMeters = meters.filter(m => typeMeterUtility(tmById.get(m.typeMeterId)) === from)
        const toCount = meters.filter(m => typeMeterUtility(tmById.get(m.typeMeterId)) === to).length

        const readingCounts = sourceMeters.length === 0 ? [] : await prisma.reading.groupBy({
            by: ['meterId'],
            // groupBy não passa pelo filtro global de excluídos: filtra aqui.
            where: { meterId: { in: sourceMeters.map(m => m.id) }, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
            _count: { _all: true },
        })
        const readingsByMeter = new Map(readingCounts.map(r => [r.meterId, r._count._all]))

        const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' })
        const meterRows = sourceMeters.map(m => {
            const apt = aptById.get(m.apartmentId)
            return {
                id: m.id,
                register: m.register,
                status: m.status,
                location: m.location ?? null,
                block: apt?.blockName ?? null,
                apartment: apt?.name ?? null,
                typeName: tmById.get(m.typeMeterId)?.name ?? '',
                readings: readingsByMeter.get(m.id) ?? 0,
            }
        }).sort((a, b) => collator.compare(a.block ?? '', b.block ?? '') || collator.compare(a.apartment ?? '', b.apartment ?? '') || collator.compare(a.register, b.register))

        // Contas do condomínio guardadas com o tipo de origem.
        const dealershipReadings = await prisma.dealershipReading.findMany({
            where: { complexId, type: from },
            select: { id: true, monthRef: true, yearRef: true },
        })
        const reports = apartmentIds.length === 0 ? [] : await prisma.apartmentConsumptionReport.findMany({
            where: { apartmentId: { in: apartmentIds }, utilityType: from },
            select: {
                id: true, apartmentId: true, monthRef: true, yearRef: true,
                consumption: true, totalUnit: true, consumptionGasValue: true, totalGasValue: true,
                consumptionEnergyValue: true, totalEnergyValue: true,
            },
        })
        // A unicidade (ano, mês, unidade, tipo) não olha deletedAt: confere contra todos.
        // findRaw não aplica o filtro global de excluídos.
        const existingTo = reports.length === 0 ? [] : ((await prisma.apartmentConsumptionReport.findRaw({
            filter: { apartmentId: { $in: Array.from(new Set(reports.map(r => r.apartmentId))) }, utilityType: to },
            options: { projection: { apartmentId: 1, monthRef: 1, yearRef: 1 } },
        })) as unknown as Array<{ apartmentId: string; monthRef: string; yearRef: string }>)
        const key = (r: { apartmentId: string; monthRef: string; yearRef: string }) => `${r.apartmentId}|${r.yearRef}|${r.monthRef}`
        const takenKeys = new Set(existingTo.map(key))
        const reportsToMove = reports.filter(r => !takenKeys.has(key(r)))
        const reportConflicts = reports.length - reportsToMove.length

        const target = pickTargetTypeMeter(typeMeters, to)
        const preview = {
            complexName: complex.socialName,
            from, to,
            fromLabel: UTILITY_LABELS[from],
            toLabel: UTILITY_LABELS[to],
            targetTypeMeter: target ? { name: target.name, acronym: target.acronym, willCreate: false } : { name: UTILITY_LABELS[to], acronym: DEFAULT_ACRONYMS[to], willCreate: true },
            meters: meterRows,
            metersAlreadyTo: toCount,
            bills: {
                dealershipReadings: dealershipReadings.length,
                reports: reportsToMove.length,
                reportConflicts,
            },
        }

        if (!apply) return NextResponse.json({ ...preview, applied: false })

        // ----- Aplicar -----
        const requestedIds: string[] = Array.isArray(body?.meterIds) ? body.meterIds.map((x: unknown) => String(x)) : []
        const sourceIds = new Set(sourceMeters.map(m => m.id))
        const unknown = requestedIds.filter(id => !sourceIds.has(id))
        if (unknown.length > 0) {
            return NextResponse.json({ ...preview, applied: false, error: `${unknown.length} medidor(es) escolhido(s) não são mais do tipo ${UTILITY_LABELS[from]} neste condomínio (talvez já tenham sido migrados). Gere a prévia de novo.` }, { status: 409 })
        }
        const meterIds = Array.from(new Set(requestedIds))
        const migratingAll = meterIds.length === sourceIds.size
        if (includeBills && !migratingAll) {
            return NextResponse.json({ ...preview, applied: false, error: 'Para mudar também as contas do condomínio, selecione todos os medidores do tipo atual.' }, { status: 400 })
        }
        const billsToMove = includeBills ? dealershipReadings.length + reportsToMove.length : 0
        if (meterIds.length === 0 && billsToMove === 0) {
            return NextResponse.json({ ...preview, applied: false, error: 'Selecione ao menos um medidor.' }, { status: 400 })
        }

        const started = Date.now()

        // Tipo de medidor de destino: cria se ainda não existir (ex.: "Água Quente"/AQ).
        let targetId = target?.id
        if (!targetId) {
            const created = await prisma.typeMeter.create({ data: { name: UTILITY_LABELS[to], acronym: DEFAULT_ACRONYMS[to], createdByUserId: userId } })
            targetId = created.id
        }

        // 1) Medidores: só o vínculo com o tipo muda (filtro pelo tipo de origem
        //    evita mexer em quem mudou entre a prévia e a confirmação).
        let metersUpdated = 0
        if (meterIds.length > 0) {
            const fromTypeIds = allTypeMeters.filter(t => typeMeterUtility(t) === from).map(t => t.id)
            const r = await prisma.meter.updateMany({
                where: { id: { in: meterIds }, typeMeterId: { in: fromTypeIds } },
                data: { typeMeterId: targetId, updatedByUserId: userId },
            })
            metersUpdated = r.count
        }

        // 2) Contas do condomínio (opcional).
        let dealershipUpdated = 0
        let reportsUpdated = 0
        if (includeBills) {
            if (dealershipReadings.length > 0) {
                const r = await prisma.dealershipReading.updateMany({
                    where: { id: { in: dealershipReadings.map(d => d.id) }, type: from },
                    data: { type: to, updatedByUserId: userId },
                })
                dealershipUpdated = r.count
            }
            // Cada conta por unidade tem valores próprios: atualização em lote
            // (um comando por 500) em vez de uma ida ao banco por conta.
            const CHUNK = 500
            for (let i = 0; i < reportsToMove.length; i += CHUNK) {
                const slice = reportsToMove.slice(i, i + CHUNK)
                const res: any = await prisma.$runCommandRaw({
                    update: 'ApartmentConsumptionReports',
                    updates: slice.map(r => ({
                        q: { _id: r.id, utilityType: from },
                        // pipeline update: updatedAt como Date pelo próprio servidor ($$NOW)
                        u: [{ $set: { ...remapReportValues(r, from, to), updatedByUserId: userId, updatedAt: '$$NOW' } }],
                    })),
                    ordered: false,
                })
                reportsUpdated += Number(res?.nModified ?? res?.n ?? 0)
            }
        }

        console.log(`[meters/migrate-type] complex=${complexId} user=${userId} ${from}->${to} meters=${metersUpdated} dealership=${dealershipUpdated} reports=${reportsUpdated} ms=${Date.now() - started}`)

        return NextResponse.json({
            ...preview,
            applied: true,
            metersUpdated,
            dealershipReadingsUpdated: dealershipUpdated,
            reportsUpdated,
        })
    } catch (error: any) {
        console.error('[meters/migrate-type]', error)
        return NextResponse.json({ error: 'Erro ao migrar o tipo dos medidores. Gere a prévia de novo e confirme: o que já foi migrado não é repetido.' }, { status: 500 })
    }
}
