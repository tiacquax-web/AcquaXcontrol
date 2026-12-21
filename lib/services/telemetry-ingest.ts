/**
 * lib/services/telemetry-ingest.ts
 *
 * Recebimento de telemetria enviada por sistemas externos (SigmaPi) via API Key.
 * Usado por:
 *   POST /api/v1/telemetry/meters      — leituras de medidores (várias por dia)
 *   POST /api/v1/telemetry/reservoirs  — nível dos reservatórios (caixas d'água)
 *
 * Substitui a importação da Group Link: as leituras são gravadas do mesmo jeito
 * (Reading com isManualReading=false), então Monitoramento, alertas e relatórios
 * continuam funcionando sem mudança.
 */

import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authenticateApiKey, logApiUsage, type AuthenticatedApiKey } from '@/lib/api/apiKeyAuth';

export const TELEMETRY_MAX_ITEMS = 1000;
const INSERT_BATCH_SIZE = 500;
// Tolerância para relógio adiantado do equipamento
const FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

export interface IngestError {
    index: number;
    id?: string;
    error: string;
}

export interface IngestResult {
    received: number;
    created: number;
    duplicates: number;
    errors: IngestError[];
}

function parseDate(value: unknown): Date | null {
    if (value === undefined || value === null || value === '') return null;
    const d = typeof value === 'number' ? new Date(value) : new Date(String(value));
    if (isNaN(d.getTime())) return null;
    if (d.getTime() > Date.now() + FUTURE_TOLERANCE_MS) return null;
    return d;
}

function toNumber(value: unknown): number | null {
    if (value === undefined || value === null || value === '') return null;
    const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
}

function optionalNumber(value: unknown): number | undefined {
    const n = toNumber(value);
    return n === null ? undefined : n;
}

/**
 * Trata uma requisição de telemetria: autentica, valida o corpo, grava e registra o uso.
 */
export async function handleTelemetryPost(
    req: NextRequest,
    opts: {
        endpoint: string;
        permission: string;
        listKey: string;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ingest: (items: any[], apiKey: AuthenticatedApiKey) => Promise<IngestResult>;
    },
): Promise<Response> {
    const start = Date.now();
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '';

    const auth = await authenticateApiKey(req, [opts.permission]);
    if (auth.error || !auth.apiKey) {
        return NextResponse.json({ error: auth.error, code: 'UNAUTHORIZED' }, { status: auth.status });
    }

    const log = (statusCode: number, errorMessage?: string) => logApiUsage({
        apiKeyId: auth.apiKey!.id, method: 'POST', endpoint: opts.endpoint, statusCode,
        ipAddress: ip, userAgent: req.headers.get('user-agent') || undefined,
        responseTimeMs: Date.now() - start, errorMessage,
    });

    try {
        const body = await req.json().catch(() => null);
        const items = extractItems(body, opts.listKey);
        if (!items || items.length === 0) {
            await log(400, 'corpo vazio ou inválido');
            return NextResponse.json({ error: `Corpo inválido. Envie { "${opts.listKey}": [ ... ] }.`, code: 'BAD_REQUEST' }, { status: 400 });
        }
        if (items.length > TELEMETRY_MAX_ITEMS) {
            await log(413, `lote com ${items.length} itens`);
            return NextResponse.json({ error: `Máximo de ${TELEMETRY_MAX_ITEMS} itens por requisição. Divida em lotes.`, code: 'TOO_MANY_ITEMS' }, { status: 413 });
        }

        const result = await opts.ingest(items, auth.apiKey);
        const accepted = result.created + result.duplicates;
        const status = accepted > 0 ? 200 : 422;
        await log(status, result.errors.length ? `${result.errors.length} item(ns) recusado(s)` : undefined);
        console.log(`[Telemetria] ${opts.endpoint} key=${auth.apiKey.name} recebidos=${result.received} criados=${result.created} duplicados=${result.duplicates} erros=${result.errors.length}`);
        return NextResponse.json({
            ...result,
            errors: result.errors.slice(0, 200),
            summary: `${result.created} gravada(s), ${result.duplicates} já existia(m), ${result.errors.length} recusada(s).`,
        }, { status });
    } catch (error: unknown) {
        console.error(`[Telemetria] erro em ${opts.endpoint}:`, error);
        await log(500, error instanceof Error ? error.message : String(error));
        return NextResponse.json({ error: 'Erro interno do servidor.', code: 'INTERNAL_ERROR' }, { status: 500 });
    }
}

