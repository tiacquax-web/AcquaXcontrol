/**
 * POST /api/v1/telemetry/meters — leituras de telemetria dos medidores (SigmaPi)
 *
 * Autenticação: Bearer Token (API Key) com permissão readings:create
 * Corpo: { "readings": [ { "serialNumber": "3617387165", "reading": 1234.567, "readAt": "2026-12-21T14:00:00-03:00" } ] }
 * Até 1000 itens. Aceita várias leituras por dia; reenvio da mesma leitura (medidor + data/hora) é ignorado.
 */

import { NextRequest } from 'next/server';
import { handleTelemetryPost, ingestMeterReadings } from '@/lib/services/telemetry-ingest';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: NextRequest): Promise<Response> {
    return handleTelemetryPost(req, {
        endpoint: '/api/v1/telemetry/meters',
        permission: 'readings:create',
        listKey: 'readings',
        ingest: ingestMeterReadings,
    });
}
