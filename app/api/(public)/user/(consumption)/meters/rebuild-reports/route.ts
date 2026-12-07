import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import prisma from '@/lib/prisma'
import { validateUserSession } from '@/lib/users'
import { getUserContextsForActionOnEntity } from '@/lib/userContexts'
import { loadComplexApartments } from '@/lib/apartment-rename-server'
import { UTILITY_LABELS } from '@/lib/utility-types'
import { parseUtility, typeMeterUtility } from '@/lib/meter-type-migration'
import { buildApartmentMonths, monthRange, normalizeMonth } from '@/lib/report-rebuild'

export const maxDuration = 60

const shiftMonth = (ym: string, delta: number) => {
    const [y, m] = ym.split('-').map(Number)
    const d = new Date(Date.UTC(y, m - 1 + delta, 1))
    return d
}

type Plan = {
    apartmentId: string
    ym: string
    action: 'create' | 'complete' | 'restore' | 'ok'
    reportId?: string
    data: Record<string, any>
}

/**
 * Monta as contas por unidade de um tipo a partir das leituras já gravadas
 * nos medidores (sem planilha). Ver lib/report-rebuild.ts.
 * Body: { complexId, utility, from: 'AAAA-MM', to: 'AAAA-MM', apply?: boolean }
 *  - Unidade/mês sem conta: cria a conta com consumo, leitura (foto) e a conta
 *    da concessionária do mês, se existir.
 *  - Conta existente sem leitura/consumo: completa só o que falta.
 *  - Conta completa: não mexe. Valores em R$ não são inventados (ficam 0
 *    em conta nova).
 */