export function extractItems(body: unknown, key: string): unknown[] | null {
    if (!body || typeof body !== 'object') return null;
    if (Array.isArray(body)) return body;
    const list = (body as Record<string, unknown>)[key];
    if (Array.isArray(list)) return list;
    return [body];
}

function inScope(apiKey: AuthenticatedApiKey, complexId?: string | null, companyId?: string | null): boolean {
    if (apiKey.scopeComplexId && complexId !== apiKey.scopeComplexId) return false;
    if (apiKey.scopeCompanyId && companyId !== apiKey.scopeCompanyId) return false;
    return true;
}

// ── Medidores ──────────────────────────────────────────────────────────────────

interface MeterRow {
    serialNumber?: string | number;
    reading?: number | string;
    readAt?: string | number;
    alerts?: string[];
}

type MeterInfo = {
    id: string;
    register: string;
    glId: string | null;
    status: string;
    apartmentId: string;
    blockId: string | null;
    complexId: string | null;
    companyId: string | null;
};

/**
 * Encontra os medidores pelo número de série.
 * Procura primeiro no campo glId (onde já estão os números de série dos medidores
 * de telemetria, ex. 3617386427) e depois no Registro/Chassi (register).
 * Entre vários candidatos, prefere o medidor Ativo.
 */
async function findMetersBySerial(serials: string[]): Promise<Map<string, MeterInfo>> {
    const notDeleted = { OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] };
    const select = {
        id: true, register: true, glId: true, status: true,
        apartmentId: true, blockId: true, complexId: true, companyId: true,
    };

    const [byGl, byRegister] = await Promise.all([
        prisma.meter.findMany({ where: { glId: { in: serials }, ...notDeleted }, select }),
        prisma.meter.findMany({ where: { register: { in: serials }, ...notDeleted }, select }),
    ]);

    const pick = (current: MeterInfo | undefined, candidate: MeterInfo) =>
        !current || (current.status !== 'Ativo' && candidate.status === 'Ativo') ? candidate : current;

    const glMap = new Map<string, MeterInfo>();
    for (const m of byGl as MeterInfo[]) if (m.glId) glMap.set(m.glId.trim(), pick(glMap.get(m.glId.trim()), m));
    const regMap = new Map<string, MeterInfo>();
    for (const m of byRegister as MeterInfo[]) regMap.set(m.register.trim(), pick(regMap.get(m.register.trim()), m));

    const result = new Map<string, MeterInfo>();
    for (const s of serials) {
        const m = glMap.get(s) ?? regMap.get(s);
        if (m) result.set(s, m);
    }
    return result;
}

