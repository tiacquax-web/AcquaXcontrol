'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { MeterReportItem } from '@/hooks/useMeterReport';
import { sanitizeImageUrl, getUtilityConsumption, getUtilityTotalValue } from '@/lib/utils';
import { utilityAccent, type UtilityAccent } from '@/lib/utility-colors';
import { UTILITY_VALUE_LABELS, toUtilityKey } from '@/lib/utility-types';
import MedidoresCarrossel from '@/components/MedidoresCarrossel';
import { leituraAnteriorDaUnidade, variosMedidores } from '@/lib/medidores-unidade';
import { Badge } from '@/components/ui/badge';
import { Droplets, Calendar, Building2, DoorClosed, ZoomIn, X, Printer, Info, Tag } from 'lucide-react';

interface MeterReportCardProps {
  report: MeterReportItem;
  showAddress?: boolean;
}

const formatCurrency = (value: number | null | undefined) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value ?? 0);

const parseAppDate = (value?: string | number | Date | null): Date | null => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const numericDate = new Date(value);
    return Number.isNaN(numericDate.getTime()) ? null : numericDate;
  }
  const raw = String(value).trim();
  if (!raw) return null;

  // Suporte a datas brasileiras legadas: DD/MM/YYYY ou DD/MM/YYYY HH:mm:ss.
  const br = raw.match(/^(\d{1,2})[\\/-](\d{1,2})[\\/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (br) {
    const [, day, month, year, hour = '0', minute = '0', second = '0'] = br;
    const brazilianDate = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
    return Number.isNaN(brazilianDate.getTime()) ? null : brazilianDate;
  }

  const normalized = raw.includes('T') ? raw : raw.includes(' ') ? raw.replace(' ', 'T') : `${raw}T00:00:00`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const toIsoDate = (value?: string | number | Date | null): string | null => {
  const parsed = parseAppDate(value);
  return parsed ? parsed.toISOString() : null;
};

// ─── Modal de Foto Expandida ───────────────────────────────────────────────────
// Permite ver a foto completa do medidor ao tocar/clicar nela
interface PhotoModalProps {
  url: string;
  onClose: () => void;
}

const PhotoModal: React.FC<PhotoModalProps> = ({ url, onClose }) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      onClick={onClose}
    >
      {/* Botão fechar */}
      <button
        className="absolute top-4 right-4 z-10 bg-white/20 hover:bg-white/30 rounded-full p-2 text-white transition-colors"
        onClick={onClose}
        aria-label="Fechar foto"
      >
        <X className="w-6 h-6" />
      </button>

      {/* Instrução */}
      <p className="absolute top-4 left-4 text-white/70 text-xs">
        Toque para fechar
      </p>

      {/* Foto em tamanho completo */}
      <div
        className="relative w-full max-w-md max-h-[85vh] rounded-xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Usamos <img> nativo para garantir que a foto inteira seja mostrada sem crop */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt="Foto completa do medidor"
          className="w-full h-auto object-contain"
          style={{ maxHeight: '85vh' }}
        />
      </div>

      {/* Aviso de processamento de imagem */}
      <div
        className="absolute bottom-4 left-1/2 -translate-x-1/2 w-[90%] max-w-md flex items-start gap-2 rounded-lg bg-black/70 backdrop-blur-sm px-3 py-2"
        onClick={(e) => e.stopPropagation()}
      >
        <Info className="w-3.5 h-3.5 text-white/60 shrink-0 mt-0.5" />
        <p className="text-[11px] leading-tight text-white/70">
          Imagem processada com tecnologia de aprimoramento óptico para garantir precisão na leitura.
          Pequenas diferenças visuais (linhas, manchas, tonalidade) são artefatos do processamento e
          não alteram o valor registrado.
        </p>
      </div>
    </div>
  );
};