export async function POST(req: NextRequest): Promise<Response> {
    try {
        const { userId, error: sessionError, status: sessionStatus } = await validateUserSession(req)
        if (sessionError || !userId) return NextResponse.json({ error: sessionError || 'Sessão expirada. Entre de novo.' }, { status: sessionStatus || 401 })

        const body = await req.json().catch(() => null)
        const complexId: string | undefined = body?.complexId
        const utility = parseUtility(body?.utility)
        const apply = body?.apply === true
        const months = monthRange(String(body?.from ?? ''), String(body?.to ?? ''))
        if (!complexId) return NextResponse.json({ error: 'Selecione o condomínio.' }, { status: 400 })
        if (!utility) return NextResponse.json({ error: 'Escolha o tipo.' }, { status: 400 })
        if (months.length === 0) return NextResponse.json({ error: 'Período inválido.' }, { status: 400 })

        const complex = await prisma.complex.findFirst({ where: { id: complexId }, select: { id: true, socialName: true, companyId: true } })
        if (!complex) return NextResponse.json({ error: 'Condomínio não encontrado.' }, { status: 404 })
        const contexts = await getUserContextsForActionOnEntity(userId, 'apartmentConsumptionReport', 'update')
        const allowed = contexts.system
            || contexts.complexIds.includes(complex.id)
            || (!!complex.companyId && contexts.companyIds.includes(complex.companyId))
        if (!allowed) return NextResponse.json({ error: 'Você não tem permissão para alterar as contas deste condomínio.' }, { status: 403 })

        const apartments = await loadComplexApartments(complexId)
        const aptById = new Map(apartments.map(a => [a.id, a]))
        const apartmentIds = apartments.map(a => a.id)

        const rawTypeMeters = (await prisma.typeMeter.findRaw({ filter: {}, options: { projection: { _id: 1, name: 1, acronym: 1 } } })) as unknown as Array<{ _id: string; name?: string; acronym?: string }>
        const typeIds = rawTypeMeters.filter(t => typeMeterUtility(t) === utility).map(t => String(t._id))

        const meters = apartmentIds.length === 0 || typeIds.length === 0 ? [] : await prisma.meter.findMany({
            where: { apartmentId: { in: apartmentIds }, typeMeterId: { in: typeIds } },
            select: { id: true, apartmentId: true, main: true, rotation: true },
        })
        const aptsWithMeter = new Set(meters.map(m => m.apartmentId))

        // Leituras do período, com folga antes (leitura anterior) e depois
        // (leitura do mês feita no começo do mês seguinte).
        const readings = meters.length === 0 ? [] : await prisma.reading.findMany({
            where: {
                meterId: { in: meters.map(m => m.id) },
                readAt: { gte: shiftMonth(months[0], -6), lt: shiftMonth(months[months.length - 1], 3) },
            },
            select: { id: true, meterId: true, reading: true, readAt: true, readAtDate: true, monthRef: true, yearRef: true, urlCover: true },
        })
        const computed = buildApartmentMonths(
            meters,
            readings.filter(r => r.meterId).map(r => ({ ...r, meterId: r.meterId as string })),
            months,
        )

        // Contas existentes do tipo (inclusive excluídas: o índice único
        // ano/mês/unidade/tipo vale para elas também).
        const existing = apartmentIds.length === 0 ? [] : ((await prisma.apartmentConsumptionReport.findRaw({
            filter: { apartmentId: { $in: apartmentIds }, utilityType: utility, yearRef: { $in: Array.from(new Set(months.map(m => m.slice(0, 4)))) } },
            options: { projection: { _id: 1, apartmentId: 1, monthRef: 1, yearRef: 1, lastReadingId: 1, consumption: 1, consumptionGasValue: 1, dealershipReadingId: 1, deletedAt: 1 } },
        })) as unknown as Array<Record<string, any>>)
        const existingByKey = new Map<string, Record<string, any>>()
        for (const r of existing) {
            const m = normalizeMonth(r.monthRef)
            if (!m) continue
            const key = `${r.apartmentId}|${r.yearRef}-${m}`
            const prev = existingByKey.get(key)
            // Prefere a conta ativa se houver mais de uma (dados legados).
            if (!prev || (prev.deletedAt && !r.deletedAt)) existingByKey.set(key, r)
        }

        // Conta da concessionária do tipo em cada mês (para ligar a conta da unidade).
        const drs = await prisma.dealershipReading.findMany({
            where: { complexId, type: utility },
            select: { id: true, monthRef: true, yearRef: true },
        })
        const drByYm = new Map<string, string>()
        for (const d of drs) {
            const m = normalizeMonth(d.monthRef)
            if (m && d.yearRef) drByYm.set(`${d.yearRef}-${m}`, d.id)
        }

        const plans: Plan[] = []
        for (const c of computed) {
            const key = `${c.apartmentId}|${c.ym}`
            const [yearRef, monthRef] = c.ym.split('-')
            const consumption = c.consumption ?? 0
            const drId = drByYm.get(c.ym) ?? null
            const ex = existingByKey.get(key)
            const apt = aptById.get(c.apartmentId)
            const full: Record<string, any> = {
                monthRef, yearRef,
                consumption,
                totalConsumption: consumption,
                consumptionCost: 0, sewageCost: 0, partial: 0, totalUnit: 0,
                consumptionGasValue: utility === 'gas' ? consumption : 0,
                totalGasValue: 0,
                consumptionEnergyValue: 0,
                totalEnergyValue: 0,
                lastReadingId: c.lastReadingId,
                dealershipReadingId: drId,
                utilityType: utility,
                apartmentId: c.apartmentId,
                blockId: apt?.blockId ?? null,
                complexId,
                companyId: complex.companyId ?? null,
            }
            if (!ex) {
                plans.push({ apartmentId: c.apartmentId, ym: c.ym, action: 'create', data: full })
                continue
            }
            const exId = String(ex._id)
            if (ex.deletedAt) {
                const { apartmentId: _a, utilityType: _u, monthRef: _m, yearRef: _y, ...rest } = full
                plans.push({ apartmentId: c.apartmentId, ym: c.ym, action: 'restore', reportId: exId, data: { ...rest, deletedAt: null } })
                continue
            }
            const patch: Record<string, any> = {}
            if (!ex.lastReadingId) patch.lastReadingId = c.lastReadingId
            const exConsumption = utility === 'gas' ? (Number(ex.consumptionGasValue) || Number(ex.consumption) || 0) : (Number(ex.consumption) || 0)
            if (!exConsumption && consumption > 0) {
                patch.consumption = consumption
                patch.totalConsumption = consumption
                if (utility === 'gas') patch.consumptionGasValue = consumption
            }
            if (!ex.dealershipReadingId && drId) patch.dealershipReadingId = drId
            plans.push({ apartmentId: c.apartmentId, ym: c.ym, action: Object.keys(patch).length > 0 ? 'complete' : 'ok', reportId: exId, data: patch })
        }

        // Resumo por mês.
        const computedByYm = new Map<string, typeof computed>()
        for (const c of computed) {
            const arr = computedByYm.get(c.ym) ?? []
            arr.push(c)
            computedByYm.set(c.ym, arr)
        }
        const summary = months.map(ym => {
            const list = computedByYm.get(ym) ?? []
            const ps = plans.filter(p => p.ym === ym)
            return {
                ym,
                withReading: list.length,
                withPhoto: list.filter(c => c.hasPhoto).length,
                noPrevious: list.filter(c => c.consumption == null).length,
                withoutReading: Math.max(0, aptsWithMeter.size - list.length),
                create: ps.filter(p => p.action === 'create' || p.action === 'restore').length,
                complete: ps.filter(p => p.action === 'complete').length,
                ok: ps.filter(p => p.action === 'ok').length,
                hasDealershipReading: drByYm.has(ym),
            }
        })
        const totals = {
            apartmentsWithMeter: aptsWithMeter.size,
            meters: meters.length,
            readings: readings.length,
            create: plans.filter(p => p.action === 'create' || p.action === 'restore').length,
            complete: plans.filter(p => p.action === 'complete').length,
            ok: plans.filter(p => p.action === 'ok').length,
        }
        const preview = { complexName: complex.socialName, utility, utilityLabel: UTILITY_LABELS[utility], months: summary, totals }

        if (!apply) return NextResponse.json({ ...preview, applied: false })

        const todo = plans.filter(p => p.action !== 'ok')
        if (todo.length === 0) return NextResponse.json({ ...preview, applied: false, error: 'Não há contas para criar ou completar nesse período.' }, { status: 400 })

        const started = Date.now()
        const creates = todo.filter(p => p.action === 'create').map(p => ({ id: randomUUID(), ...p.data, createdByUserId: userId, createdAt: new Date() }))
        let created = 0
        for (let i = 0; i < creates.length; i += 500) {
            const r = await prisma.apartmentConsumptionReport.createMany({ data: creates.slice(i, i + 500) as any })
            created += r.count
        }
        const updates = todo.filter(p => p.action !== 'create')
        let updated = 0
        for (let i = 0; i < updates.length; i += 50) {
            const batch = updates.slice(i, i + 50)
            const res = await Promise.allSettled(batch.map(p => prisma.apartmentConsumptionReport.update({
                where: { id: p.reportId! },
                data: { ...p.data, updatedByUserId: userId },
            })))
            updated += res.filter(r => r.status === 'fulfilled').length
            res.forEach(r => { if (r.status === 'rejected') console.error('[rebuild-reports] update', r.reason?.message) })
        }

        console.log(`[meters/rebuild-reports] complex=${complexId} user=${userId} ${utility} ${months[0]}..${months[months.length - 1]} created=${created} updated=${updated} ms=${Date.now() - started}`)
        return NextResponse.json({ ...preview, applied: true, created, updated })
    } catch (error: any) {
        console.error('[meters/rebuild-reports]', error)
        const msg = error?.code === 'P2002'
            ? 'Alguma conta já existia (talvez criada agora por outra importação). Gere a prévia de novo e confirme: o que já foi feito não é repetido.'
            : 'Erro ao montar as contas. Gere a prévia de novo e confirme: o que já foi feito não é repetido.'
        return NextResponse.json({ error: msg }, { status: 500 })
    }
}