export async function ingestMeterReadings(items: MeterRow[], apiKey: AuthenticatedApiKey): Promise<IngestResult> {
    const errors: IngestError[] = [];
    const valid: Array<{ index: number; serial: string; reading: number; readAt: Date; alerts?: string[] }> = [];

    items.forEach((row, index) => {
        const serial = row?.serialNumber !== undefined && row?.serialNumber !== null ? String(row.serialNumber).trim() : '';
        const reading = toNumber(row?.reading);
        const readAt = parseDate(row?.readAt);
        if (!serial) return errors.push({ index, error: 'Campo obrigatório: serialNumber.' });
        if (reading === null) return errors.push({ index, id: serial, error: 'Campo reading ausente ou não numérico.' });
        if (!readAt) return errors.push({ index, id: serial, error: 'Campo readAt ausente, inválido ou no futuro (use ISO 8601 com fuso, ex. 2026-12-21T14:00:00-03:00).' });
        const alerts = Array.isArray(row.alerts) ? row.alerts.map(String).filter(Boolean) : undefined;
        valid.push({ index, serial, reading, readAt, alerts });
    });

    if (valid.length === 0) return { received: items.length, created: 0, duplicates: 0, errors };

    const meters = await findMetersBySerial([...new Set(valid.map(v => v.serial))]);

    const matched: Array<(typeof valid)[number] & { meter: MeterInfo }> = [];
    for (const v of valid) {
        const meter = meters.get(v.serial);
        if (!meter) { errors.push({ index: v.index, id: v.serial, error: 'Medidor não encontrado com este número de série.' }); continue; }
        if (!inScope(apiKey, meter.complexId, meter.companyId)) { errors.push({ index: v.index, id: v.serial, error: 'Medidor fora do escopo desta API Key.' }); continue; }
        matched.push({ ...v, meter });
    }

    // Duplicidade: mesmo medidor + mesma data/hora (reenvio do mesmo lote não duplica)
    let duplicates = 0;
    const toCreate: typeof matched = [];
    if (matched.length) {
        const times = matched.map(m => m.readAt.getTime());
        const existing = await prisma.reading.findMany({
            where: {
                meterId: { in: [...new Set(matched.map(m => m.meter.id))] },
                readAt: { gte: new Date(Math.min(...times)), lte: new Date(Math.max(...times)) },
                deletedAt: null,
            },
            select: { meterId: true, readAt: true },
        });
        const seen = new Set(existing.map(e => `${e.meterId}|${e.readAt.getTime()}`));
        for (const m of matched) {
            const key = `${m.meter.id}|${m.readAt.getTime()}`;
            if (seen.has(key)) { duplicates++; continue; }
            seen.add(key);
            toCreate.push(m);
        }
    }

    const data = toCreate.map(m => ({
        reading: m.reading,
        readAt: m.readAt,
        readAtDate: m.readAt.toISOString().slice(0, 10),
        monthRef: String(m.readAt.getUTCMonth() + 1).padStart(2, '0'),
        yearRef: String(m.readAt.getUTCFullYear()),
        meterId: m.meter.id,
        registerName: m.meter.register,
        remoteId: m.serial,
        alerts: m.alerts && m.alerts.length ? JSON.stringify(m.alerts) : null,
        isManualReading: false,
        isPreReading: false,
        apartmentId: m.meter.apartmentId,
        blockId: m.meter.blockId,
        complexId: m.meter.complexId,
        companyId: m.meter.companyId,
        createdByUserId: apiKey.ownerId,
        deletedAt: null,
    }));

    let created = 0;
    for (let i = 0; i < data.length; i += INSERT_BATCH_SIZE) {
        const batch = data.slice(i, i + INSERT_BATCH_SIZE);
        const r = await prisma.reading.createMany({ data: batch });
        created += r.count;
    }

    // Medidor encontrado pelo Registro e sem glId: grava o número de série no glId,
    // que é o que as telas usam para saber que o medidor tem telemetria.
    const toLink = new Map<string, string>();
    for (const m of toCreate) if (!m.meter.glId) toLink.set(m.meter.id, m.serial);
    for (const [id, serial] of toLink) {
        await prisma.meter.update({ where: { id }, data: { glId: serial } }).catch(() => { /* não bloqueia */ });
    }

    errors.sort((a, b) => a.index - b.index);
    return { received: items.length, created, duplicates, errors };
}

// ── Reservatórios ──────────────────────────────────────────────────────────────

interface ReservoirRow {
    reservoirId?: string;
    reservoirName?: string;
    level?: number | string;
    readAt?: string | number;
    rawLevel?: number | string;
    distance?: number | string;
    temperature?: number | string;
    batteryVoltage?: number | string;
    signalQuality?: number | string;
    signalStrength?: number | string;
    deviceName?: string;
}

