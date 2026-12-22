import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { isSessionValid } from '@/lib/users'
import { filterVisibleMeterIds, getAccessScope } from '@/lib/access-scope'

/*
  Fase 1 - Endpoint de agregação para dashboard de monitoramento de leituras.
  POST /api/monitoring/readings
  Body:
  {
    meterIds: string[]
    fromDate: string (ISO)
    toDate: string (ISO)
    mode?: 'raw' | 'dailyLast'
    view?: 'cumulative' | 'simple'
    alertsOnly?: boolean
    includeStats?: boolean
    outlierSigma?: number (default 2)
  }
*/

interface MonitoringRequestBody {
  meterIds: string[]
  fromDate: string
  toDate: string
  mode?: 'raw' | 'dailyLast'
  view?: 'cumulative' | 'simple'
  alertsOnly?: boolean
  includeStats?: boolean
  outlierSigma?: number
}

export async function POST(req: NextRequest) {
  try {
    const session = req.cookies.get('session')?.value
    const validSession = session ? await isSessionValid(session) : false
    if (!validSession) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  const userId = validSession.userId

    const body: MonitoringRequestBody = await req.json()
    if (!body.meterIds || body.meterIds.length === 0) {
      return NextResponse.json({ error: 'meterIds é obrigatório' }, { status: 400 })
    }

    // Os IDs vêm do navegador: só entram os medidores que a pessoa pode ver.
    const meterIds = await filterVisibleMeterIds(await getAccessScope(userId), body.meterIds)
    if (meterIds.length === 0) return NextResponse.json({ error: 'Proibido' }, { status: 403 })

    const from = new Date(body.fromDate)
    const to = new Date(body.toDate)
    if (isNaN(from.getTime()) || isNaN(to.getTime())) {
      return NextResponse.json({ error: 'fromDate ou toDate inválido' }, { status: 400 })
    }

    const mode = body.mode || 'dailyLast'
    const view = body.view || 'cumulative'
    const alertsOnly = body.alertsOnly || false
    const includeStats = body.includeStats !== false // default true
    const sigma = body.outlierSigma || 2

    // Buscar leituras e alarmes GL em paralelo. Alarmes são persistidos em uma
    // coleção própria e não aparecem necessariamente no campo alerts da leitura.
    const [rawReadings, rawGlAlarms, meterMetadata] = await Promise.all([
      prisma.reading.findMany({
        where: {
          meterId: { in: meterIds },
          readAt: { gte: from, lte: to },
          deletedAt: null,
          ...(alertsOnly ? { alerts: { not: null } } : {})
        },
        select: {
          id: true,
          meterId: true,
          reading: true,
          readAt: true,
          isManualReading: true,
          alerts: true,
          meter: { select: { register: true, rotation: true } }
        },
        orderBy: { readAt: 'asc' }
      }),
      prisma.glAlarm.findMany({
        where: {
          meterId: { in: meterIds },
          alarmAt: { gte: from, lte: to },
          deletedAt: null,
        },
        select: {
          id: true,
          meterId: true,
          alarmCode: true,
          criticality: true,
          alarmAt: true,
          acknowledged: true,
        },
        orderBy: { alarmAt: 'asc' },
      }),
      prisma.meter.findMany({
        where: { id: { in: meterIds }, deletedAt: null },
        select: { id: true, register: true, rotation: true },
      }),
    ])

    // Agrupar por meter
    const byMeter: Record<string, any[]> = {}
    const alarmsByMeter = new Map<string, typeof rawGlAlarms>();
    const metadataByMeter = new Map(meterMetadata.map((meter) => [meter.id, meter]));
    rawReadings.forEach(r => {
      if (!r.meterId) return // segurança: ignorar leituras sem meterId
      if (!byMeter[r.meterId]) byMeter[r.meterId] = []
      byMeter[r.meterId].push(r)
    })
    rawGlAlarms.forEach((alarm) => {
      if (!alarm.meterId) return;
      const list = alarmsByMeter.get(alarm.meterId) || [];
      list.push(alarm);
      alarmsByMeter.set(alarm.meterId, list);
    })

    function isoDay(d: Date) { return d.toISOString().split('T')[0] }

    const metersResult: any[] = []
    const distinctAlertsSet = new Set<string>()

    const meterIdsToProcess = [...new Set([...Object.keys(byMeter), ...alarmsByMeter.keys()])];
    for (const meterId of meterIdsToProcess) {
      let readings = byMeter[meterId] || []
      const meterAlarms = alarmsByMeter.get(meterId) || [];
      const metadata = metadataByMeter.get(meterId);

      if (mode === 'dailyLast') {
        // Pegar última leitura do dia
        const map = new Map<string, any>()
        readings.forEach(r => {
          const day = isoDay(r.readAt)
          const existing = map.get(day)
          if (!existing || existing.readAt < r.readAt) {
            map.set(day, r)
          }
        })
        readings = Array.from(map.values()).sort((a, b) => a.readAt.getTime() - b.readAt.getTime())
      }

      if (readings.length === 0 && meterAlarms.length === 0) continue

      // Parse alerts para array
      readings = readings.map(r => {
        let parsedAlerts: string[] = []
        if (r.alerts) {
          try { parsedAlerts = JSON.parse(r.alerts) } catch { parsedAlerts = [] }
        }
        parsedAlerts.forEach(a => distinctAlertsSet.add(a))
        return { ...r, alertsArr: parsedAlerts }
      })

      // Calcular deltas (consumo entre leituras)
      let deltas: number[] = []
      const rotation = readings[0]?.meter?.rotation || metadata?.rotation || 'Crescente'
      for (let i = 1; i < readings.length; i++) {
        const prev = readings[i - 1]
        const curr = readings[i]
        const prevVal = Number(prev.reading ?? 0)
        const currVal = Number(curr.reading ?? 0)
        const delta = rotation === 'Decrescente' ? prevVal - currVal : currVal - prevVal
        deltas.push(delta)
      }

      // Estatísticas
      let stats: any = null
      if (includeStats) {
        const positive = deltas.filter(d => d > 0)
        const negative = deltas.filter(d => d < 0)
        const totalConsumed = readings.length >= 2
          ? (rotation === 'Decrescente'
            ? (Number(readings[0].reading ?? 0) - Number(readings[readings.length - 1].reading ?? 0))
            : (Number(readings[readings.length - 1].reading ?? 0) - Number(readings[0].reading ?? 0)))
          : 0
        const avgDelta = positive.length ? positive.reduce((a, b) => a + b, 0) / positive.length : null
        let stdDev: number | null = null
        if (positive.length >= 3 && avgDelta !== null) {
          const variance = positive.reduce((acc, d) => acc + Math.pow(d - avgDelta, 2), 0) / positive.length
          stdDev = Math.sqrt(variance)
        }
        const minDelta = positive.length ? Math.min(...positive) : null
        const maxDelta = positive.length ? Math.max(...positive) : null

        // Identificar anomalias
        const anomalies: any[] = []
        for (let i = 1; i < readings.length; i++) {
          const delta = deltas[i - 1]
          const base = readings[i]
          const anomalyTypes: string[] = []
          if (delta < 0) anomalyTypes.push('NEGATIVE_CONSUMPTION')
          if (stdDev !== null && avgDelta !== null) {
            if (delta > avgDelta + sigma * stdDev) anomalyTypes.push('OUTLIER_HIGH')
            if (delta > 0 && delta < avgDelta - sigma * stdDev) anomalyTypes.push('OUTLIER_LOW')
          }
          if (base.alertsArr.length) {
            anomalyTypes.push('HAS_ALERT', ...base.alertsArr)
          }
          if (anomalyTypes.length) {
            anomalies.push({ readingId: base.id, readAt: base.readAt, delta, anomalyTypes })
          }
        }

        for (const alarm of meterAlarms) {
          anomalies.push({
            readingId: `gl-alarm:${alarm.id}`,
            readAt: alarm.alarmAt,
            delta: 0,
            anomalyTypes: ['GL_ALARM', alarm.alarmCode],
            criticality: alarm.criticality,
            acknowledged: alarm.acknowledged,
          });
          distinctAlertsSet.add('GL_ALARM');
          distinctAlertsSet.add(alarm.alarmCode);
        }

        stats = {
          totalConsumed,
          avgDelta,
          minDelta,
          maxDelta,
          stdDev,
          negativeCount: negative.length,
          alertCount: readings.filter(r => r.alertsArr.length).length + meterAlarms.length,
          anomalies
        }
      }

      // Formatar dados para gráfico: dependente do view
      const seriesData = readings.map((r, idx) => {
        const dateKey = mode === 'raw' ? r.readAt.toISOString() : isoDay(r.readAt)
        let value: number | string
        if (view === 'cumulative') {
          value = Number(r.reading ?? 0)
        } else {
          if (idx === 0) value = '-'
          else value = deltas[idx - 1]
        }
        return {
          readingId: r.id,
          meterId,
          register: readings[0]?.meter?.register || metadata?.register || meterId,
          date: dateKey,
          readAt: r.readAt.toISOString(),
          value,
          alerts: r.alertsArr,
          isManualReading: r.isManualReading,
        }
      })

      metersResult.push({
        meterId,
        register: readings[0].meter.register,
        rotation,
        readings: seriesData,
        stats
      })
    }

    return NextResponse.json({
      meters: metersResult,
      distinctAlerts: Array.from(distinctAlertsSet)
    })
  } catch (error: any) {
    console.error('Erro em /api/monitoring/readings', error)
    return NextResponse.json({ error: 'Erro interno' }, { status: 500 })
  }
}
