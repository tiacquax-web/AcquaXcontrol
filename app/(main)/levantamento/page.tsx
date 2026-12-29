'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { format, subMonths } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import axios from 'axios';
import {
  XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, LineChart, Line, ReferenceLine,
} from 'recharts';
import {
  TrendingUp, TrendingDown, Minus, Building2, Calendar,
  Droplets, Loader2, AlertCircle, Search, X,
  Printer, ChevronDown, ChevronUp, Camera, ZoomIn,
  Info, Flame, GaugeCircle, Tag, ThermometerSun } from "lucide-react";
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import SelectComplex from '@/components/ComboboxComplex';
import BlocksCombobox from '@/components/ComboboxBlock';
import SelectApartment from '@/components/ComboboxApartment';
import { useUserContext } from '@/hooks/useUserContext';
import { useRolePreview } from '@/contexts/RolePreviewContext';
import { MeterReportItem } from '@/hooks/useMeterReport';
import { sanitizeImageUrl, getUtilityConsumption, getUtilityTotalValue } from '@/lib/utils';
import { photoThumbUrl } from '@/lib/photo-url';
import MedidoresCarrossel from '@/components/MedidoresCarrossel';
import { leituraAnteriorDaUnidade, variosMedidores, type MedidorDaUnidade } from '@/lib/medidores-unidade';
import { UTILITY_ACCENTS, type UtilityAccent } from '@/lib/utility-colors';
import { UTILITY_KEYS, UTILITY_LABELS, UTILITY_UNITS, UTILITY_VALUE_LABELS, isUtilityKey, type UtilityKey } from '@/lib/utility-types';

const API = '/api';

// ─── Helpers ──────────────────────────────────────────────────────────────────
function buildMonthOptions(pastCount = 24, futureCount = 12) {
  const opts = [];
  // Meses futuros primeiro (do mais distante para o mais próximo), depois mês atual e meses passados
  for (let i = -futureCount; i < pastCount; i++) {
    const d = subMonths(new Date(), i); // i negativo = subMonths soma meses (mês futuro)
    opts.push({
      value: `${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`,
      label: format(d, 'MMM/yyyy', { locale: ptBR }),
      labelFull: format(d, 'MMMM / yyyy', { locale: ptBR }),
      month: String(d.getMonth() + 1).padStart(2, '0'),
      year: String(d.getFullYear()),
    });
  }
  return opts;
}

const FUTURE_MONTHS_COUNT = 12; // permite selecionar até 12 meses à frente do mês atual
const ALL_MONTHS = buildMonthOptions(24, FUTURE_MONTHS_COUNT);
const CURRENT_MONTH_INDEX = FUTURE_MONTHS_COUNT; // índice do mês atual dentro de ALL_MONTHS

// ─── Tipos de utilidade (água fria/água quente/gás/energia) ───────────────────
// Cores dedicadas por tipo: água fria = azul, água quente = vermelho, gás = laranja, energia = verde.
// As mesmas cores dos filtros de tipo são usadas em gráficos, tabelas e cards.
// Tons propositalmente foscos/dessaturados (sem 500/600 saturado) para não cansar a vista.
type UtilityType = UtilityKey;

const UTILITY_OPTIONS: Record<UtilityType, {
  label: string;
  unit: string;
  icon: typeof Droplets;
} & UtilityAccent> = {
  water: { label: UTILITY_LABELS.water, unit: UTILITY_UNITS.water, icon: Droplets, ...UTILITY_ACCENTS.water },
  hot_water: { label: UTILITY_LABELS.hot_water, unit: UTILITY_UNITS.hot_water, icon: ThermometerSun, ...UTILITY_ACCENTS.hot_water },
  gas: { label: UTILITY_LABELS.gas, unit: UTILITY_UNITS.gas, icon: Flame, ...UTILITY_ACCENTS.gas },
  energy: { label: UTILITY_LABELS.energy, unit: UTILITY_UNITS.energy, icon: GaugeCircle, ...UTILITY_ACCENTS.energy },
};

function fmt(v: number | null | undefined) {
  return v != null ? v.toFixed(3) : '—';
}
function fmtBRL(v: number | null | undefined) {
  if (v == null) return '—';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
}
function monthLabel(m: string, y: string) {
  const mo = ALL_MONTHS.find(o => o.month === m && o.year === y);
  return mo ? mo.label : `${m}/${y}`;
}

