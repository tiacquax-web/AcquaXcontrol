import { utilityFromText, UTILITY_LABELS } from '@/lib/utility-types';
import { normalizeChassi, findSimilarChassi } from '@/lib/chassi';
import { NextRequest, NextResponse, after } from "next/server";
import prisma from "@/lib/prisma";
import { validateUserSession } from "@/lib/users";
import { CombinedImportService } from "@/lib/services/combined-import-service";
import {
  CombinedReadingAndReportImport,
  CombinedImportResult,
  ProcessedReading,
  ApartmentConsumptionReport,
  MONTH_NAMES_MAP
} from "@/types/combined-import";
import { randomUUID } from 'crypto';
import { withWriteConflictRetry, chunkArray } from "@/lib/prisma-retry";
import { createEmailJobsForDealershipReading } from "@/lib/services/filipeta-email-dispatcher";

// Importação de 288+ linhas pode levar mais de 60s (default Vercel) devido às
// múltiplas operações de banco (leituras + relatórios + email jobs)
export const runtime = 'nodejs';
export const maxDuration = 300;

// Otimização (Alta prioridade implementada):
// 1. Prefetch de leituras e relatórios existentes.
// 2. Acúmulo de documentos para criação em lote (createMany) ao invés de criar um a um.
// 3. Remoção de logs síncronos dentro do loop principal.
// 4. Mantida a lógica original de warnings / errors por linha.
// 5. NÃO implementado chunking / processamento em lotes concorrentes (pedido do usuário).

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    // Verificar autenticação
    const { userId, error: sessionError, status: sessionStatus } = await validateUserSession(req);
    if (sessionError) {
      return NextResponse.json({ message: sessionError }, { status: sessionStatus });
    }
    if (!userId) {
      return NextResponse.json({ message: "Não autorizado" }, { status: 401 });
    }

    // MongoDB-safe "not deleted" filter
    const notDeleted = {
      OR: [
        { deletedAt: null },
        { deletedAt: { isSet: false } },
      ],
    };

    const body = await req.json();
    const { 
      rows, 
      dealershipReadingId, 
      monthRef, 
      yearRef,
      conflictPolicy
    }: {
      rows: CombinedReadingAndReportImport[];
      dealershipReadingId: string;
      monthRef: string;
      yearRef: string;
      conflictPolicy?: 'skip' | 'link' | 'replace';
    } = body;

    if (!rows || !Array.isArray(rows) || rows.length === 0) {
      return NextResponse.json(
        { message: "Dados de importação inválidos" },
        { status: 400 }
      );
    }

    if (!dealershipReadingId) {
      return NextResponse.json(
        { message: "ID da leitura da concessionária é obrigatório" },
        { status: 400 }
      );
    }

    try {
      assertValidMonthYearOrThrow(monthRef, yearRef, 'payload');
    } catch (error) {
      return NextResponse.json(
        { message: error instanceof Error ? error.message : "Mês/ano de referência inválidos" },
        { status: 400 }
      );
    }

    // Verificar se a leitura da concessionária existe
    console.time("⏱️ Fetch dealership reading");
    const dealershipReading = await prisma.dealershipReading.findFirst({
      where: {
        id: dealershipReadingId,
        ...notDeleted
      },
      include: {
        complex: true
      }
    });
    console.timeEnd("⏱️ Fetch dealership reading");

    if (!dealershipReading) {
      return NextResponse.json(
        { message: "Leitura da concessionária não encontrada" },
        { status: 404 }
      );
    }

    // Buscar apartamentos + meters do complexo (já era feito – mantém include para evitar nova query por meter)
    console.time("⏱️ Fetch apartments and meters");
    const apartments = await prisma.apartment.findMany({
      where: { complexId: dealershipReading.complexId, ...notDeleted },
      include: {
        block: { include: { complex: true } },
        meters: { where: { ...notDeleted }, include: { typeMeter: true } as any }
      }
    });
    console.timeEnd("⏱️ Fetch apartments and meters");

    const apartmentById = new Map(apartments.map(apt => [apt.id, apt]));

    // Map para lookup mais rápido de apartamento (bloco+apartamento) evitando busca linear O(n) * linhas
    const apartmentLookup = new Map<string, typeof apartments[number]>();
    for (const apt of apartments) {
      const key = `${apt.block?.name?.toString() || ''}::${apt.name?.toString()}`.toLowerCase();
      apartmentLookup.set(key, apt);
    }

    // Índice do condomínio por chassi normalizado, para explicar ao operador por que
    // um chassi não casou (está em outro apartamento? é de outro tipo de medidor?).
    const metersByChassi = new Map<string, { apt: typeof apartments[number]; meter: any }[]>();
    for (const apt of apartments) {
      for (const m of apt.meters as any[]) {
        const k = normalizeChassi(m.register);
        if (!k) continue;
        const list = metersByChassi.get(k) ?? [];
        list.push({ apt, meter: m });
        metersByChassi.set(k, list);
      }
    }
    const meterUtilityLabel = (m: any) => {
      const tm = m?.typeMeter;
      const u = tm ? (utilityFromText(tm.name) ?? utilityFromText(tm.acronym)) : null;
      return u ? UTILITY_LABELS[u] : (tm?.name || 'sem tipo');
    };

    const result: CombinedImportResult = {
      success: false,
      readingsCreated: 0,
      reportsCreated: 0,
      reportsUpdated: 0,
      linkedReports: 0,
      errors: [],
      warnings: []
    };

    function sanitizeUpdateData(data: Record<string, any>) {
      const sanitized: Record<string, any> = {};
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) {
          sanitized[key] = value;
        }
      }
      return sanitized;
    };

    function normalizeMonthRefValue(value: string | number | null | undefined) {
      const raw = (value ?? '').toString().trim();
      if (!raw) return '';
      const lower = raw.toLowerCase();
      const mapped = MONTH_NAMES_MAP[lower];
      if (mapped) return mapped;
      if (/^\d{1,2}$/.test(raw)) return raw.padStart(2, '0');
      return '';
    };

    function normalizeYearRefValue(value: string | number | null | undefined) {
      const raw = (value ?? '').toString().trim();
      if (!raw) return '';
      return /^\d{4}$/.test(raw) ? raw : '';
    };

    function assertValidMonthYearOrThrow(month: string | number | null | undefined, year: string | number | null | undefined, contextLabel: string) {
      const normalizedMonth = normalizeMonthRefValue(month);
      const normalizedYear = normalizeYearRefValue(year);
      if (!normalizedMonth) {
        throw new Error(`Mês de referência inválido (${contextLabel}). Use 1-12 ou o nome do mês em português.`);
      }
      if (!normalizedYear) {
        throw new Error(`Ano de referência inválido (${contextLabel}). Use ano com 4 dígitos (ex: 2025).`);
      }
      return { normalizedMonth, normalizedYear };
    };

    // ===== NOVA ABORDAGEM: PRIMEIRO PASSO – COLETAR E NORMALIZAR =====
    interface RowContext {
      lineNumber: number;
      apartmentId: string;
      hasReportData: boolean;
      reportBase?: Partial<ApartmentConsumptionReport>;
      lastReadingKey?: string; // chave da leitura "final" da linha (para eventual link)
    }

    const rowContexts: RowContext[] = [];

    type ReadingCandidate = {
      id: string;
      key: string; // meterId::readAtDate
      meterId: string;
      readAtDate: string;
      data: any; // objeto final para createMany
      lineNumber: number;
    };
    const readingCandidates: ReadingCandidate[] = [];
    const readingKeySetInFile = new Set<string>(); // detectar duplicadas dentro do próprio arquivo

    // Helper para checar se o medidor é do mesmo utilitário
    // Tipos de utilitário suportados na importação: água fria (water), água quente (hot_water), gás (gas) e energia (energy).
    // OBS: a versão anterior só tratava water/gas — com uma leitura de concessionária do tipo
    // 'energy' qualquer medidor caía no ramo de água e nunca era encontrado ("chassi não encontrado").
    const isMeterOfUtility = (meter: any, util: string) => {
      const tm = meter?.typeMeter;
      if (!tm) return true; // fallback: se não tiver typemeter, não bloquear
      // Água fria e água quente são separadas: um medidor "Água Quente"/AQ só
      // casa com leitura de concessionária hot_water, e "Água"/"Água Fria"/AG/AF
      // só com water (água fria).
      const meterUtility = utilityFromText(tm.name) ?? utilityFromText(tm.acronym);
      const utility = utilityFromText(util) ?? 'water';
      if (meterUtility === utility) return true;
      // Compatibilidade com o comportamento anterior ao Água Quente: enquanto os
      // tipos de medidor não forem migrados, qualquer hidrômetro (água fria ou
      // quente, ou tipo não reconhecido) casa com leitura de água. O chassi já
      // identifica o medidor; o tipo é só uma proteção contra gás/energia.
      const isWater = (u: string | null) => u === 'water' || u === 'hot_water';
      return isWater(utility) && (isWater(meterUtility) || meterUtility === null);
    };

    // Percorrer linhas apenas para montar estruturas em memória
    console.log(`[IMPORT] Step 3: Processing ${rows.length} rows...`);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const lineNumber = i + 2; // Excel line number
      try {
        const normalizedRowMonth = normalizeMonthRefValue(row.mes_ref as any);
        if (!normalizedRowMonth) {
          result.errors.push({
            row: lineNumber,
            type: 'validation',
            message: `Linha ${lineNumber}: mes_ref inválido. Use 1-12 ou o nome do mês em português.`
          });
          continue;
        }
        const normalizedRowYear = normalizeYearRefValue(row.ano_ref as any);
        if (!normalizedRowYear) {
          result.errors.push({
            row: lineNumber,
            type: 'validation',
            message: `Linha ${lineNumber}: ano_ref inválido. Use ano com 4 dígitos (ex: 2025).`
          });
          continue;
        }

        // Lookup rápido de apartamento
        const aptKey = `${row.bloco?.toString() || ''}::${row.apartamento?.toString()}`.toLowerCase();
        const apartment = apartmentLookup.get(aptKey);
        if (!apartment) {
          result.errors.push({
            row: lineNumber,
            type: 'validation',
            message: `Apartamento ${row.bloco}/${row.apartamento} não encontrado`
          });
          continue;
        }

        const processed = CombinedImportService.processImportRow(
          row,
          apartment.id,
             dealershipReadingId
        );

        // Resolver readings (se houver)
        let lastReadingKey: string | undefined;
        if (processed.hasReadingData && processed.readings.length > 0) {
          for (const r of processed.readings) {
            // Encontrar meter (chassi/register)
            // Compara o chassi ignorando maiúsculas, espaços, pontuação e zeros à esquerda
            // (o Excel costuma perder o zero inicial ou trazer o número como 12345.0).
            const wantedChassi = normalizeChassi(r.registerName);
            const sameRegister = apartment.meters.filter(m => wantedChassi && normalizeChassi(m.register) === wantedChassi);
            const wantedUtility = utilityFromText(dealershipReading.type) ?? 'water';
            let registerName = r.registerName;
            let meter =
              sameRegister.find(m => {
                const tm = (m as any).typeMeter;
                return tm && (utilityFromText(tm.name) ?? utilityFromText(tm.acronym)) === wantedUtility;
              }) ??
              sameRegister.find(m => isMeterOfUtility(m, dealershipReading.type as any));
            // Chassi digitado com erro (ex.: "JDE201" para "JADE201"): se o chassi não existe
            // em nenhum lugar do condomínio e só UM medidor desse tipo no apartamento tem
            // chassi quase igual (1 caractere de diferença), associa a ele e avisa.
            if (!meter && sameRegister.length === 0 && wantedChassi && !metersByChassi.has(wantedChassi)) {
              const ofType = (apartment.meters as any[]).filter(m => isMeterOfUtility(m, dealershipReading.type as any) && m.register);
              const similar = findSimilarChassi(r.registerName, ofType);
              if (similar) {
                meter = similar;
                registerName = similar.register;
                result.warnings.push({
                  row: lineNumber,
                  type: 'reading',
                  message: `Chassi "${r.registerName}" não existe no cadastro; leitura associada ao medidor "${similar.register}" do apartamento ${row.bloco}/${row.apartamento} (chassi quase igual). Confira e corrija a planilha.`
                });
              }
            }
            if (!meter) {
              result.warnings.push({
                row: lineNumber,
                type: 'reading',
                message: (() => {
                  const base = `Medidor com chassi "${r.registerName}" não encontrado para apartamento ${row.bloco}/${row.apartamento}`;
                  const contaLabel = UTILITY_LABELS[utilityFromText(dealershipReading.type) ?? 'water'];
                  if (sameRegister.length > 0) {
                    return `${base}: esse chassi está cadastrado nesse apartamento como medidor de ${meterUtilityLabel(sameRegister[0])}, mas a conta é de ${contaLabel}. Ajuste o tipo do medidor ou importe na conta certa.`;
                  }
                  const elsewhere = (metersByChassi.get(wantedChassi) ?? []).filter(x => x.apt.id !== apartment.id);
                  if (elsewhere.length > 0) {
                    const where = elsewhere.slice(0, 3).map(x => `${x.apt.block?.name ?? ''}/${x.apt.name} (${meterUtilityLabel(x.meter)})`).join(', ');
                    return `${base}: esse chassi está cadastrado em outro apartamento: ${where}.`;
                  }
                  const ofType = (apartment.meters as any[]).filter(m => isMeterOfUtility(m, dealershipReading.type as any) && m.register);
                  const known = ofType.length > 0
                    ? `Medidores de ${contaLabel} cadastrados nesse apartamento: ${ofType.slice(0, 3).map(m => m.register).join(', ')}.`
                    : `Esse apartamento não tem medidor de ${contaLabel} cadastrado.`;
                  return `${base}: esse chassi não está cadastrado no condomínio. ${known}`;
                })()
              });
              continue;
            }
            const key = `${meter.id}::${r.readAtDate}`;
            if (readingKeySetInFile.has(key)) {
              result.warnings.push({
                row: lineNumber,
                type: 'reading',
                message: `Leitura duplicada no arquivo para medidor ${r.registerName} na data ${r.readAtDate}`
              });
              continue;
            }
            readingKeySetInFile.add(key);
            const id = randomUUID();
            const data = {
              id,
              reading: r.reading,
              readAt: r.readAt,
              readAtDate: r.readAtDate,
              monthRef: r.monthRef,
              yearRef: r.yearRef,
              meterId: meter.id,
              apartmentId: apartment.id,
              blockId: apartment.blockId,
              complexId: apartment.block?.complexId ?? apartment.complexId ?? null,
              companyId: apartment.block?.complex?.companyId ?? apartment.companyId ?? null,
              isManualReading: r.isManualReading,
              isPreReading: r.isPreReading,
              registerName,
              nextReadingDate: r.nextReadingDate,
              urlCover: r.urlCover,
              createdByUserId: userId,
              deletedAt: null
            };
            readingCandidates.push({ id, key, meterId: meter.id, readAtDate: r.readAtDate, data, lineNumber });
            // Segue a semântica anterior: última leitura criada no loop vira lastReadingId – aqui será a última válida
            lastReadingKey = key;
          }
        }

        // Guardar contexto de relatório (será resolvido depois de saber quais leituras REALMENTE serão inseridas)
        let reportBase: Partial<ApartmentConsumptionReport> | undefined;
        if (processed.hasReportData && processed.apartmentReport) {
          reportBase = { ...processed.apartmentReport };
        }
        rowContexts.push({
          lineNumber,
            apartmentId: apartment.id,
          hasReportData: !!reportBase,
          reportBase,
          lastReadingKey
        });
      } catch (error) {
        result.errors.push({
          row: lineNumber,
          type: 'validation',
          message: `Erro ao processar linha: ${error instanceof Error ? error.message : 'Erro desconhecido'}`
        });
      }
    }

    const hasInvalidDateRefs = result.errors.some(err => err.type === 'validation' && (err.message.includes('mes_ref') || err.message.includes('ano_ref')));
    if (hasInvalidDateRefs) {
      return NextResponse.json(
        { message: "Planilha contém mes_ref/ano_ref inválidos. Corrija e tente novamente.", errors: result.errors },
        { status: 400 }
      );
    }

    const reportYearSet = new Set<string>();
    const reportMonthVariantSet = new Set<string>();
    for (const ctx of rowContexts) {
      if (!ctx.hasReportData || !ctx.reportBase) continue;
      const rawMonthCandidate = ctx.reportBase.monthRef ?? monthRef ?? '';
      const normalized = normalizeMonthRefValue(rawMonthCandidate);
      if (normalized) reportMonthVariantSet.add(normalized);

      const yearCandidate = ctx.reportBase.yearRef ?? yearRef;
      const normalizedYear = normalizeYearRefValue(yearCandidate);
      if (normalizedYear) reportYearSet.add(normalizedYear);
    }
    if (monthRef) {
      const normalized = normalizeMonthRefValue(monthRef);
      if (normalized) reportMonthVariantSet.add(normalized);
    }
    if (yearRef) {
      const normalizedYear = normalizeYearRefValue(yearRef);
      if (normalizedYear) reportYearSet.add(normalizedYear);
    }

    // ===== PREFETCH EXISTENTES NO BANCO =====
    console.log(`[IMPORT] Step 4: ${readingCandidates.length} reading candidates, ${rowContexts.length} row contexts`);
    // Leituras existentes (meterId + readAtDate)
    const meterToDates = new Map<string, Set<string>>();
    for (const candidate of readingCandidates) {
      if (!meterToDates.has(candidate.meterId)) {
        meterToDates.set(candidate.meterId, new Set());
      }
      meterToDates.get(candidate.meterId)!.add(candidate.readAtDate);
    }

    let existingReadingsKeySet = new Set<string>();
    const existingReadingsIdMap = new Map<string, string>(); // key -> existing reading id
    if (meterToDates.size > 0) {
      // SIMPLIFIED: Instead of N OR conditions (one per meter+date), use a single
      // meterId: { in: [...] } query and filter by date in memory. The old OR approach
      // with 288+ conditions was causing MongoDB to hang for 300+ seconds.
      const allMeterIds = Array.from(meterToDates.keys());
      const allDates = new Set<string>();
      for (const dateSet of meterToDates.values()) {
        for (const d of dateSet) allDates.add(d);
      }

      console.log(`[IMPORT] Step 5: Fetching existing readings for ${allMeterIds.length} meters, dates: ${Array.from(allDates).join(', ')}`);
      console.time("⏱️ Fetch existing readings");
      const existingReadings = await prisma.reading.findMany({
        where: {
          meterId: { in: allMeterIds },
          readAtDate: { in: Array.from(allDates) }
        },
        select: { id: true, meterId: true, readAtDate: true }
      });
      console.timeEnd("⏱️ Fetch existing readings");
      console.log(`[IMPORT] Step 5a: Found ${existingReadings.length} existing readings`);
      existingReadingsKeySet = new Set(existingReadings.map(er => `${er.meterId}::${er.readAtDate}`));
      existingReadings.forEach(er => existingReadingsIdMap.set(`${er.meterId}::${er.readAtDate}`, er.id));
    }

    const policy: 'skip' | 'link' | 'replace' = (conflictPolicy === 'skip' || conflictPolicy === 'link') ? conflictPolicy : 'replace';
    const toSoftDeleteReadingIds: string[] = [];
    const replacedReadingIdByKey = new Map<string, string>(); // key -> leitura antiga que será substituída
    const readingKeyToId = new Map<string, string>();

    // Filtrar apenas leituras que não existem ainda, respeitando a política de conflito
    const newReadingCandidates = readingCandidates.filter(rc => {
      const exists = existingReadingsKeySet.has(rc.key);
      if (!exists) return true;
      // exists == true
      if (policy === 'link') {
        const exId = existingReadingsIdMap.get(rc.key);
        if (exId) {
          // Mapear para poder vincular no relatório mesmo sem criar nova leitura
          readingKeyToId.set(rc.key, exId);
        }
        result.warnings.push({ row: rc.lineNumber, type: 'reading', message: `Leitura existente será vinculada (${rc.readAtDate}).` });
        return false; // não criar nova
      }
      if (policy === 'replace') {
        const exId = existingReadingsIdMap.get(rc.key);
        if (exId) {
          toSoftDeleteReadingIds.push(exId);
          replacedReadingIdByKey.set(rc.key, exId);
        }
        result.warnings.push({ row: rc.lineNumber, type: 'reading', message: `Leitura existente será substituída (${rc.readAtDate}).` });
        return true; // cria nova após soft-delete
      }
      // skip (padrão) — leitura não é recriada, mas mapeamos o id existente
      // para que o lastReadingId do relatório seja vinculado corretamente.
      const exId = existingReadingsIdMap.get(rc.key);
      if (exId) {
        readingKeyToId.set(rc.key, exId);
      }
      result.warnings.push({
        row: rc.lineNumber,
        type: 'reading',
        message: `Leitura já existe para medidor na data ${rc.readAtDate}`
      });
      return false;
    });

  const utilityType = dealershipReading.type;

    // Relatórios existentes (apenas para apartamentos tocados)
    const apartmentsTouched = Array.from(new Set(rowContexts.map(rc => rc.apartmentId)));
    const monthFilters = Array.from(reportMonthVariantSet).filter(Boolean);
    const yearFilters = Array.from(reportYearSet).filter(Boolean);
    const hasAnyReportData = rowContexts.some(rc => rc.hasReportData);
    if (hasAnyReportData && (monthFilters.length === 0 || yearFilters.length === 0)) {
      return NextResponse.json(
        { message: "Mês/ano de referência inválidos. Verifique os campos mes_ref e ano_ref na planilha." },
        { status: 400 }
      );
    }
    if (apartmentsTouched.length > 0 && monthFilters.length > 0 && yearFilters.length > 0) {
      console.log(`[IMPORT] Step 6: Fetching existing reports for ${apartmentsTouched.length} apartments`);
      console.time("⏱️ Fetch existing reports");
    }
    const existingReports = (apartmentsTouched.length > 0 && monthFilters.length > 0 && yearFilters.length > 0)
      ? await prisma.apartmentConsumptionReport.findMany({
          where: ({
            apartmentId: { in: apartmentsTouched },
            monthRef: { in: monthFilters },
            yearRef: { in: yearFilters },
            ...notDeleted
          } as any),
          select: { id: true, apartmentId: true, monthRef: true, yearRef: true, utilityType: true }
        })
      : [];
    if (apartmentsTouched.length > 0 && monthFilters.length > 0 && yearFilters.length > 0) {
      console.timeEnd("⏱️ Fetch existing reports");
      console.log(`[IMPORT] Step 6a: Found ${existingReports.length} existing reports`);
    }

    const makeReportBaseKey = (apartmentId: string, monthValue: string, yearValue: string) =>
      `${apartmentId}::${normalizeMonthRefValue(monthValue)}::${yearValue}`;

    const existingReportIndex = new Map<string, Map<string | null, string>>();
    for (const report of existingReports) {
      const baseKey = makeReportBaseKey(report.apartmentId, report.monthRef, report.yearRef);
      if (!existingReportIndex.has(baseKey)) {
        existingReportIndex.set(baseKey, new Map());
      }
      existingReportIndex.get(baseKey)!.set(report.utilityType ?? null, report.id);
    }

    // Map para pegar id de leitura futura pela key (inclui vinculadas existentes também)
    newReadingCandidates.forEach(rc => readingKeyToId.set(rc.key, rc.id));

    // Preparar arrays para criação/atualização de relatórios
    const reportCreates: any[] = [];
    const reportUpdates: { id: string; data: any; lineNumber: number }[] = [];

    for (const ctx of rowContexts) {
      if (!ctx.hasReportData || !ctx.reportBase) continue;
      const reportData = { ...ctx.reportBase } as Partial<ApartmentConsumptionReport> & { lastReadingId?: string };
      // Link somente se a key da última leitura desta linha está entre as novas leituras a serem criadas
      if (ctx.lastReadingKey && readingKeyToId.has(ctx.lastReadingKey)) {
        reportData.lastReadingId = readingKeyToId.get(ctx.lastReadingKey);
      }
      // Normalização: para REPORTS usar sempre mês numérico (01..12); leituras permanecem com mês por extenso
      const rawMonthValue = reportData.monthRef ?? monthRef ?? '';
      const rawYearValue = reportData.yearRef ?? yearRef ?? '';
      let monthForStorage = '';
      let yearForStorage = '';
      try {
        const normalized = assertValidMonthYearOrThrow(rawMonthValue, rawYearValue, `linha ${ctx.lineNumber}`);
        monthForStorage = normalized.normalizedMonth;
        yearForStorage = normalized.normalizedYear;
      } catch (error) {
        result.errors.push({
          row: ctx.lineNumber,
          type: 'report',
          message: error instanceof Error ? error.message : 'Mês/ano de referência inválidos'
        });
        continue;
      }
      const baseKey = makeReportBaseKey(ctx.apartmentId, monthForStorage, yearForStorage);
      const utilitySpecificKey = utilityType ?? null;
      const perUtilityMap = existingReportIndex.get(baseKey);
      let existingId = perUtilityMap?.get(utilitySpecificKey ?? null);
      if (!existingId && perUtilityMap?.has(null)) {
        existingId = perUtilityMap.get(null) ?? undefined;
        if (existingId) {
          perUtilityMap.set(utilitySpecificKey ?? null, existingId);
        }
      }
      reportData.apartmentId = ctx.apartmentId;
      if (existingId) {
        reportUpdates.push({
          id: existingId,
          lineNumber: ctx.lineNumber,
          data: {
            monthRef: monthForStorage,
            yearRef: yearForStorage,
            consumption: reportData.consumption!,
            totalConsumption: reportData.totalConsumption,
            consumptionCost: reportData.consumptionCost!,
            sewageCost: reportData.sewageCost!,
            partial: reportData.partial!,
            totalUnit: reportData.totalUnit!,
            kiteCarConsumption: reportData.kiteCarConsumption,
            kiteCarCost: reportData.kiteCarCost,
            consumptionGasValue: reportData.consumptionGasValue,
            totalGasValue: reportData.totalGasValue,
            consumptionEnergyValue: reportData.consumptionEnergyValue,
            totalEnergyValue: reportData.totalEnergyValue,
            dealershipReadingId: reportData.dealershipReadingId!,
            lastReadingId: reportData.lastReadingId,
            utilityType: utilityType,
            updatedByUserId: userId,
            updatedAt: new Date()
          }
        });
      } else {
        const apartmentMeta = apartmentById.get(reportData.apartmentId!);
        if (!apartmentMeta) {
          result.errors.push({
            row: ctx.lineNumber,
            type: 'report',
            message: `Apartamento ${ctx.apartmentId} não encontrado para preencher relatório`
          });
          continue;
        }
        const newId = randomUUID();
        reportCreates.push({
          id: newId, // opcional, mas garante consistência se necessário em futuro link
          monthRef: monthForStorage,
          yearRef: yearForStorage,
          consumption: reportData.consumption!,
          totalConsumption: reportData.totalConsumption,
          consumptionCost: reportData.consumptionCost!,
          sewageCost: reportData.sewageCost!,
          partial: reportData.partial!,
          totalUnit: reportData.totalUnit!,
          kiteCarConsumption: reportData.kiteCarConsumption,
          kiteCarCost: reportData.kiteCarCost,
          consumptionGasValue: reportData.consumptionGasValue,
          totalGasValue: reportData.totalGasValue,
          consumptionEnergyValue: reportData.consumptionEnergyValue,
          totalEnergyValue: reportData.totalEnergyValue,
          dealershipReadingId: reportData.dealershipReadingId!,
          apartmentId: reportData.apartmentId!,
          lastReadingId: reportData.lastReadingId,
          utilityType: utilityType,
          // desnormalizados (coletar do apartamento):
          blockId: apartmentMeta.blockId,
          complexId: apartmentMeta.block?.complexId,
          companyId: apartmentMeta.block?.complex?.companyId,
          createdByUserId: userId,
          deletedAt: null
        });
        if (!existingReportIndex.has(baseKey)) {
          existingReportIndex.set(baseKey, new Map());
        }
        existingReportIndex.get(baseKey)!.set(utilitySpecificKey ?? null, newId);
      }
    }

    // ===== EXECUTAR ESCRITAS =====
    console.log(`[IMPORT] Step 7: Writes — ${newReadingCandidates.length} new readings, ${reportCreates.length} report creates, ${reportUpdates.length} report updates, ${toSoftDeleteReadingIds.length} soft-deletes`);
    // Leituras novas primeiro, em lotes pequenos e com retry em write conflict.
    // No MongoDB cada createMany roda numa transação; um lote único e grande
    // colidia com outras escritas simultâneas ("write conflict") e a importação
    // inteira das leituras falhava. Lotes menores + retry resolvem; se um lote
    // ainda assim falhar, só aquelas linhas ficam de fora.
    const READING_BATCH_SIZE = 100;
    const failedReadingIds = new Set<string>();
    if (newReadingCandidates.length > 0) {
      console.time("⏱️ Create new readings");
      for (const batch of chunkArray(newReadingCandidates, READING_BATCH_SIZE)) {
        try {
          await withWriteConflictRetry(
            () => prisma.reading.createMany({ data: batch.map(rc => rc.data) }),
            'combined-import createMany readings'
          );
          result.readingsCreated += batch.length;
        } catch (error) {
          batch.forEach(rc => failedReadingIds.add(rc.id));
          const firstLine = Math.min(...batch.map(rc => rc.lineNumber));
          const lastLine = Math.max(...batch.map(rc => rc.lineNumber));
          result.errors.push({
            row: firstLine,
            type: 'reading',
            message: `Não foi possível gravar as leituras das linhas ${firstLine} a ${lastLine} (${batch.length} leituras). Importe a planilha novamente. Detalhe: ${error instanceof Error ? error.message : 'Erro desconhecido'}`
          });
        }
      }
      console.timeEnd("⏱️ Create new readings");
    }

    // Soft-delete das leituras antigas (policy = replace) somente quando a nova
    // leitura correspondente foi gravada — assim uma falha não apaga a antiga.
    const softDeleteIds = failedReadingIds.size === 0
      ? toSoftDeleteReadingIds
      : newReadingCandidates
          .filter(rc => !failedReadingIds.has(rc.id) && replacedReadingIdByKey.has(rc.key))
          .map(rc => replacedReadingIdByKey.get(rc.key)!);
    if (softDeleteIds.length > 0) {
      console.time("⏱️ Soft delete existing readings");
      for (const ids of chunkArray(softDeleteIds, 200)) {
        try {
          await withWriteConflictRetry(
            () => prisma.reading.updateMany({
              where: { id: { in: ids } },
              data: { deletedAt: new Date(), updatedByUserId: userId, updatedAt: new Date() }
            }),
            'combined-import soft-delete readings'
          );
        } catch (error) {
          result.errors.push({ row: 0, type: 'reading', message: `Falha ao substituir leituras existentes: ${error instanceof Error ? error.message : 'Erro desconhecido'}` });
        }
      }
      console.timeEnd("⏱️ Soft delete existing readings");
    }

    // Não vincular relatórios a leituras que não chegaram a ser gravadas.
    if (failedReadingIds.size > 0) {
      for (const rc of reportCreates) {
        if (rc.lastReadingId && failedReadingIds.has(rc.lastReadingId)) rc.lastReadingId = null;
      }
      for (const upd of reportUpdates) {
        if (upd.data?.lastReadingId && failedReadingIds.has(upd.data.lastReadingId)) delete upd.data.lastReadingId;
      }
    }

    // Relatórios - creates
    if (reportCreates.length > 0) {
      try {
        console.time("⏱️ Create new reports");
        await withWriteConflictRetry(
          () => prisma.apartmentConsumptionReport.createMany({ data: reportCreates }),
          'combined-import createMany reports'
        );
        result.reportsCreated = reportCreates.length;
        console.timeEnd("⏱️ Create new reports");
      } catch (error) {
        result.errors.push({
          row: 0,
          type: 'report',
          message: `Falha em createMany de relatórios: ${error instanceof Error ? error.message : 'Erro desconhecido'}`
        });
      }
    }

    if (reportUpdates.length > 0) {
      console.time("⏱️ Update reports (batched)");
      const BATCH_SIZE = 50;
      let updatesOk = 0;
      for (let i = 0; i < reportUpdates.length; i += BATCH_SIZE) {
        const batch = reportUpdates.slice(i, i + BATCH_SIZE);
        const batchPromises = batch.map(async (upd) => {
          try {
            const sanitized = sanitizeUpdateData(upd.data);
            await withWriteConflictRetry(
              () => prisma.apartmentConsumptionReport.update({ where: { id: upd.id }, data: sanitized }),
              'combined-import update report'
            );
            return true;
          } catch (err: any) {
            result.errors.push({
              row: upd.lineNumber,
              type: 'report',
              message: `Erro update relatório: ${err instanceof Error ? err.message : 'desconhecido'}`
            });
            return false;
          }
        });
        const results = await Promise.all(batchPromises);
        updatesOk += results.filter(Boolean).length;
      }
      result.reportsUpdated = updatesOk;
      console.timeEnd("⏱️ Update reports (batched)");
    }

    // Contar linkedReports (reports criados + atualizados com lastReadingId)
    const linkedFromCreates = reportCreates.filter(r => r.lastReadingId).length;
    const linkedFromUpdates = reportUpdates.filter(r => (r.data as any).lastReadingId).length;
    result.linkedReports = linkedFromCreates + linkedFromUpdates;

    // Sucesso se algo foi criado ou atualizado
    result.success = (result.readingsCreated + result.reportsCreated + result.reportsUpdated) > 0;

    console.log(`[IMPORT] Step 8: All writes done — readings: ${result.readingsCreated}, reports created: ${result.reportsCreated}, reports updated: ${result.reportsUpdated}`);
    // ── Trigger: criar EmailJobs para envio automático de filipetas ────────────
    // Roda depois da resposta via after() (waitUntil na Vercel: a função continua
    // viva até terminar). Antes isso era aguardado dentro da requisição e, somado
    // às gravações, estourava o timeout de 240s do navegador em planilhas grandes.
    if (dealershipReadingId && result.success) {
      after(async () => {
        try {
          console.time("⏱️ Create email jobs");
          const emailJobs = await createEmailJobsForDealershipReading(dealershipReadingId, userId);
          console.timeEnd("⏱️ Create email jobs");
          console.log(`[Combined Import] EmailJobs criados: ${emailJobs.created}; pulados: ${emailJobs.skipped}`);
        } catch (emailErr: any) {
          console.error(`[Combined Import] EmailJobs não preparados: ${emailErr?.message || 'desconhecido'}`);
        }
      });
    }

    return NextResponse.json(result);

  } catch (error) {
    console.error("Erro na importação combinada:", error);
    return NextResponse.json(
      { 
        message: "Erro interno do servidor",
        error: error instanceof Error ? error.message : "Erro desconhecido"
      },
      { status: 500 }
    );
  }
}
