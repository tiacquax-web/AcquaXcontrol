import { NextRequest, NextResponse } from "next/server"
import { isSessionValid } from "@/lib/users"
import prisma from "@/lib/prisma"
import { randomUUID } from "crypto"
import { createEmailJobsForDealershipReading } from "@/lib/services/filipeta-email-dispatcher"
import { scheduleEmailQueueProcessing } from '@/lib/services/email-queue-trigger'

// Condomínios grandes podem ter muitas centenas de apartamentos; a geração
// em lote (prefetch + createMany + updates paralelos) é rápida, mas damos
// uma margem generosa de tempo de execução na Vercel para o pior caso.
export const maxDuration = 120

export async function POST(req: NextRequest): Promise<Response> {
    try {
        // Validate user session
        const session = req.cookies.get('session')?.value
        const validSession = session ? await isSessionValid(session) : false
        if (!validSession) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

        const userId = validSession.userId
        const body = await req.json()
        
        const { 
            dealershipReadingId, 
            complexId, 
            monthRef, 
            yearRef, 
            calculationMethod 
        } = body

        if (!dealershipReadingId || !complexId || !monthRef || !yearRef) {
            return NextResponse.json({ 
                error: 'dealershipReadingId, complexId, monthRef e yearRef são obrigatórios' 
            }, { status: 400 })
        }

        // Get dealership reading data
        const dealershipReading = await prisma.dealershipReading.findUnique({
            where: { id: dealershipReadingId }
        })

        if (!dealershipReading) {
            return NextResponse.json({ 
                error: 'Leitura de concessionária não encontrada' 
            }, { status: 404 })
        }

        // Get all apartments in the complex.
        // PERF: usamos o campo desnormalizado `complexId` do Apartment em vez de
        // filtrar por `block: { complexId }` (relacional) — em MongoDB, um filtro
        // relacional força um $lookup + varredura; o campo escalar usa o índice
        // {complexId} diretamente. Mantemos o filtro antigo como fallback via OR
        // para apartamentos legados que não tenham o campo desnormalizado preenchido.
        const apartments = await prisma.apartment.findMany({
            where: {
                OR: [
                    { complexId: complexId },
                    { block: { complexId: complexId } }
                ]
            },
            include: {
                block: true
            }
        })

        if (apartments.length === 0) {
            return NextResponse.json({ 
                error: 'Nenhum apartamento encontrado no condomínio' 
            }, { status: 404 })
        }

        // ── PERF: pré-busca em lote dos relatórios já existentes para este mês/ano/
        // leitura, em vez de um findFirst por apartamento dentro do loop. Isso troca
        // N consultas sequenciais por 1 única consulta indexada. ──────────────────
        const apartmentIds = apartments.map(a => a.id)
        const existingReports = await prisma.apartmentConsumptionReport.findMany({
            where: {
                apartmentId: { in: apartmentIds },
                monthRef,
                yearRef,
                dealershipReadingId
            }
        })
        const existingReportByApartmentId = new Map(existingReports.map(r => [r.apartmentId, r]))

        // Calcula os valores de cada apartamento e separa em criações (em lote via
        // createMany) e atualizações (em lote, paralelizadas em chunks).
        const reportCreates: any[] = []
        const reportUpdates: { id: string; data: any }[] = []
        const createdApartmentIds: string[] = []
        const updatedApartmentIds: string[] = []

        for (const apartment of apartments) {
            let calculatedValues

            switch (calculationMethod) {
                case 'proportional':
                    calculatedValues = calculateProportionalValues(apartment, dealershipReading)
                    break
                case 'equal':
                    calculatedValues = calculateEqualValues(apartment, dealershipReading, apartments.length)
                    break
                case 'consumption':
                    calculatedValues = calculateConsumptionBasedValues(apartment, dealershipReading)
                    break
                default:
                    calculatedValues = calculateProportionalValues(apartment, dealershipReading)
            }

            const existingReport = existingReportByApartmentId.get(apartment.id)

            if (existingReport) {
                reportUpdates.push({
                    id: existingReport.id,
                    data: {
                        ...calculatedValues,
                        updatedByUserId: userId,
                        updatedAt: new Date()
                    }
                })
                updatedApartmentIds.push(apartment.id)
            } else {
                reportCreates.push({
                    id: randomUUID(),
                    ...calculatedValues,
                    apartmentId: apartment.id,
                    // Campos desnormalizados (mesmo padrão usado em combined-import)
                    blockId: apartment.blockId,
                    complexId: apartment.complexId ?? apartment.block?.complexId ?? complexId,
                    companyId: apartment.companyId ?? apartment.block?.companyId ?? null,
                    monthRef,
                    yearRef,
                    dealershipReadingId,
                    createdByUserId: userId,
                    createdAt: new Date()
                })
                createdApartmentIds.push(apartment.id)
            }
        }

        // ===== EXECUTAR ESCRITAS EM LOTE =====
        let reportsCreatedCount = 0
        if (reportCreates.length > 0) {
            const createResult = await prisma.apartmentConsumptionReport.createMany({
                data: reportCreates
            })
            reportsCreatedCount = createResult.count
        }

        // Updates não têm createMany equivalente no Prisma, então paralelizamos
        // em lotes (chunks) para não abrir centenas de conexões simultâneas.
        const UPDATE_BATCH_SIZE = 50
        let reportsUpdatedCount = 0
        for (let i = 0; i < reportUpdates.length; i += UPDATE_BATCH_SIZE) {
            const batch = reportUpdates.slice(i, i + UPDATE_BATCH_SIZE)
            const results = await Promise.allSettled(
                batch.map(upd => prisma.apartmentConsumptionReport.update({
                    where: { id: upd.id },
                    data: upd.data
                }))
            )
            reportsUpdatedCount += results.filter(r => r.status === 'fulfilled').length
        }

        // Para manter o retorno compatível (lista de relatórios gerados/atualizados),
        // buscamos os registros finais em uma única query em lote.
        const allTouchedIds = [...createdApartmentIds, ...updatedApartmentIds]
        const reports = allTouchedIds.length > 0
            ? await prisma.apartmentConsumptionReport.findMany({
                where: {
                    apartmentId: { in: allTouchedIds },
                    monthRef,
                    yearRef,
                    dealershipReadingId
                }
            })
            : []

        // ── Trigger: criar EmailJobs para envio automático de filipetas ────────────
        if (dealershipReadingId) {
            try {
                await createEmailJobsForDealershipReading(dealershipReadingId, userId);
                console.log(`[Generate Reports] EmailJobs criados para dealershipReading: ${dealershipReadingId}`);
            } catch (emailErr: any) {
                console.error('[Generate Reports] Erro ao criar EmailJobs:', emailErr?.message);
            }
        }

        scheduleEmailQueueProcessing(req, `generate:${dealershipReadingId}`, [dealershipReadingId])

        return NextResponse.json({ 
            success: true, 
            message: `${reportsCreatedCount + reportsUpdatedCount} relatórios gerados com sucesso`,
            reports 
        })

    } catch (error) {
        console.error('Error generating apartment reports:', error)
        return NextResponse.json({ 
            error: 'Erro interno do servidor' 
        }, { status: 500 })
    }
}