export async function ingestReservoirReadings(items: ReservoirRow[], apiKey: AuthenticatedApiKey): Promise<IngestResult> {
    const errors: IngestError[] = [];

    const reservoirs = await prisma.reservoir.findMany({
        where: {
            OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
            ...(apiKey.scopeComplexId ? { complexId: apiKey.scopeComplexId } : {}),
            ...(apiKey.scopeCompanyId ? { companyId: apiKey.scopeCompanyId } : {}),
        },
        select: { id: true, name: true },
    });
    const byId = new Map(reservoirs.map(r => [r.id, r]));
    const byName = new Map<string, Array<{ id: string; name: string }>>();
    for (const r of reservoirs) {
        const key = r.name.trim().toLowerCase();
        byName.set(key, [...(byName.get(key) || []), r]);
    }

    const valid: Array<{ index: number; reservoirId: string; readAt: Date; row: ReservoirRow; level: number }> = [];
    items.forEach((row, index) => {
        const label = row?.reservoirId || row?.reservoirName || undefined;
        let reservoirId: string | undefined;
        if (row?.reservoirId) {
            reservoirId = byId.get(String(row.reservoirId))?.id;
        } else if (row?.reservoirName) {
            const found = byName.get(String(row.reservoirName).trim().toLowerCase()) || [];
            if (found.length > 1) return errors.push({ index, id: label, error: 'Há mais de um reservatório com este nome. Envie reservoirId.' });
            reservoirId = found[0]?.id;
        } else {
            return errors.push({ index, error: 'Informe reservoirId ou reservoirName.' });
        }
        if (!reservoirId) return errors.push({ index, id: label, error: 'Reservatório não encontrado (ou fora do escopo desta API Key).' });

        const level = toNumber(row.level);
        const readAt = parseDate(row.readAt);
        if (level === null) return errors.push({ index, id: label, error: 'Campo level ausente ou não numérico.' });
        if (!readAt) return errors.push({ index, id: label, error: 'Campo readAt ausente, inválido ou no futuro (use ISO 8601 com fuso).' });
        valid.push({ index, reservoirId, readAt, row, level });
    });

    let duplicates = 0;
    const toCreate: typeof valid = [];
    if (valid.length) {
        const times = valid.map(v => v.readAt.getTime());
        const existing = await prisma.reservoirReading.findMany({
            where: {
                reservoirId: { in: [...new Set(valid.map(v => v.reservoirId))] },
                readingDate: { gte: new Date(Math.min(...times)), lte: new Date(Math.max(...times)) },
                deletedAt: null,
            },
            select: { reservoirId: true, readingDate: true },
        });
        const seen = new Set(existing.map(e => `${e.reservoirId}|${e.readingDate.getTime()}`));
        for (const v of valid) {
            const key = `${v.reservoirId}|${v.readAt.getTime()}`;
            if (seen.has(key)) { duplicates++; continue; }
            seen.add(key);
            toCreate.push(v);
        }
    }

    const data = toCreate.map(v => ({
        reservoirId: v.reservoirId,
        level: v.level,
        rawLevel: optionalNumber(v.row.rawLevel),
        distance: optionalNumber(v.row.distance),
        temperature: optionalNumber(v.row.temperature),
        batteryVoltage: optionalNumber(v.row.batteryVoltage),
        signalQuality: optionalNumber(v.row.signalQuality),
        signalStrength: optionalNumber(v.row.signalStrength),
        telegramDeviceName: v.row.deviceName ? String(v.row.deviceName) : undefined,
        readingDate: v.readAt,
        isProcessed: true,
        createdByUserId: apiKey.ownerId,
    }));

    let created = 0;
    for (let i = 0; i < data.length; i += INSERT_BATCH_SIZE) {
        const r = await prisma.reservoirReading.createMany({ data: data.slice(i, i + INSERT_BATCH_SIZE) });
        created += r.count;
    }

    errors.sort((a, b) => a.index - b.index);
    return { received: items.length, created, duplicates, errors };
}