// ─── Componente principal ──────────────────────────────────────────────────────
const MeterReportCard: React.FC<MeterReportCardProps> = ({ report, showAddress = true }) => {
  const [fotoAberta, setFotoAberta] = useState<string | null>(null);
  const medidores = variosMedidores(report);

  const { apartment, lastReading, history, dealershipReading } = report;
  const complex = apartment?.block?.complex as any;
  const block = apartment?.block as any;

  const complexName = complex?.socialName || complex?.aliasName || 'Condomínio';
  const blockName = block?.name || '';
  const apartmentName = apartment?.name || '';

  const hasAddress = complex?.street?.trim();
  const addressLine = hasAddress
    ? `${complex.street}${complex.number ? `, ${complex.number}` : ''}${complex.neighborhood ? ` - ${complex.neighborhood}` : ''}`
    : '';

  const prevReport1 = history?.[0];
  const prevReport2 = history?.[1];

  // Consumo e valor não são intercambiáveis entre água/gás/energia — ver
  // lib/utils.ts getUtilityConsumption/getUtilityTotalValue (mesmo mapeamento
  // já validado na aba "Contas"). Sem isso, unidades de gás/energia mostravam
  // consumo e valores zerados aqui.
  const utilityType = (report as any).utilityType as string | null | undefined;
  // Paleta do tipo de medição (água fria = azul, água quente = vermelho, gás = laranja, energia = verde), em tons foscos
  const accent: UtilityAccent = utilityAccent(utilityType);
  const isEnergy = utilityType === 'energy';
  const displayConsumption = getUtilityConsumption(report, utilityType);
  const displayTotalValue = getUtilityTotalValue(report, utilityType);
  const displayConsumptionUnit = utilityType === 'energy' ? 'kWh' : 'm³';
  const prevReport1Consumption = getUtilityConsumption(prevReport1, utilityType);
  const prevReport2Consumption = getUtilityConsumption(prevReport2, utilityType);

  const monthName = report.monthRef
    ? format(new Date(Number(report.yearRef), Number(report.monthRef) - 1), 'MMMM', { locale: ptBR })
    : '';
  const monthYearLabel = monthName
    ? `${monthName.charAt(0).toUpperCase() + monthName.slice(1)} / ${report.yearRef}`
    : `${report.monthRef}/${report.yearRef}`;

  const valid = (...values: any[]) => values.map(parseAppDate).find(v => v && !isNaN(v.getTime())) || null;

  // Fallback determinístico baseado no mês do relatório
  let monthEndFallback: Date | null = null;
  if (report.monthRef && report.yearRef) {
    const m = Number(report.monthRef);
    const y = Number(report.yearRef);
    if (m >= 1 && m <= 12) monthEndFallback = new Date(y, m, 0, 12, 0, 0);
  }

  const curDate = valid(
    lastReading?.readAtDate,
    lastReading?.readingDate,
    lastReading?.readAt,
    dealershipReading?.readingDate
  ) || monthEndFallback;

  const prevDate = valid(
    prevReport1?.lastReading?.readAtDate,
    prevReport1?.lastReading?.readingDate,
    prevReport1?.lastReading?.readAt
  );

  const totalDays = Number(dealershipReading?.totalDays) || 30;
  const derivedStart = curDate ? new Date(curDate.getTime() - totalDays * 24 * 60 * 60 * 1000) : null;

  const nextDate = valid(
    lastReading?.nextReadingDate,
    lastReading?.readingDateNext,
    dealershipReading?.readingDateNext,
    dealershipReading?.nextReadingDate
  ) || (curDate ? new Date(curDate.getTime() + 30 * 24 * 60 * 60 * 1000) : null);

  const periodStartFormatted = (prevDate || derivedStart) ? format(prevDate || derivedStart!, 'dd/MM/yyyy') : 'ref. pend.';
  const periodEndFormatted = curDate ? format(curDate, 'dd/MM/yyyy') : 'ref. pend.';
  const nextReadingDateFormatted = nextDate ? format(nextDate, 'dd/MM/yyyy') : 'ref. pend.';

  const emissionDate = format(new Date(), "dd/MM/yyyy 'às' HH:mm");

  // data URLs (base64) não precisam de sanitização
  const rawPhotoUrl = lastReading?.urlCover ?? null;
  const photoUrl = rawPhotoUrl
    ? (rawPhotoUrl.startsWith('data:') ? rawPhotoUrl : sanitizeImageUrl(rawPhotoUrl))
    : null;

  return (
    <>
      {/* ── Modal de foto expandida ─────────────────────────────────────────── */}
      {fotoAberta && (
        <div className="meter-photo-modal">
          <PhotoModal url={fotoAberta} onClose={() => setFotoAberta(null)} />
        </div>
      )}

      <div className="meter-report-card-print bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden flex flex-col w-full">

        {/* ── Header ──────────────────────────────────────────────────────────── */}
        <div className={`${accent.header} text-white px-4 py-2.5 flex items-center justify-between gap-2`}>
          <div className="flex items-center gap-2 min-w-0">
            <Building2 className="w-4 h-4 shrink-0" />
            <span className="font-semibold text-sm truncate">{complexName}</span>
          </div>
          <Badge variant="secondary" className="text-xs bg-white/20 text-white border-white/30 shrink-0 whitespace-nowrap">
            {monthYearLabel}
          </Badge>
        </div>

        {/* ── Unit info ───────────────────────────────────────────────────────── */}
        <div className="px-4 py-2 border-b bg-gray-50 flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-1 text-sm text-gray-700">
            <Building2 className="w-3.5 h-3.5 text-gray-400 shrink-0" />
            <span>Bloco {blockName}</span>
          </div>
          <div className="flex items-center gap-1 text-sm text-gray-700">
            <DoorClosed className="w-3.5 h-3.5 text-gray-400 shrink-0" />
            <span>
              {apartmentName && (apartmentName.toLowerCase().includes('casa') || apartmentName.toLowerCase().includes('apto'))
                ? apartmentName
                : `Apto ${apartmentName}`}
            </span>
          </div>
          {showAddress && addressLine && (
            <p className="text-xs text-gray-400 hidden sm:block truncate">{addressLine}</p>
          )}
        </div>

        {/* ── Foto do medidor — TOPO no mobile, destaque total ────────────────── */}
        {/* A foto vem ANTES de tudo no mobile para aparecer sem scroll */}
        {medidores ? (
          <MedidoresCarrossel medidores={medidores} consumoTotal={displayConsumption} unit={displayConsumptionUnit} accent={accent} onAmpliar={setFotoAberta} />
        ) : (
        <div
          className={`meter-report-photo-area w-full relative bg-black ${photoUrl ? 'cursor-pointer group' : ''}`}
          onClick={photoUrl ? () => setFotoAberta(photoUrl) : undefined}
          role={photoUrl ? 'button' : undefined}
          aria-label={photoUrl ? 'Ampliar foto do medidor' : undefined}
        >
          {photoUrl ? (
            <>
              {/*
               * TELA: next/image com fill (position:absolute) — ótima qualidade na tela.
               * PRINT: next/image com fill NÃO é impresso pela maioria dos navegadores
               *        porque usa position:absolute. Por isso existe o <img> abaixo com
               *        classe "meter-photo-print" — invisível na tela, visível só no print.
               */}

              {/* ── Versão TELA (oculta no print via CSS) ── */}
              <div className="meter-photo-screen relative w-full h-[280px] sm:h-[200px] overflow-hidden bg-black">
                {photoUrl.startsWith('data:') ? (
                  // data URL (base64) — next/image não aceita, usa img nativo
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={photoUrl}
                    alt="Foto do medidor"
                    className="w-full h-full object-contain transition-transform duration-300 group-hover:scale-105"
                  />
                ) : (
                  <Image
                    src={photoUrl}
                    alt="Foto do medidor"
                    fill
                    sizes="(max-width: 640px) 100vw, 176px"
                    className="object-contain transition-transform duration-300 group-hover:scale-105"
                    priority
                  />
                )}
                {/* Overlay hover + ícone de zoom */}
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors duration-200 flex items-center justify-center">
                  <div className="opacity-0 group-hover:opacity-100 transition-opacity duration-200 bg-black/50 rounded-full p-3">
                    <ZoomIn className="w-6 h-6 text-white" />
                  </div>
                </div>
                {/* Badge "Ampliar" — mobile only */}
                <div className="absolute bottom-2 right-2 sm:hidden bg-black/50 text-white text-[10px] rounded-full px-2 py-0.5 flex items-center gap-1">
                  <ZoomIn className="w-3 h-3" />
                  Ampliar
                </div>
              </div>

              {/* ── Versão PRINT (oculta na tela, visível no print) ──
               *  <img> nativo com position:static → impresso 100% por todos navegadores.
               *  object-contain + fundo preto = mesma aparência da versão tela.
               */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photoUrl}
                alt="Foto do medidor"
                className="meter-photo-print"
                style={{
                  display: 'none',          /* oculto na tela — CSS print vai fazer display:block */
                  width: '100%',
                  maxHeight: '220px',
                  objectFit: 'contain',
                  background: '#000',
                }}
              />
            </>
          ) : (
            /* Placeholder quando não tem foto */
            <div className="w-full h-[140px] sm:h-[176px] bg-gray-100 border-b flex flex-col items-center justify-center gap-2">
              <Droplets className={`w-10 h-10 ${accent.softText} opacity-70`} />
              <p className="text-gray-400 text-xs">Sem foto do medidor</p>
            </div>
          )}
        </div>
        )}

        {/* ── Dados da leitura ────────────────────────────────────────────────── */}
        <div className="flex flex-col divide-y divide-gray-100">

          {/* Leitura Ant. / Atual / Consumo */}
          {!medidores && (
          <div className="grid grid-cols-3 text-center divide-x divide-gray-100">
            <div className="px-2 py-3">
              <p className="text-gray-400 text-[11px] font-medium mb-1 leading-tight">Leitura Ant.</p>
              <p className="font-bold text-gray-800 text-sm leading-tight">
                {leituraAnteriorDaUnidade(report)?.toFixed(3) ?? '—'}
              </p>
              <p className="text-gray-400 text-[10px]">m³</p>
            </div>
            <div className="px-2 py-3">
              <p className="text-gray-400 text-[11px] font-medium mb-1 leading-tight">Leitura Atual</p>
              <p className={`font-bold ${accent.mid} text-sm leading-tight`}>
                {lastReading?.reading?.toFixed(3) ?? '—'}
              </p>
              <p className={`${accent.softText} text-[10px]`}>{isEnergy ? 'kWh' : 'm³'}</p>
            </div>
            <div className="px-2 py-3">
              <p className="text-gray-400 text-[11px] font-medium mb-1 leading-tight">Consumo</p>
              <p className={`font-bold ${accent.mid} text-sm leading-tight`}>
                {displayConsumption?.toFixed(3) ?? '—'}
              </p>
              <p className={`${accent.softText} text-[10px]`}>{displayConsumptionUnit}</p>
            </div>
          </div>
          )}

          {/* Período de Consumo / Próxima Leitura */}
          <div className="grid grid-cols-2 divide-x divide-gray-100">
            <div className="px-3 py-2.5">
              <p className="text-gray-400 text-[11px] font-medium mb-1 flex items-center gap-1">
                <Calendar className="w-3 h-3 shrink-0" />
                Período de Consumo
              </p>
              <p className="text-gray-700 text-xs">{periodStartFormatted}</p>
              <p className="text-gray-400 text-[10px]">→</p>
              <p className="text-gray-700 text-xs">{periodEndFormatted}</p>
            </div>
            <div className="px-3 py-2.5">
              <p className="text-gray-400 text-[11px] font-medium mb-1 flex items-center gap-1">
                <Calendar className="w-3 h-3 shrink-0" />
                Próxima Leitura
              </p>
              <p className="text-gray-700 text-xs">{nextReadingDateFormatted}</p>
            </div>
          </div>

          {/* Área Comum / Água+Esgoto / Total a Pagar */}
          <div className="grid grid-cols-3 text-center divide-x divide-gray-100">
            <div className="px-2 py-2.5">
              <p className="text-gray-400 text-[11px] font-medium mb-1 leading-tight">Área Comum</p>
              <p className="font-semibold text-gray-700 text-xs">{formatCurrency(report.partial)}</p>
            </div>
            <div className="px-2 py-2.5">
              <p className="text-gray-400 text-[11px] font-medium mb-1 leading-tight">
                {UTILITY_VALUE_LABELS[toUtilityKey(utilityType)]}
              </p>
              <p className="font-semibold text-gray-700 text-xs">
                {displayTotalValue != null && report.partial != null
                  ? formatCurrency(displayTotalValue - report.partial)
                  : '—'}
              </p>
            </div>
            <div className={`px-2 py-2.5 ${accent.bg}`}>
              <p className={`${accent.mid} text-[11px] font-medium mb-1 leading-tight`}>Total a Pagar</p>
              <p className={`font-bold ${accent.mid} text-xs`}>{formatCurrency(displayTotalValue)}</p>
            </div>
          </div>

          {/* Tarifa aplicada na conta do condomínio — sempre visível na filipeta */}
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 px-4 py-2">
            <span className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-gray-500">
              <Tag className="h-3 w-3 text-gray-400" />
              Tarifa
            </span>
            <span className="min-w-0 truncate text-right text-[11px] font-semibold text-gray-700">
              {report.dealershipReading?.coeficiente?.trim() || '—'}
            </span>
          </div>

        </div>

        {/* ── History ─────────────────────────────────────────────────────────── */}
        <div className="border-t bg-gray-50 px-4 py-3">
          <p className="text-xs font-semibold text-gray-500 mb-2">Histórico de Consumo</p>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              { r: prevReport2, cons: prevReport2Consumption },
              { r: prevReport1, cons: prevReport1Consumption },
              { r: report, cons: displayConsumption },
            ].map(({ r, cons }, i) => {
              const isCurrentMonth = i === 2;
              const mRef = r ? String(r.monthRef).padStart(2, '0') : null;
              const yRef = r?.yearRef;
              return (
                <div
                  key={i}
                  className={`rounded-lg border px-2 py-2 ${isCurrentMonth ? `${accent.bg} ${accent.border}` : 'bg-white border-gray-200'}`}
                >
                  <p className={`text-[11px] font-medium mb-0.5 ${isCurrentMonth ? accent.mid : 'text-gray-500'}`}>
                    {mRef && yRef ? `${mRef}/${yRef}` : '—'}
                  </p>
                  <p className={`font-bold text-sm ${isCurrentMonth ? accent.mid : 'text-gray-700'}`}>
                    {cons != null ? `${cons.toFixed(3)} ${displayConsumptionUnit}` : '—'}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        {/* ── Footer ──────────────────────────────────────────────────────────── */}
        <div className="border-t px-4 py-1.5 text-xs text-gray-400 flex justify-between items-center">
          <span>Emitido em {emissionDate}</span>
          <span className={`${accent.mid} font-medium`}>AcquaX</span>
        </div>
      </div>
    </>
  );
};

export default MeterReportCard;