function parseAppDate(value?: string | number | Date | null): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const numericDate = new Date(value);
    return Number.isNaN(numericDate.getTime()) ? null : numericDate;
  }
  const raw = String(value).trim();
  if (!raw) return null;

  // Datas brasileiras legadas: DD/MM/YYYY ou DD/MM/YYYY HH:mm:ss.
  const br = raw.match(/^(\d{1,2})[\\/-](\d{1,2})[\\/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (br) {
    const [, day, month, year, hour = '0', minute = '0', second = '0'] = br;
    const brazilianDate = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
    return Number.isNaN(brazilianDate.getTime()) ? null : brazilianDate;
  }

  const normalized = raw.includes('T') ? raw : raw.includes(' ') ? raw.replace(' ', 'T') : `${raw}T00:00:00`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatAppDate(value?: string | number | Date | null): string {
  const parsed = parseAppDate(value);
  return parsed ? format(parsed, 'dd/MM/yyyy') : 'ref. pend.';
}

function deriveReadingSchedule(item: MeterReportItem, fallbackDealershipReading?: MeterReportItem['dealershipReading'] | null, monthRef?: string, yearRef?: string) {
  // Esta é a mesma sequência usada pelo MeterReportCard da Filipeta.
  const dealershipReading = item.dealershipReading ?? fallbackDealershipReading ?? null;
  const lastReading: any = item.lastReading;
  const previousReading: any = item.history?.[0]?.lastReading;
  const valid = (...values: any[]) => values.map(parseAppDate).find(v => v && !isNaN(v.getTime())) || null;

  let monthEndFallback: Date | null = null;
  if (monthRef && yearRef) {
    const m = Number(monthRef);
    const y = Number(yearRef);
    if (m >= 1 && m <= 12) monthEndFallback = new Date(y, m, 0, 12, 0, 0);
  }

  const curDate = valid(
    lastReading?.readAtDate,
    lastReading?.readingDate,
    lastReading?.readAt,
    dealershipReading?.readingDate,
  ) || monthEndFallback;

  const prevDate = valid(
    previousReading?.readAtDate,
    previousReading?.readingDate,
    previousReading?.readAt,
  );

  const totalDays = Number(dealershipReading?.totalDays) || 30;
  const derivedStart = curDate ? new Date(curDate.getTime() - totalDays * 24 * 60 * 60 * 1000) : null;

  const nextDate = valid(
    lastReading?.nextReadingDate,
    lastReading?.readingDateNext,
    dealershipReading?.readingDateNext,
    dealershipReading?.nextReadingDate,
  ) || (curDate ? new Date(curDate.getTime() + 30 * 24 * 60 * 60 * 1000) : null);

  return {
    periodStart: prevDate || derivedStart,
    periodEnd: curDate,
    nextReadingDate: nextDate,
  };
}

// ─── Tipos ────────────────────────────────────────────────────────────────────
interface MonthData {
  month: string;
  year: string;
  label: string;
  items: MeterReportItem[];
  dealershipReading: MeterReportItem['dealershipReading'] | null;
  loading: boolean;
  error: string | null;
}

// ─── Componente de foto do medidor (thumbnail na tabela) ──────────────────────
function MeterPhoto({ url, alt, monthLabel }: { url: string; alt?: string; monthLabel?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {/* ── TELA: thumbnail 80×80 clicável ── */}
      <div className="levantamento-photo-screen flex flex-col items-center gap-1">
        <button
          className="relative w-20 h-20 rounded-lg overflow-hidden bg-black border border-gray-200 shrink-0 hover:opacity-80 hover:scale-105 transition-all shadow-sm"
          onClick={() => setOpen(true)}
          title="Ver foto completa"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photoThumbUrl(url, 160)} alt={alt ?? 'Medidor'} className="w-full h-full object-contain" loading="lazy" decoding="async" />
          <div className="absolute bottom-0 inset-x-0 bg-black/50 text-white text-[9px] text-center py-0.5">
            ampliar
          </div>
        </button>
        {monthLabel && <span className="text-[9px] text-gray-400 whitespace-nowrap">{monthLabel}</span>}
      </div>

      {/* ── IMPRESSÃO: img nativo tamanho grande, sempre visível ── */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={photoThumbUrl(url, 400)}
        alt={alt ?? 'Medidor'}
        className="levantamento-photo-print"
        decoding="async"
      />

      {/* ── Modal tela cheia (oculto no print via CSS) ── */}
      {open && (
        <div
          className="levantamento-photo-modal fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setOpen(false)}
        >
          <p className="absolute top-4 left-4 text-white/60 text-xs">Toque para fechar</p>
          <button
            className="absolute top-4 right-4 text-white bg-white/20 hover:bg-white/30 rounded-full p-2 transition-colors"
            onClick={() => setOpen(false)}
          >
            <X className="w-5 h-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt={alt ?? 'Medidor'}
            className="max-w-full max-h-[80vh] rounded-xl object-contain shadow-2xl"
            onClick={e => e.stopPropagation()}
          />
          {/* Aviso de processamento de imagem */}
          <div
            className="absolute bottom-4 left-1/2 -translate-x-1/2 w-[90%] max-w-md flex items-start gap-2 rounded-lg bg-black/70 backdrop-blur-sm px-3 py-2"
            onClick={e => e.stopPropagation()}
          >
            <Info className="w-3.5 h-3.5 text-white/60 shrink-0 mt-0.5" />
            <p className="text-[11px] leading-tight text-white/70">
              Imagem processada com tecnologia de aprimoramento óptico para garantir precisão na leitura.
              Pequenas diferenças visuais (linhas, manchas, tonalidade) são artefatos do processamento e
              não alteram o valor registrado.
            </p>
          </div>
          {monthLabel && (
            <p className="absolute bottom-24 left-1/2 -translate-x-1/2 text-white/80 text-sm font-medium bg-black/40 px-3 py-1 rounded-full">
              {monthLabel}
            </p>
          )}
        </div>
      )}
    </>
  );
}

// ─── Card de foto do medidor para moradores ───────────────────────────────────
// Exibe foto em tamanho grande com todos os dados abaixo
function MeterPhotoCard({
  photoUrl, label, currReading, prevReading, consumption, totalUnit, partial, waterSewage,
  periodStart, periodEnd, nextReadingDate, unit = 'm³', tarifa, valueLabel, accent, medidores,
}: {
  /** Mais de um medidor do tipo na unidade: o card mostra o total e cada um ao arrastar. */
  medidores?: MedidorDaUnidade[] | null;
  photoUrl: string | null;
  label: string;
  currReading: number | null;
  prevReading: number | null;
  consumption: number | null;
  totalUnit: number | null;
  partial: number | null;
  waterSewage: number | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  nextReadingDate?: string | null;
  unit?: string;
  tarifa?: string | null;
  /** Rótulo da linha de valor do tipo selecionado (Gás, Energia, Água/Esgoto) */
  valueLabel?: string;
  /** Paleta do tipo selecionado (água = azul, gás = laranja, energia = verde) */
  accent: typeof UTILITY_OPTIONS[UtilityType];
}) {
  const [fotoAberta, setFotoAberta] = useState<string | null>(null);

  return (
    <div className="morador-meter-card bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-sm flex flex-col">
      {/* Badge do mês */}
      <div className={`${accent.header} text-white text-center text-xs font-bold uppercase tracking-wider py-1.5 px-3`}>
        {label}
      </div>

      {/* Tarifa da conta do condomínio no mês — sempre visível */}
      <div className={`flex items-center justify-center gap-1.5 border-b ${accent.softBorder} ${accent.bg} px-3 py-1`}>
        <Tag className={`h-3 w-3 shrink-0 ${accent.softIcon}`} />
        <span className={`text-[11px] font-medium ${accent.mid}`}>Tarifa:</span>
        <span className={`min-w-0 truncate text-[11px] font-semibold ${accent.strong}`}>
          {tarifa?.trim() || 'não informada'}
        </span>
      </div>

      {medidores ? (
        <MedidoresCarrossel medidores={medidores} consumoTotal={consumption} unit={unit} accent={accent} onAmpliar={setFotoAberta} />
      ) : (
      /* FOTO — grande, sem corte */
      <div className="relative bg-black flex items-center justify-center" style={{ minHeight: '220px' }}>
        {photoUrl ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photoThumbUrl(photoUrl, 800)}
              alt={`Medidor ${label}`}
              decoding="async"
              className="morador-meter-photo w-full object-contain"
              style={{ maxHeight: '280px', minHeight: '220px' }}
            />
            <button
              onClick={() => setFotoAberta(photoUrl)}
              className="morador-zoom-btn absolute bottom-2 right-2 bg-black/60 hover:bg-black/80 text-white rounded-full p-1.5 transition-all print:hidden"
              title="Ampliar foto"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-gray-500">
            <Camera className="w-10 h-10 opacity-30" />
            <span className="text-xs text-gray-400">Sem foto neste mês</span>
          </div>
        )}
      </div>
      )}

      {/* Dados de leitura */}
      <div className={`p-3 flex flex-col gap-2 text-xs ${medidores ? 'pt-0' : ''}`}>
        {!medidores && (<>
        {/* Leituras */}
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-gray-50 rounded-lg p-2 text-center">
            <div className="text-gray-400 text-[10px] uppercase tracking-wide mb-0.5">Leit. Anterior</div>
            <div className="font-semibold text-gray-700">{fmt(prevReading)}</div>
            <div className="text-[10px] text-gray-400">{unit}</div>
          </div>
          <div className="bg-blue-50 rounded-lg p-2 text-center">
            <div className="text-blue-400 text-[10px] uppercase tracking-wide mb-0.5">Leit. Atual</div>
            <div className="font-bold text-blue-700 text-base">{fmt(currReading)}</div>
            <div className="text-[10px] text-blue-400">{unit}</div>
          </div>
        </div>

        {/* Consumo */}
        <div className={`${accent.bg} rounded-lg p-2 text-center`}>
          <div className={`${accent.softIcon} text-[10px] uppercase tracking-wide mb-0.5`}>Consumo do Período</div>
          <div className={`font-bold ${accent.mid} text-lg`}>{fmt(consumption)} <span className="text-sm font-normal">{unit}</span></div>
        </div>
        </>)}

        {/* Período e próxima leitura */}
        <div className="border-t border-gray-100 pt-2 grid grid-cols-1 gap-1 text-[10px]">
          <div className="flex justify-between gap-2">
            <span className="text-gray-400">Período de leitura</span>
            <span className="font-medium text-gray-700 text-right">{formatAppDate(periodStart)} a {formatAppDate(periodEnd)}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-gray-400">Próxima leitura prevista</span>
            <span className="font-medium text-blue-700 text-right">{formatAppDate(nextReadingDate)}</span>
          </div>
        </div>

        {/* Valores */}
        {(waterSewage != null || partial != null || totalUnit != null) && (
          <div className="border-t border-gray-100 pt-2 flex flex-col gap-1">
            {waterSewage != null && (
              <div className="flex justify-between">
                <span className="text-gray-400">{valueLabel ?? UTILITY_VALUE_LABELS.water}</span>
                <span className="font-medium text-gray-700">{fmtBRL(waterSewage)}</span>
              </div>
            )}
            {partial != null && (
              <div className="flex justify-between">
                <span className="text-gray-400">Área Comum</span>
                <span className="font-medium text-gray-700">{fmtBRL(partial)}</span>
              </div>
            )}
            {totalUnit != null && (
              <div className="flex justify-between border-t border-gray-100 pt-1 mt-0.5">
                <span className="font-bold text-gray-700">Total a Pagar</span>
                <span className="font-bold text-blue-700">{fmtBRL(totalUnit)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal de zoom (apenas tela) */}
      {fotoAberta && (
        <div
          className="levantamento-photo-modal fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4 print:hidden"
          onClick={() => setFotoAberta(null)}
        >
          <p className="absolute top-4 left-4 text-white/60 text-xs">Toque para fechar</p>
          <button
            className="absolute top-4 right-4 text-white bg-white/20 hover:bg-white/30 rounded-full p-2 transition-colors"
            onClick={() => setFotoAberta(null)}
          >
            <X className="w-5 h-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={fotoAberta}
            alt={`Medidor ${label}`}
            className="max-w-full max-h-[80vh] rounded-xl object-contain shadow-2xl"
            onClick={e => e.stopPropagation()}
          />
          {/* Aviso de processamento de imagem */}
          <div
            className="absolute bottom-4 left-1/2 -translate-x-1/2 w-[90%] max-w-md flex items-start gap-2 rounded-lg bg-black/70 backdrop-blur-sm px-3 py-2"
            onClick={e => e.stopPropagation()}
          >
            <Info className="w-3.5 h-3.5 text-white/60 shrink-0 mt-0.5" />
            <p className="text-[11px] leading-tight text-white/70">
              Imagem processada com tecnologia de aprimoramento óptico para garantir precisão na leitura.
              Pequenas diferenças visuais (linhas, manchas, tonalidade) são artefatos do processamento e
              não alteram o valor registrado.
            </p>
          </div>
          <p className="absolute bottom-24 left-1/2 -translate-x-1/2 text-white/80 text-sm font-medium bg-black/40 px-3 py-1 rounded-full">
            {label}
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Indicador de tendência ───────────────────────────────────────────────────
function TrendIcon({ current, previous }: { current: number | null; previous: number | null }) {
  if (current == null || previous == null) return <Minus className="w-4 h-4 text-gray-400" />;
  const diff = current - previous;
  if (diff > 0.01) return <TrendingUp className="w-4 h-4 text-red-500" />;
  if (diff < -0.01) return <TrendingDown className="w-4 h-4 text-green-500" />;
  return <Minus className="w-4 h-4 text-gray-400" />;
}

// ─── Componente principal ─────────────────────────────────────────────────────
export default function LevantamentoPage() {
  const { context: realCtx, loading: realLoading } = useUserContext();
  const { isPreviewing, effectiveContext } = useRolePreview();
  const context = isPreviewing ? effectiveContext : realCtx;
  const ctxLoading = isPreviewing ? false : realLoading;

  // Período: mês início e mês fim
  const [fromMonth, setFromMonth] = useState(ALL_MONTHS[CURRENT_MONTH_INDEX + 5]); // 5 meses atrás
  const [toMonth, setToMonth] = useState(ALL_MONTHS[CURRENT_MONTH_INDEX]);     // mês atual

  // Deep link da Mariana: /levantamento?complexId=..&blockId=..&month=..&year=..
  const deepLinkAplicado = React.useRef(false);

  const [selectedComplexId, setSelectedComplexId] = useState<string | undefined>();
  const [selectedComplexObj, setSelectedComplexObj] = useState<any>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | undefined>();
  const [selectedBlockObj, setSelectedBlockObj] = useState<any>(null);
  const [selectedAptObj, setSelectedAptObj] = useState<any>(null);
  const [searchText, setSearchText] = useState('');
  const [expandedApt, setExpandedApt] = useState<string | null>(null);
  // Tipo de utilidade selecionado — água/gás/energia. Sem isso, a API retornava
  // os relatórios de todos os tipos misturados para o mesmo apartamento/mês.
  const [selectedUtility, setSelectedUtility] = useState<UtilityType>('water');
  const utilityConfig = UTILITY_OPTIONS[selectedUtility];

  const isSystem = context?.isSystem ?? false;

  // ── Helpers de contexto ──────────────────────────────────────────────────────
  const isMorador = useMemo(() => {
    if (!context) return false;
    return !context.isSystem && context.apartments?.length > 0 && (context.complexes?.length === 0 || isPreviewing);
  }, [context, isPreviewing]);

  const userComplexes = useMemo(() => {
    if (!context) return [];
    const map = new Map<string, any>();
    context.apartments.forEach((a: any) => {
      const cx = (a as any).block?.complex;
      if (cx?.id && !map.has(cx.id)) map.set(cx.id, cx);
    });
    context.complexes.forEach((cx: any) => { if (!map.has(cx.id)) map.set(cx.id, cx); });
    return Array.from(map.values());
  }, [context]);

  const userApartments = useMemo(() => {
    if (!context || !selectedComplexId) return [];
    return context.apartments.filter((a: any) => a.block?.complex?.id === selectedComplexId);
  }, [context, selectedComplexId]);

  // Auto-select condomínio único
  useEffect(() => {
    if (!ctxLoading && context) {
      // 1. Morador com 1 unidade: seleciona automaticamente e trava
      if (isMorador && userComplexes.length === 1 && selectedComplexId !== userComplexes[0].id) {
        setSelectedComplexId(userComplexes[0].id);
        setSelectedComplexObj(userComplexes[0]);
      }
      
      // 2. Síndico com 1 condomínio: seleciona automaticamente
      if (!isMorador && context.accessibleComplexIds?.length === 1 && !selectedComplexId) {
        const cx = context.complexes?.find((c: any) => c.id === context.accessibleComplexIds[0]);
        if (cx) {
          setSelectedComplexId(cx.id);
          setSelectedComplexObj(cx);
        }
      }
    }
  }, [ctxLoading, isMorador, userComplexes, selectedComplexId, context]);

  // Deep link da Mariana: aplica condomínio, bloco e período vindos da URL (uma vez)
  useEffect(() => {
    if (deepLinkAplicado.current || ctxLoading) return;
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const valor = (m: string, a: string) => `${m.padStart(2, '0')}-${a}`;
    const de = params.get('from') || (params.get('month') && params.get('year') ? valor(params.get('month')!, params.get('year')!) : null);
    const ate = params.get('to') || de;
    if (de) { const o = ALL_MONTHS.find(x => x.value === de); if (o) setFromMonth(o); }
    if (ate) { const o = ALL_MONTHS.find(x => x.value === ate); if (o) setToMonth(o); }
    const complexId = params.get('complexId');
    if (complexId) setSelectedComplexId(complexId);
    const blockId = params.get('blockId');
    if (blockId) setSelectedBlockId(blockId);
    const utility = params.get('utility');
    if (isUtilityKey(utility)) setSelectedUtility(utility);
    deepLinkAplicado.current = true;
  }, [ctxLoading]);

  // Reset block/apt filter when complex changes
  useEffect(() => {
    setSelectedBlockId(undefined);
    setSelectedBlockObj(null);
    setSelectedAptObj(null);
  }, [selectedComplexId]);

  // Reset apt filter when block changes
  useEffect(() => {
    setSelectedAptObj(null);
  }, [selectedBlockId]);

  // ── Montar lista de meses selecionados ───────────────────────────────────────
  const selectedMonths = useMemo(() => {
    const from = ALL_MONTHS.findIndex(o => o.value === fromMonth.value);
    const to = ALL_MONTHS.findIndex(o => o.value === toMonth.value);
    if (from < 0 || to < 0) return [];
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    // ALL_MONTHS é do mais recente para o mais antigo, então invertemos para cronológico
    return ALL_MONTHS.slice(start, end + 1).reverse();
  }, [fromMonth, toMonth]);

  // ── Buscar dados de cada mês ─────────────────────────────────────────────────
  const [monthsData, setMonthsData] = useState<MonthData[]>([]);

  const apartmentIdFilter = useMemo(() => {
    if (!isMorador) return undefined;
    if (userApartments.length === 1) return userApartments[0].id;
    return undefined;
  }, [isMorador, userApartments]);

  // PERF: uma única chamada para o período inteiro (antes era uma por mês, e
  // cada uma relia no banco os mesmos apartamentos e leituras anteriores).
  const fetchPeriodo = useCallback(async (meses: typeof ALL_MONTHS, complexId: string, utilityType: UtilityType, aptId?: string) => {
    const primeiro = meses[0];
    const ultimo = meses[meses.length - 1];
    const res = await axios.get<{
      months: Array<{
        month: string;
        year: string;
        items: MeterReportItem[];
        dealershipReading: MeterReportItem['dealershipReading'] | null;
      }>;
    }>(`${API}/levantamento`, {
      params: {
        complex_id: complexId,
        utility_type: utilityType,
        from: `${primeiro.year}-${primeiro.month}`,
        to: `${ultimo.year}-${ultimo.month}`,
        ...(aptId ? { apartment_id: aptId } : {}),
      },
      withCredentials: true,
    });
    return res.data.months;
  }, []);

  // Guarda de corrida: cada execucao do efeito (mudanca de condominio, mes ou
  // TIPO) gera uma sequencia. Respostas de uma busca antiga sao descartadas —
  // antes, uma resposta atrasada de gas podia sobrescrever a lista de agua e o
  // card aparecia com foto/valores de outro tipo ate recarregar a pagina.
  const buscaSeq = React.useRef(0);

  useEffect(() => {
    if (!selectedComplexId || selectedMonths.length === 0) {
      setMonthsData([]);
      return;
    }

    const seq = ++buscaSeq.current;

    // Inicializa estado loading para cada mês
    setMonthsData(selectedMonths.map(m => ({
      month: m.month,
      year: m.year,
      label: m.label,
      items: [],
      dealershipReading: null,
      loading: true,
      error: null,
    })));

    fetchPeriodo(selectedMonths, selectedComplexId, selectedUtility, apartmentIdFilter)
      .then(meses => {
        // Resposta de uma selecao anterior (outro tipo/condominio/mes): ignora.
        if (seq !== buscaSeq.current) return;
        setMonthsData(prev => prev.map(md => {
          const recebido = meses.find(m => m.month === md.month && m.year === md.year);
          return {
            ...md,
            items: recebido?.items ?? [],
            dealershipReading: recebido?.dealershipReading ?? null,
            loading: false,
          };
        }));
      })
      .catch((e: any) => {
        if (seq !== buscaSeq.current) return;
        setMonthsData(prev => prev.map(md => ({ ...md, loading: false, error: e?.message ?? 'Erro' })));
      });
  }, [selectedComplexId, selectedMonths, apartmentIdFilter, fetchPeriodo, selectedUtility]);

  // Tarifas do período (a conta de cada mês pode ter tarifa própria; várias
  // tarifas no mesmo condomínio vêm separadas por "/")
  const tarifasDoPeriodo = useMemo(() => {
    const valores = monthsData
      .map(m => (m.dealershipReading?.coeficiente || '').trim())
      .filter(Boolean);
    return [...new Set(valores)];
  }, [monthsData]);

  const isAnyLoading = monthsData.some(m => m.loading);
  const allLoaded = monthsData.length > 0 && !isAnyLoading;
  const erroBusca = monthsData.some(m => m.error);

  // ── Montar mapa de unidades → consumos por mês ───────────────────────────────
  interface AptRow {
    apartmentId: string;
    aptName: string;
    blockName: string;
    months: Array<{
      label: string;
      consumption: number | null;
      totalUnit: number | null;
      partial: number | null;
      waterSewage: number | null;
      prevReading: number | null;
      currReading: number | null;
      periodStart: string | null;
      periodEnd: string | null;
      nextReadingDate: string | null;
      photoUrl: string | null;
      /** Preenchido só quando a unidade tem mais de um medidor do tipo */
      medidores: MedidorDaUnidade[] | null;
      /** Tarifa da conta do condomínio naquele mês (pode ter várias, separadas por "/") */
      tarifa: string | null;
    }>;
    avgConsumption: number;
    maxConsumption: number;
    minConsumption: number;
  }

  const aptRows = useMemo((): AptRow[] => {
    if (!allLoaded) return [];
    const map = new Map<string, AptRow>();

    monthsData.forEach(md => {
      md.items.forEach(item => {
        const aptId = item.apartmentId;
        if (!map.has(aptId)) {
          map.set(aptId, {
            apartmentId: aptId,
            aptName: item.apartment?.name ?? '',
            blockName: item.apartment?.block?.name ?? '',
            months: monthsData.map(m2 => ({ label: m2.label, consumption: null, totalUnit: null, partial: null, waterSewage: null, prevReading: null, currReading: null, periodStart: null, periodEnd: null, nextReadingDate: null, photoUrl: null, medidores: null, tarifa: (m2.dealershipReading?.coeficiente || '').trim() || null })),
            avgConsumption: 0,
            maxConsumption: 0,
            minConsumption: 0,
          });
        }
        const row = map.get(aptId)!;
        const mIdx = monthsData.findIndex(m2 => m2.month === md.month && m2.year === md.year);
        if (mIdx >= 0) {
          // Consumo e valor não são intercambiáveis entre água/gás/energia — cada
          // tipo usa colunas diferentes no ApartmentConsumptionReport (ver
          // lib/utils.ts getUtilityConsumption/getUtilityTotalValue, que replica
          // o mapeamento já validado na aba "Contas"). Sem isso, unidades de
          // gás/energia mostravam consumo e valores zerados aqui.
          const itemConsumption = getUtilityConsumption(item, selectedUtility);
          const itemTotalValue = getUtilityTotalValue(item, selectedUtility);
          const ws = itemTotalValue != null && item.partial != null ? itemTotalValue - item.partial : null;
          row.months[mIdx] = {
            label: md.label,
            consumption: itemConsumption,
            totalUnit: itemTotalValue,
            partial: item.partial,
            waterSewage: ws,
            prevReading: leituraAnteriorDaUnidade(item),
            medidores: variosMedidores(item),
            currReading: item.lastReading?.reading ?? null,
            ...(deriveReadingSchedule(item, md.dealershipReading, md.month, md.year) as any),
            photoUrl: item.lastReading?.urlCover ? sanitizeImageUrl(item.lastReading.urlCover) : null,
            tarifa: (md.dealershipReading?.coeficiente || '').trim() || null,
          };
        }
      });
    });

    // Calcula estatísticas
    map.forEach(row => {
      const vals = row.months.map(m => m.consumption).filter(v => v != null) as number[];
      if (vals.length > 0) {
        row.avgConsumption = vals.reduce((a, b) => a + b, 0) / vals.length;
        row.maxConsumption = Math.max(...vals);
        row.minConsumption = Math.min(...vals);
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      const bComp = a.blockName.localeCompare(b.blockName);
      if (bComp !== 0) return bComp;
      return a.aptName.localeCompare(b.aptName, undefined, { numeric: true });
    });
  }, [allLoaded, monthsData]);

  // Filtro por texto + bloco + apartamento
  const filteredRows = useMemo(() => {
    let rows = aptRows;
    // Filtro por bloco selecionado
    if (selectedBlockObj?.name) {
      const bName = selectedBlockObj.name.toLowerCase();
      rows = rows.filter(r => r.blockName.toLowerCase() === bName);
    }
    // Filtro por apartamento selecionado via combobox
    if (selectedAptObj?.name) {
      const aName = selectedAptObj.name.toLowerCase();
      rows = rows.filter(r => r.aptName.toLowerCase() === aName);
    }
    // Filtro por texto livre
    if (searchText.trim()) {
      const q = searchText.toLowerCase();
      rows = rows.filter(r =>
        r.aptName.toLowerCase().includes(q) ||
        r.blockName.toLowerCase().includes(q) ||
        `bloco ${r.blockName}`.toLowerCase().includes(q) ||
        `apto ${r.aptName}`.toLowerCase().includes(q)
      );
    }
    return rows;
  }, [aptRows, searchText, selectedBlockObj, selectedAptObj]);

  // ── Dados para gráfico — recalculado dinamicamente sobre filteredRows ─────────
  // Nota: chartData depende de filteredRows (pós-filtro), não de monthsData bruto
  const chartData = useMemo(() => {
    if (!allLoaded || filteredRows.length === 0) return [];
    return monthsData.map((md, mIdx) => {
      // Pega apenas os valores das unidades que passaram pelo filtro
      const vals = filteredRows
        .map(row => row.months[mIdx]?.consumption)
        .filter(v => v != null) as number[];
      const avg = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      const total = vals.reduce((a, b) => a + b, 0);
      return {
        label: md.label,
        média: parseFloat(avg.toFixed(3)),
        total: parseFloat(total.toFixed(3)),
        unidades: vals.length,
      };
    });
  }, [allLoaded, monthsData, filteredRows]);

  const complexDisplayName = selectedComplexObj?.socialName || selectedComplexObj?.aliasName || '';

  // ── Para morador: dados da sua unidade ──────────────────────────────────────
  // Cada mês tem: foto, leituras, consumo, valores
  const moradorRow = useMemo(() => {
    if (!isMorador || aptRows.length === 0) return null;
    return aptRows[0]; // morador sempre tem 1 unidade
  }, [isMorador, aptRows]);

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <>
      {/* Página landscape A4 para impressão do levantamento */}
      <style>{`@media print { @page { size: A4 landscape; margin: 8mm; } }`}</style>
    <div className="flex flex-col gap-6 p-4 md:p-6 print:p-2">

      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className={`${utilityConfig.bg} p-2 rounded-lg print:hidden`}>
            <TrendingUp className={`w-5 h-5 ${utilityConfig.color}`} />
          </div>
          <div>
            <h1 className="text-xl font-bold">Levantamento de Consumo</h1>
            <p className="text-sm text-muted-foreground">
              {isMorador ? 'Histórico de leituras da sua unidade' : 'Comparativo por período — consumo, leituras e valores'}
            </p>
            {selectedComplexId && (
              <p className={`mt-1 inline-flex max-w-full items-center gap-1.5 rounded-full border ${utilityConfig.border} ${utilityConfig.bg} px-2.5 py-1 text-xs font-medium ${utilityConfig.mid}`}>
                <Tag className={`w-3.5 h-3.5 shrink-0 ${utilityConfig.softIcon}`} />
                <span className="shrink-0">Tarifa:</span>
                <span className="min-w-0 truncate font-semibold">
                  {isAnyLoading
                    ? 'carregando…'
                    : tarifasDoPeriodo.length
                      ? tarifasDoPeriodo.join(' · ')
                      : 'não informada'}
                </span>
              </p>
            )}
          </div>
        </div>
        {allLoaded && (isMorador ? moradorRow : filteredRows.length > 0) && (
          <Button variant="outline" size="sm" className="print:hidden" onClick={() => window.print()}>
            <Printer className="w-4 h-4 mr-2" />
            Imprimir / Exportar
          </Button>
        )}
      </div>

      <Separator className="print:hidden" />

      {/* Filtros */}
      <div className="print:hidden flex flex-col sm:flex-row gap-4 flex-wrap items-end">

        {/* Período De */}
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">De</label>
          <Select value={fromMonth.value} onValueChange={v => {
            const o = ALL_MONTHS.find(m => m.value === v);
            if (o) setFromMonth(o);
          }}>
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ALL_MONTHS.map(o => (
                <SelectItem key={o.value} value={o.value}>{o.labelFull}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Período Até */}
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Até</label>
          <Select value={toMonth.value} onValueChange={v => {
            const o = ALL_MONTHS.find(m => m.value === v);
            if (o) setToMonth(o);
          }}>
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ALL_MONTHS.map(o => (
                <SelectItem key={o.value} value={o.value}>{o.labelFull}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Badge meses selecionados */}
        {selectedMonths.length > 0 && (
          <Badge variant="secondary" className="h-9 px-3 text-sm">
            <Calendar className="w-3.5 h-3.5 mr-1.5" />
            {selectedMonths.length} {selectedMonths.length === 1 ? 'mês' : 'meses'}
          </Badge>
        )}

        {/* Tipo de utilidade — água fria/água quente/gás/energia, com cores distintas */}
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Tipo</label>
          <div className="flex flex-wrap gap-1.5">
            {UTILITY_KEYS.map(key => {
              const opt = UTILITY_OPTIONS[key];
              const Icon = opt.icon;
              const active = selectedUtility === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedUtility(key)}
                  className={`flex items-center gap-1.5 h-9 px-3 rounded-md border text-sm font-medium transition-colors ${
                    active ? opt.solid : opt.inactive
                  }`}
                  title={opt.label}
                >
                  <Icon className="w-4 h-4" />
                  <span className="hidden sm:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Condomínio — card visível desde a abertura da tela */}
        <div className="flex flex-col gap-1 min-w-[220px]">
          <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Condomínio</label>
          {ctxLoading ? (
            <div className="flex items-center gap-2 h-10 px-3 border rounded-md bg-muted/60 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Carregando condomínios...</span>
            </div>
          ) : (
          <div className="flex flex-col gap-1">
            {isMorador && userComplexes.length <= 1 ? (
              <div className="flex items-center gap-2 h-10 px-3 border rounded-md bg-muted text-sm min-w-[200px]">
                <Building2 className="w-4 h-4 text-muted-foreground" />
                <span>{complexDisplayName || 'Carregando...'}</span>
              </div>
            ) : isMorador && userComplexes.length > 1 ? (
              <div className="flex gap-2 flex-wrap">
                {userComplexes.map((cx: any) => (
                  <Button key={cx.id} variant={selectedComplexId === cx.id ? 'default' : 'outline'} size="sm"
                    onClick={() => { setSelectedComplexId(cx.id); setSelectedComplexObj(cx); }}>
                    <Building2 className="w-3.5 h-3.5 mr-1.5" />
                    {cx.socialName || cx.aliasName}
                  </Button>
                ))}
              </div>
            ) : (
              <SelectComplex setSelectedComplex={(cx: any) => { setSelectedComplexId(cx?.id); setSelectedComplexObj(cx ?? null); }} complex={selectedComplexObj} autoSelectSingle={false} />
            )}
          </div>
          )}
        </div>

        {/* Filtro por Bloco — só para não moradores com condomínio selecionado */}
        {!isMorador && selectedComplexId && (
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Bloco</label>
            <BlocksCombobox
              complexId={selectedComplexId}
              block={selectedBlockObj}
              setSelectedBlock={(blk: any) => {
                setSelectedBlockId(blk?.id);
                setSelectedBlockObj(blk ?? null);
              }}
            />
          </div>
        )}

        {/* Filtro por Apartamento — só quando bloco selecionado */}
        {!isMorador && selectedBlockId && (
          <div className="flex flex-col gap-1 min-w-[180px]">
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Apartamento</label>
            <SelectApartment
              blockId={selectedBlockId}
              apartment={selectedAptObj}
              setSelectedApartment={(apt) => setSelectedAptObj(apt ?? null)}
            />
          </div>
        )}

        {/* Busca livre — só para não moradores */}
        {!isMorador && allLoaded && aptRows.length > 0 && (
          <div className="flex flex-col gap-1 flex-1 min-w-[200px]">
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Busca rápida</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
              <Input value={searchText} onChange={e => setSearchText(e.target.value)}
                placeholder="Bloco ou apartamento..." className="pl-9 pr-9" />
              {searchText && (
                <button onClick={() => setSearchText('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Badge de filtros ativos */}
        {!isMorador && (selectedBlockObj || selectedAptObj || searchText) && (
          <div className="flex flex-col gap-1 justify-end">
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide invisible">&#8203;</label>
            <Button
              variant="ghost"
              size="sm"
              className="text-xs text-muted-foreground hover:text-foreground"
              onClick={() => { setSelectedBlockId(undefined); setSelectedBlockObj(null); setSelectedAptObj(null); setSearchText(''); }}
            >
              <X className="w-3.5 h-3.5 mr-1" />
              Limpar filtros
            </Button>
          </div>
        )}
      </div>

      {/* Alert: selecione condomínio */}
      {!selectedComplexId && !ctxLoading && (
        <Alert className="print:hidden">
          <Info className="w-4 h-4" />
          <AlertDescription>Selecione um condomínio e o período para iniciar o levantamento.</AlertDescription>
        </Alert>
      )}

      {/* Loading */}
      {isAnyLoading && (
        <div className="flex flex-col items-center justify-center py-16 gap-3 print:hidden">
          <Loader2 className={`w-8 h-8 animate-spin ${utilityConfig.softIcon}`} />
          <p className="text-muted-foreground">
            Carregando {monthsData.filter(m => m.loading).length} {monthsData.filter(m => m.loading).length === 1 ? 'mês' : 'meses'}...
          </p>
          <div className="flex gap-1.5 flex-wrap justify-center max-w-sm">
            {monthsData.map(m => (
              <Badge key={m.label} variant={m.loading ? 'secondary' : 'default'} className="text-xs">
                {m.loading ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
                {m.label}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {/* Falha na busca — sem isto a tela dizia "nenhum dado encontrado" */}
      {allLoaded && erroBusca && (
        <Alert variant="destructive" className="print:hidden">
          <Info className="w-4 h-4" />
          <AlertDescription>Não foi possível carregar o levantamento. Tente novamente em instantes.</AlertDescription>
        </Alert>
      )}

      {/* Resultado vazio */}
      {allLoaded && !erroBusca && aptRows.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-muted-foreground print:hidden">
          <utilityConfig.icon className="w-12 h-12 mb-3 opacity-30" />
          <p className="font-medium">Nenhum dado de {utilityConfig.label.toLowerCase()} encontrado</p>
          <p className="text-sm mt-1">Não há leituras de {utilityConfig.label.toLowerCase()} no período selecionado para este condomínio.</p>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
          VISTA DO MORADOR: fotos em destaque, uma por mês
          ═══════════════════════════════════════════════════════════════════════ */}
      {allLoaded && isMorador && moradorRow && (
        <>
          {/* Cabeçalho print */}
          <div className="hidden print:block mb-4">
            <h2 className="text-lg font-bold">{complexDisplayName}</h2>
            <p className="text-sm text-gray-600">
              Bl. {moradorRow.blockName} — Ap. {moradorRow.aptName} — {selectedMonths[0]?.labelFull} a {selectedMonths[selectedMonths.length - 1]?.labelFull}
            </p>
            <p className="text-xs text-gray-600 font-medium">
              Tarifa: {tarifasDoPeriodo.length ? tarifasDoPeriodo.join(' · ') : 'não informada'}
            </p>
            <p className="text-xs text-gray-400">Gerado em {format(new Date(), "dd/MM/yyyy 'às' HH:mm")}</p>
          </div>

          {/* Identificação da unidade */}
          <div className={`flex items-center gap-3 ${utilityConfig.bg} border ${utilityConfig.border} rounded-xl px-4 py-3 print:hidden`}>
            <div className={`${utilityConfig.header} rounded-lg p-2`}>
              <Building2 className="w-4 h-4 text-white" />
            </div>
            <div>
              <p className={`font-bold ${utilityConfig.strong} text-sm`}>
                {complexDisplayName} — Bl. {moradorRow.blockName} / Ap. {moradorRow.aptName}
              </p>
              <p className={`text-xs ${utilityConfig.mid}`}>
                {selectedMonths.length} {selectedMonths.length === 1 ? 'mês selecionado' : 'meses selecionados'} · Média {moradorRow.avgConsumption.toFixed(2)} {utilityConfig.unit}/mês
              </p>
            </div>
          </div>

          {/* ── Cards de foto por mês ────────────────────────────────── */}
          <div>
            <h3 className="font-semibold text-sm mb-3 flex items-center gap-2 print:text-base">
              <Camera className={`w-4 h-4 ${utilityConfig.softIcon} print:hidden`} />
              Fotos do Medidor por Mês
            </h3>
            <div className="mb-3 flex items-start gap-2 rounded-md bg-blue-50 border border-blue-100 px-3 py-2 print:hidden">
              <Info className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
              <p className="text-[11px] leading-tight text-blue-700">
                As imagens dos medidores passam por processamento automatizado de aprimoramento óptico
                para garantir a leitura mais precisa possível. Pequenas diferenças visuais — como linhas,
                manchas ou variações de tonalidade — são artefatos naturais deste processo e não
                representam alteração dos valores registrados.
              </p>
            </div>
            {/* Grid: 1 col mobile, 2 col sm, 3 col md, 4 col lg */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 morador-cards-grid">
              {moradorRow.months.map((m, mi) => (
                <MeterPhotoCard
                  key={mi}
                  photoUrl={m.photoUrl}
                  label={m.label}
                  currReading={m.currReading}
                  prevReading={m.prevReading}
                  consumption={m.consumption}
                  totalUnit={m.totalUnit}
                  partial={m.partial}
                  waterSewage={m.waterSewage}
                  periodStart={m.periodStart}
                  periodEnd={m.periodEnd}
                  nextReadingDate={m.nextReadingDate}
                  unit={utilityConfig.unit}
                  tarifa={m.tarifa}
                  medidores={m.medidores}
                  valueLabel={UTILITY_VALUE_LABELS[selectedUtility]}
                  accent={utilityConfig}
                />
              ))}
            </div>
          </div>

          {/* ── Gráfico de evolução da unidade ──────────────────────── */}
          <div className="bg-white border rounded-xl p-4 print:border-gray-400">
            <h3 className="font-semibold text-sm mb-3 flex items-center gap-2">
              <TrendingUp className={`w-4 h-4 ${utilityConfig.softIcon}`} />
              Evolução do Consumo — {complexDisplayName} Bl.{moradorRow.blockName} Ap.{moradorRow.aptName}
            </h3>
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={moradorRow.months.map(m => ({ label: m.label, consumo: m.consumption ?? 0 }))}
                margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} unit={` ${utilityConfig.unit}`} width={60} />
                <Tooltip formatter={(val: any) => [`${val} ${utilityConfig.unit}`, 'Consumo']} labelStyle={{ fontWeight: 'bold' }} />
                <ReferenceLine
                  y={moradorRow.avgConsumption}
                  stroke="#94a3b8" strokeDasharray="4 4"
                  label={{ value: 'Média', position: 'right', fontSize: 10, fill: '#94a3b8' }}
                />
                <Line type="monotone" dataKey="consumo" stroke={utilityConfig.hex} strokeWidth={2.5} dot={{ r: 4 }} activeDot={{ r: 6 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Footer print */}
          <div className="hidden print:block text-xs text-gray-400 text-center mt-4">
            AcquaX Control — Levantamento — {complexDisplayName} Bl.{moradorRow.blockName} Ap.{moradorRow.aptName} — Tarifa: {tarifasDoPeriodo.length ? tarifasDoPeriodo.join(' · ') : 'não informada'} — Gerado em {format(new Date(), "dd/MM/yyyy 'às' HH:mm")}
          </div>
        </>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
          VISTA DE ADMIN/SÍNDICO: tabela comparativa de todas as unidades
          ═══════════════════════════════════════════════════════════════════════ */}
      {allLoaded && !isMorador && aptRows.length > 0 && (
        <>
          {/* ── Cabeçalho do relatório (visível no print) ── */}
          <div className="hidden print:block mb-4">
            <h2 className="text-lg font-bold">{complexDisplayName}</h2>
            <p className="text-sm text-gray-600">
              Levantamento de Consumo — {selectedMonths[0]?.labelFull} a {selectedMonths[selectedMonths.length - 1]?.labelFull}
            </p>
            <p className="text-xs text-gray-400">Gerado em {format(new Date(), "dd/MM/yyyy 'às' HH:mm")}</p>
          </div>

          {/* ── KPIs gerais — dinâmicos conforme filtro ─────────────────── */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 print:grid-cols-4">
            {[
              {
                label: 'Unidades',
                value: `${filteredRows.length}${filteredRows.length !== aptRows.length ? ` / ${aptRows.length}` : ''}`,
                icon: Building2, color: 'text-gray-600', bg: 'bg-gray-50',
              },
              { label: 'Meses', value: selectedMonths.length.toString(), icon: Calendar, color: 'text-gray-600', bg: 'bg-gray-50' },
              {
                label: 'Consumo Médio/Mês',
                value: `${(chartData.reduce((a, b) => a + b.média, 0) / (chartData.length || 1)).toFixed(2)} ${utilityConfig.unit}`,
                icon: utilityConfig.icon, color: utilityConfig.color, bg: utilityConfig.bg,
              },
              {
                label: 'Consumo Total',
                value: `${chartData.reduce((a, b) => a + b.total, 0).toFixed(2)} ${utilityConfig.unit}`,
                icon: TrendingUp, color: 'text-gray-600', bg: 'bg-gray-50',
              },
            ].map(kpi => (
              <div key={kpi.label} className={`${kpi.bg} rounded-xl p-3 flex flex-col gap-1`}>
                <div className="flex items-center gap-1.5">
                  <kpi.icon className={`w-4 h-4 ${kpi.color}`} />
                  <span className="text-xs text-gray-500">{kpi.label}</span>
                </div>
                <span className={`font-bold text-lg ${kpi.color}`}>{kpi.value}</span>
              </div>
            ))}
          </div>

          {/* ── Gráfico consumo médio por mês — dinâmico conforme filtro ── */}
          <div className="bg-white border rounded-xl p-4 print:border-gray-400">
            <h3 className="font-semibold text-sm mb-3 flex items-center gap-2">
              <TrendingUp className={`w-4 h-4 ${utilityConfig.softIcon}`} />
              Evolução do Consumo Médio por Mês ({utilityConfig.unit})
              {(selectedBlockObj || selectedAptObj) && (
                <span className="text-xs text-muted-foreground font-normal ml-1">
                  — {selectedAptObj ? `Bl.${selectedBlockObj?.name} Ap.${selectedAptObj?.name}` : `Bloco ${selectedBlockObj?.name}`}
                </span>
              )}
            </h3>
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={chartData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} unit={` ${utilityConfig.unit}`} width={60} />
                <Tooltip
                  formatter={(val: any) => [`${val} ${utilityConfig.unit}`, 'Consumo médio']}
                  labelStyle={{ fontWeight: 'bold' }}
                />
                <ReferenceLine
                  y={chartData.reduce((a, b) => a + b.média, 0) / (chartData.length || 1)}
                  stroke="#94a3b8" strokeDasharray="4 4"
                  label={{ value: 'Média', position: 'right', fontSize: 10, fill: '#94a3b8' }}
                />
                <Line type="monotone" dataKey="média" stroke={utilityConfig.hex} strokeWidth={2.5} dot={{ r: 4 }} activeDot={{ r: 6 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* ── Filipeta inline: cards por mês quando uma única unidade está selecionada ── */}
          {selectedBlockObj && selectedAptObj && filteredRows.length === 1 && (() => {
            const singleRow = filteredRows[0];
            return (
              <div>
                <div className={`flex items-center gap-3 ${utilityConfig.bg} border ${utilityConfig.border} rounded-xl px-4 py-3 mb-3`}>
                  <div className={`${utilityConfig.header} rounded-lg p-2`}>
                    <Building2 className="w-4 h-4 text-white" />
                  </div>
                  <div>
                    <p className={`font-bold ${utilityConfig.strong} text-sm`}>
                      {complexDisplayName} — Bl. {singleRow.blockName} / Ap. {singleRow.aptName}
                    </p>
                    <p className={`text-xs ${utilityConfig.mid}`}>
                      {selectedMonths.length} {selectedMonths.length === 1 ? 'mês selecionado' : 'meses selecionados'} · Média {singleRow.avgConsumption.toFixed(2)} {utilityConfig.unit}/mês
                    </p>
                  </div>
                </div>
                <h3 className="font-semibold text-sm mb-3 flex items-center gap-2">
                  <Camera className={`w-4 h-4 ${utilityConfig.softIcon}`} />
                  Fotos do Medidor por Mês — Bl. {singleRow.blockName} / Ap. {singleRow.aptName}
                </h3>
                <div className="mb-3 flex items-start gap-2 rounded-md bg-blue-50 border border-blue-100 px-3 py-2 print:hidden">
                  <Info className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                  <p className="text-[11px] leading-tight text-blue-700">
                    As imagens dos medidores passam por processamento automatizado de aprimoramento óptico
                    para garantir a leitura mais precisa possível. Pequenas diferenças visuais — como linhas,
                    manchas ou variações de tonalidade — são artefatos naturais deste processo e não
                    representam alteração dos valores registrados.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                  {singleRow.months.map((m, mi) => (
                    <MeterPhotoCard
                      key={mi}
                      photoUrl={m.photoUrl}
                      label={m.label}
                      currReading={m.currReading}
                      prevReading={m.prevReading}
                      consumption={m.consumption}
                      totalUnit={m.totalUnit}
                      partial={m.partial}
                      waterSewage={m.waterSewage}
                      periodStart={m.periodStart}
                      periodEnd={m.periodEnd}
                      nextReadingDate={m.nextReadingDate}
                      unit={utilityConfig.unit}
                      tarifa={m.tarifa}
                      medidores={m.medidores}
                      valueLabel={UTILITY_VALUE_LABELS[selectedUtility]}
                      accent={utilityConfig}
                    />
                  ))}
                </div>
              </div>
            );
          })()}

          {/* ── Tabela por unidade ──────────────────────────────────────── */}
          <div className="bg-white border rounded-xl overflow-hidden print:border-gray-400">
            <div className="px-4 py-3 border-b bg-gray-50 flex items-center justify-between">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                <Building2 className="w-4 h-4 text-blue-500" />
                Detalhamento por Unidade
                {searchText && <span className="text-xs text-muted-foreground">({filteredRows.length} de {aptRows.length})</span>}
              </h3>
            </div>

            {/* Tabela scroll horizontal */}
            <div className="overflow-x-auto levantamento-table-wrapper levantamento-detail-container">
              <table className="w-full text-xs levantamento-detail-table">
                <thead>
                  <tr className="bg-gray-50 border-b">
                    <th className="sticky left-0 bg-gray-50 px-3 py-2.5 text-left font-semibold text-gray-700 whitespace-nowrap z-10 min-w-[130px] print:static print:min-w-0">
                      Unidade
                    </th>
                    {monthsData.map(m => (
                      <th key={m.label} className="px-3 py-2.5 text-center font-semibold text-gray-700 whitespace-nowrap min-w-[110px] border-l">
                        <span className="block">{m.label}</span>
                        <span className={`block text-[10px] font-normal ${utilityConfig.mid}`}>
                          Tarifa {m.dealershipReading?.coeficiente?.trim() || '—'}
                        </span>
                      </th>
                    ))}
                    <th className={`px-3 py-2.5 text-center font-semibold whitespace-nowrap min-w-[90px] border-l ${utilityConfig.bg} ${utilityConfig.mid}`}>
                      Média {utilityConfig.unit}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row, ri) => {
                    const isExpanded = expandedApt === row.apartmentId;
                    return (
                      <React.Fragment key={row.apartmentId}>
                        {/* Linha principal: consumo */}
                        <tr
                          className={`border-b cursor-pointer transition-colors ${ri % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'} hover:bg-blue-50/40`}
                          onClick={() => setExpandedApt(isExpanded ? null : row.apartmentId)}
                        >
                          <td className={`sticky left-0 z-10 px-3 py-2.5 font-medium text-gray-800 whitespace-nowrap print:static print:whitespace-normal ${ri % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'} hover:bg-blue-50/40`}>
                            <div className="flex items-center gap-1.5">
                              {isExpanded
                                ? <ChevronUp className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                : <ChevronDown className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                              }
                              <span className="text-gray-500">Bl.{row.blockName}</span>
                              <span>Ap.{row.aptName}</span>
                            </div>
                          </td>
                          {row.months.map((m, mi) => {
                            const prev = mi > 0 ? row.months[mi - 1].consumption : null;
                            return (
                              <td key={mi} className="px-3 py-2.5 text-center border-l">
                                <div className="flex flex-col items-center gap-0.5">
                                  <div className="flex items-center gap-1">
                                    <TrendIcon current={m.consumption} previous={prev} />
                                    <span className={`font-semibold ${m.consumption != null ? 'text-gray-800' : 'text-gray-300'}`}>
                                      {fmt(m.consumption)}
                                    </span>
                                  </div>
                                  <span className="text-gray-400 text-[10px]">{utilityConfig.unit}</span>
                                </div>
                              </td>
                            );
                          })}
                          <td className={`px-3 py-2.5 text-center border-l levantamento-avg-cell ${utilityConfig.bg}`}
                            style={{ '--lev-avg-bg': utilityConfig.softHex } as React.CSSProperties}>
                            <span className={`font-bold ${utilityConfig.mid}`}>{row.avgConsumption.toFixed(2)}</span>
                            <div className={`text-[10px] ${utilityConfig.softText}`}>{utilityConfig.unit}/mês</div>
                          </td>
                        </tr>

                        {/* Linha expandida: detalhes completos */}
                        {isExpanded && (
                          <tr className="border-b bg-blue-50/30 levantamento-expanded-row">
                            <td colSpan={monthsData.length + 2} className="px-3 py-3">
                              <div className="overflow-x-auto">
                                <table className="w-full text-xs border-collapse">
                                  <thead>
                                    <tr className="text-gray-500">
                                      <td className="pr-3 pb-1 font-semibold whitespace-nowrap">Detalhe</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 pb-1 text-center font-semibold whitespace-nowrap text-blue-600">{m.label}</td>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-gray-100">
                                    {/* Foto */}
                                    <tr>
                                      <td className="pr-3 py-2 text-gray-500 whitespace-nowrap align-top">Foto</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-2 text-center align-top">
                                          {m.medidores
                                            ? <div className="flex flex-wrap justify-center gap-2">
                                                {m.medidores.map((md, i) => md.urlCover
                                                  ? <MeterPhoto key={i} url={sanitizeImageUrl(md.urlCover)} alt={`Medidor ${md.nome ?? i + 1}`} monthLabel={md.nome ?? `Medidor ${i + 1}`} />
                                                  : null)}
                                              </div>
                                            : m.photoUrl
                                            ? <div className="flex justify-center">
                                                <MeterPhoto url={m.photoUrl} alt={`Medidor ${m.label}`} monthLabel={m.label} />
                                              </div>
                                            : <span className="text-gray-300 text-xs">—</span>}
                                        </td>
                                      ))}
                                    </tr>
                                    {/* Leitura anterior */}
                                    <tr>
                                      <td className="pr-3 py-1.5 text-gray-500 whitespace-nowrap">Leit. Anterior</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-1.5 text-center text-gray-700">{m.medidores
                                          ? m.medidores.map((md, i) => <div key={i} className="whitespace-nowrap">{md.nome}: {fmt(md.leituraAnterior)}</div>)
                                          : <>{fmt(m.prevReading)} {utilityConfig.unit}</>}</td>
                                      ))}
                                    </tr>
                                    {/* Leitura atual */}
                                    <tr>
                                      <td className="pr-3 py-1.5 text-gray-500 whitespace-nowrap">Leit. Atual</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-1.5 text-center font-semibold text-blue-700">{m.medidores
                                          ? m.medidores.map((md, i) => <div key={i} className="whitespace-nowrap">{md.nome}: {fmt(md.leituraAtual)}</div>)
                                          : <>{fmt(m.currReading)} {utilityConfig.unit}</>}</td>
                                      ))}
                                    </tr>
                                    {/* Período de leitura */}
                                    <tr>
                                      <td className="pr-3 py-1.5 text-gray-500 whitespace-nowrap">Período de leitura</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-1.5 text-center text-gray-700 whitespace-nowrap">
                                          {formatAppDate(m.periodStart)} a {formatAppDate(m.periodEnd)}
                                        </td>
                                      ))}
                                    </tr>
                                    {/* Próxima leitura prevista */}
                                    <tr>
                                      <td className="pr-3 py-1.5 text-gray-500 whitespace-nowrap">Próxima leitura</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-1.5 text-center font-medium text-blue-700 whitespace-nowrap">{formatAppDate(m.nextReadingDate)}</td>
                                      ))}
                                    </tr>
                                    {/* Consumo */}
                                    <tr>
                                      <td className="pr-3 py-1.5 text-gray-500 whitespace-nowrap">Consumo</td>
                                      {row.months.map((m, mi) => {
                                        const prev = mi > 0 ? row.months[mi - 1].consumption : null;
                                        const diff = m.consumption != null && prev != null ? m.consumption - prev : null;
                                        return (
                                          <td key={mi} className="px-3 py-1.5 text-center">
                                            <span className={`font-bold ${utilityConfig.mid}`}>{fmt(m.consumption)} {utilityConfig.unit}</span>
                                            {diff != null && (
                                              <div className={`text-[10px] ${diff > 0.01 ? 'text-red-500' : diff < -0.01 ? 'text-green-500' : 'text-gray-400'}`}>
                                                {diff > 0 ? '+' : ''}{diff.toFixed(3)}
                                              </div>
                                            )}
                                          </td>
                                        );
                                      })}
                                    </tr>
                                    {/* Água/Esgoto (ou equivalente do tipo selecionado) */}
                                    <tr>
                                      <td className="pr-3 py-1.5 text-gray-500 whitespace-nowrap">{UTILITY_VALUE_LABELS[selectedUtility]}</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-1.5 text-center text-gray-700">{fmtBRL(m.waterSewage)}</td>
                                      ))}
                                    </tr>
                                    {/* Área Comum */}
                                    <tr>
                                      <td className="pr-3 py-1.5 text-gray-500 whitespace-nowrap">Área Comum</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-1.5 text-center text-gray-700">{fmtBRL(m.partial)}</td>
                                      ))}
                                    </tr>
                                    {/* Total a Pagar */}
                                    <tr>
                                      <td className="pr-3 py-1.5 font-bold text-gray-700 whitespace-nowrap">Total a Pagar</td>
                                      {row.months.map((m, mi) => (
                                        <td key={mi} className="px-3 py-1.5 text-center font-bold text-blue-700">{fmtBRL(m.totalUnit)}</td>
                                      ))}
                                    </tr>
                                    {/* Mini gráfico linha */}
                                    <tr>
                                      <td className="pr-3 py-2 text-gray-500 whitespace-nowrap">Evolução</td>
                                      <td colSpan={row.months.length} className="px-3 py-2">
                                        <ResponsiveContainer width="100%" height={60}>
                                          <LineChart data={row.months.map(m => ({ label: m.label, consumo: m.consumption }))}>
                                            <XAxis dataKey="label" tick={{ fontSize: 9 }} />
                                            <YAxis hide />
                                            <Tooltip formatter={(v: any) => [`${v} ${utilityConfig.unit}`, '']} />
                                            <Line type="monotone" dataKey="consumo" stroke={utilityConfig.hex} strokeWidth={2} dot={{ r: 3 }} />
                                          </LineChart>
                                        </ResponsiveContainer>
                                      </td>
                                    </tr>
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Footer print */}
          <div className="hidden print:block text-xs text-gray-400 text-center mt-4">
            AcquaX Control — Levantamento de Consumo — {complexDisplayName} — Gerado em {format(new Date(), "dd/MM/yyyy 'às' HH:mm")}
          </div>
        </>
      )}
    </div>
    </>
  );
}