// Helper functions for different calculation methods
function calculateProportionalValues(apartment: any, dealershipReading: any) {
    // Basic proportional calculation
    // This is a simplified version - you should implement your business logic here
    const baseConsumption = dealershipReading.monthlyConsumption || 0
    const baseCost = dealershipReading.consumptionValue || 0
    const sewageCost = dealershipReading.sewageValue || 0
    
    // For this example, we'll divide equally, but you should implement proper proportional logic
    return {
        consumption: baseConsumption * 0.1, // 10% as example
        totalConsumption: baseConsumption * 0.1,
        consumptionCost: baseCost * 0.1,
        sewageCost: sewageCost * 0.1,
        partial: baseCost * 0.05, // 5% as proportional share
        totalUnit: (baseCost + sewageCost) * 0.1,
        kiteCarConsumption: dealershipReading.kiteCarConsumption ? (dealershipReading.kiteCarConsumption * 0.1) : 0,
        kiteCarCost: dealershipReading.kiteCarTotal ? (dealershipReading.kiteCarTotal * 0.1) : 0,
        consumptionGasValue: 0, // Set gas values if applicable
        totalGasValue: 0
    }
}

function calculateEqualValues(apartment: any, dealershipReading: any, totalApartments: number) {
    const baseConsumption = dealershipReading.monthlyConsumption || 0
    const baseCost = dealershipReading.consumptionValue || 0
    const sewageCost = dealershipReading.sewageValue || 0
    
    return {
        consumption: baseConsumption / totalApartments,
        totalConsumption: baseConsumption / totalApartments,
        consumptionCost: baseCost / totalApartments,
        sewageCost: sewageCost / totalApartments,
        partial: baseCost / totalApartments,
        totalUnit: (baseCost + sewageCost) / totalApartments,
        kiteCarConsumption: dealershipReading.kiteCarConsumption ? (dealershipReading.kiteCarConsumption / totalApartments) : 0,
        kiteCarCost: dealershipReading.kiteCarTotal ? (dealershipReading.kiteCarTotal / totalApartments) : 0,
        consumptionGasValue: 0,
        totalGasValue: 0
    }
}

function calculateConsumptionBasedValues(apartment: any, dealershipReading: any) {
    // This would typically use individual meter readings
    // For now, we'll use a simplified version
    return calculateProportionalValues(apartment, dealershipReading)
}
