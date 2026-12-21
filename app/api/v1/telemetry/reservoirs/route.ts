/**
 * POST /api/v1/telemetry/reservoirs — nível dos reservatórios / caixas d'água (SigmaPi)
 *
 * Autenticação: Bearer Token (API Key) com permissão reservoirs:create
 * Corpo: { "readings": [ { "reservoirName": "Porto Mare 1", "level": 2.35, "readAt": "2026-12-21T14:00:00-03:00" } ] }
 * Até 1000 itens. Reenvio da mesma leitura (reservatório + data/hora) é ignorado.
 */

import { NextRequest } from 'next/server';
import { handleTelemetryPost, ingestReservoirReadings } from '@/lib/services/telemetry-ingest';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: NextRequest): Promise<Response> {
    return handleTelemetryPost(req, {
        endpoint: '/api/v1/telemetry/reservoirs',
        permission: 'reservoirs:create',
        listKey: 'readings',
        ingest: ingestReservoirReadings,
    });
}
