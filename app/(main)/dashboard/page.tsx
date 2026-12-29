'use client';

import { UTILITY_LABELS, UTILITY_UNITS, type UtilityKey } from '@/lib/utility-types';
import {
  Building2, FileText, TrendingUp, Droplets, ChevronRight, Loader2, Eye,
  AlertTriangle, Ban, Receipt, CalendarCheck2, DoorClosed,
  GaugeCircle, Users, BarChart3, Home, Star,
  Activity, ArrowRight, LogIn, TrendingDown, CheckCircle2, Clock, X,
} from "lucide-react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { clearCachedPermissions } from '@/lib/permissions-cache';
import { useUserPreferences } from '@/hooks/useUserPreferences';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import SelectComplex from "@/components/ComboboxComplex";
import SelectBlock from "@/components/ComboboxBlock";
import SelectApartment from "@/components/ComboboxApartment";
import SelectMeter from "@/components/ComboboxMeter";
import { useUpdateUserPreferences } from '@/hooks/useUserPreferences';
import { Skeleton } from "@/components/ui/skeleton";
import { useUserContext } from "@/hooks/useUserContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useMeterReport, MeterReportItem } from "@/hooks/useMeterReport";
import { variosMedidores } from '@/lib/medidores-unidade';
import { useDealershipReadings } from '@/hooks/useDealershipReadings';
import { useComplexes } from '@/hooks/useComplexes';
import { format, subMonths } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, Legend,
} from 'recharts';

import ResidentMonitoringCard from '@/components/dashboard/ResidentMonitoringCard';
import AreaCommonAnnualDashboard from '@/components/dashboard/AreaCommonAnnualDashboard';
import OperationsHealthCard from '@/components/dashboard/OperationsHealthCard';
import { useRolePreview } from '@/contexts/RolePreviewContext';

// ─── helpers ─────────────────────────────────────────────────────────────────
const EMAIL_CATEGORY_LABEL: Record<string, string> = {
  filipeta: 'Filipeta',
  welcome: 'Boas-vindas',
  reset: 'Reset de senha',
  aviso: 'Aviso',
  insight: 'Gestão',
  teste: 'Teste',
  outro: 'Outro',
};

const MONTH_NAMES_SHORT = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];

function buildMonthOptions(count = 24) {
  return Array.from({ length: count }, (_, i) => {
    const d = subMonths(new Date(), i);
    return {
      value: `${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`,
      label: format(d, 'MMMM / yyyy', { locale: ptBR }),
      month: String(d.getMonth() + 1).padStart(2, '0'),
      year: String(d.getFullYear()),
      labelShort: format(d, 'MMM/yyyy', { locale: ptBR }),
    };
  });
}
const allMonthOptions = buildMonthOptions();

const formatCurrency = (v: number | null | undefined) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v ?? 0);

// ─── MonthSelect ──────────────────────────────────────────────────────────────
function MonthSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-48 h-8 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {allMonthOptions.map(o => (
          <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ─── FilipetaMiniCard ─────────────────────────────────────────────────────────
function FilipetaMiniCard({ report }: { report: MeterReportItem }) {
  const apt = report.apartment;
  const cx = apt?.block?.complex as any;
  const block = apt?.block as any;
  const monthLabel = report.monthRef
    ? format(new Date(Number(report.yearRef), Number(report.monthRef) - 1), 'MMM/yyyy', { locale: ptBR })
    : `${report.monthRef}/${report.yearRef}`;

  return (
    <Link href="/meter-report">
      <div className="border rounded-xl overflow-hidden hover:shadow-md transition-shadow cursor-pointer bg-background">
        {/* Header */}
        <div className="bg-blue-600 text-white px-3 py-1.5 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold truncate">{cx?.socialName || 'Condomínio'}</span>
          <Badge variant="secondary" className="text-[10px] bg-white/20 text-white border-0 shrink-0 whitespace-nowrap">{monthLabel}</Badge>
        </div>
        {/* Unit */}
        <div className="px-3 py-1.5 border-b text-xs text-muted-foreground flex gap-3 flex-wrap">
          <span>Bl. {block?.name}</span>
          <span>Apto {apt?.name}</span>
        </div>
        {/* Content */}
        <div className="flex gap-0">
          {/* Photo */}
          {report.lastReading?.urlCover ? (
            <div className="relative w-24 h-24 shrink-0 border-r">
              <Image src={report.lastReading.urlCover} alt="medidor" fill className="object-cover" sizes="96px" />
            </div>
          ) : (
            <div className="w-24 h-24 shrink-0 border-r bg-muted flex items-center justify-center">
              <Droplets className="w-6 h-6 text-muted-foreground" />
            </div>
          )}
          {/* Info */}
          <div className="flex-1 flex flex-col divide-y text-xs min-w-0">
            <div className="grid grid-cols-2 divide-x flex-1">
              <div className="px-2 py-2 text-center flex flex-col justify-center">
                <p className="text-muted-foreground text-[10px] mb-0.5">Consumo</p>
                <p className="font-bold text-teal-600 leading-tight">{report.consumption?.toFixed(2) ?? '—'}</p>
                <p className="text-muted-foreground text-[10px]">m³</p>
              </div>
              <div className="px-2 py-2 text-center flex flex-col justify-center">
                <p className="text-muted-foreground text-[10px] mb-0.5">Total</p>
                <p className="font-bold text-blue-600 leading-tight text-[11px]">{formatCurrency(report.totalUnit)}</p>
              </div>
            </div>
            <div className="px-2 py-1.5 text-center">
              <p className="text-muted-foreground text-[10px]">Leitura Atual</p>
              {variosMedidores(report)
                ? <p className="font-semibold text-[11px]">{variosMedidores(report)!.length} medidores</p>
                : <p className="font-semibold text-[11px]">{report.lastReading?.reading?.toFixed(3) ?? '—'} m³</p>}
            </div>
          </div>
        </div>
      </div>
    </Link>
  );
}

function FilipetaMiniSkeleton() {
  return (
    <div className="border rounded-xl overflow-hidden">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-5 w-1/2 m-2" />
      <div className="flex">
        <Skeleton className="w-20 h-20 shrink-0" />
        <div className="flex-1 p-2 space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </div>
    </div>
  );
}

// ─── AreaCommonIndividualGraph ────────────────────────────────────────────────
function AreaCommonIndividualGraph({ apartmentId, utilityType = 'water' }: { apartmentId: string; utilityType?: string }) {
  const currentYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState(String(currentYear));
  const [chartData, setChartData] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  // Guarda de corrida: descarta resposta de uma busca antiga (troca de tipo/ano).
  const buscaSeq = useRef(0);

  const yearOptions = useMemo(() =>
    Array.from({ length: 4 }, (_, i) => String(currentYear - i)),
  [currentYear]);

  useEffect(() => {
    if (!apartmentId) return;
    const seq = ++buscaSeq.current;
    setLoading(true);
    fetch(`/api/dashboard/annual-consumption?apartment_id=${apartmentId}&year=${selectedYear}&utility_type=${utilityType}`, {
      credentials: 'include',
    })
      .then(r => r.ok ? r.json() : { months: [] })
      .then(data => {
        if (seq !== buscaSeq.current) return;
        setChartData(data.months || []);
      })
      .catch(() => { if (seq === buscaSeq.current) setChartData([]); })
      .finally(() => { if (seq === buscaSeq.current) setLoading(false); });
  }, [apartmentId, selectedYear, utilityType]);

  const hasData = chartData.some(m => m.commonArea > 0);

  return (
    <Card className="w-full border-orange-200">
      <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-orange-600" />
          <CardTitle className="text-base font-semibold">Minha Área Comum — valor pago (R$)</CardTitle>
        </div>
        <Select value={selectedYear} onValueChange={setSelectedYear}>
          <SelectTrigger className="w-24 h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {yearOptions.map(y => (
              <SelectItem key={y} value={y} className="text-xs">{y}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center h-40">
            <Loader2 className="w-6 h-6 animate-spin text-orange-500" />
          </div>
        ) : !hasData ? (
          <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
            <TrendingUp className="w-10 h-10 mb-2 opacity-30" />
            <p className="text-sm">Sem dados de área comum em {selectedYear}</p>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={chartData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="month" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={v => `R$${v}`} width={55} />
              <Tooltip
                formatter={(value: number) => [`R$ ${value.toFixed(2)}`, 'Área Comum']}
                labelStyle={{ fontSize: 12 }}
                contentStyle={{ fontSize: 12 }}
              />
              <Bar dataKey="commonArea" fill="#f97316" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  );
}

// ─── ConsumoAnualGraph ────────────────────────────────────────────────────────
function ConsumoAnualGraph({ apartmentId, utilityType = 'water' }: { apartmentId: string; utilityType?: string }) {
  const currentYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState(String(currentYear));
  const [chartData, setChartData] = useState<{ month: string; consumption: number }[]>([]);
  const [loading, setLoading] = useState(false);
  const [totalAnual, setTotalAnual] = useState<number | null>(null);
  // Guarda de corrida: descarta resposta de uma busca antiga (troca de tipo/ano).
  const buscaSeq = useRef(0);

  const yearOptions = useMemo(() =>
    Array.from({ length: 4 }, (_, i) => String(currentYear - i)),
  [currentYear]);

  useEffect(() => {
    if (!apartmentId) return;
    const seq = ++buscaSeq.current;
    setLoading(true);

    fetch(`/api/dashboard/annual-consumption?apartment_id=${apartmentId}&year=${selectedYear}&utility_type=${utilityType}`, {
      credentials: 'include',
    })
      .then(r => r.ok ? r.json() : { months: [], totalAnual: 0 })
      .then(data => {
        if (seq !== buscaSeq.current) return;
        const monthsWithData = data.months.filter((m: any) => m.consumption > 0);
        setChartData(monthsWithData);
        setTotalAnual(data.totalAnual);
      })
      .catch(() => {
        if (seq !== buscaSeq.current) return;
        setChartData([]);
        setTotalAnual(0);
      })
      .finally(() => { if (seq === buscaSeq.current) setLoading(false); });
  }, [apartmentId, selectedYear, utilityType]);

  const maxVal = useMemo(() => Math.max(...chartData.map(d => d.consumption), 1), [chartData]);
  const peakMonth = useMemo(() =>
    chartData.length > 0 ? chartData.reduce((a, b) => a.consumption > b.consumption ? a : b) : null,
  [chartData]);

  return (
    <Card className="w-full">
      <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-blue-600" />
          <CardTitle className="text-base font-semibold">Consumo Anual — m³ por mês</CardTitle>
        </div>
        <Select value={selectedYear} onValueChange={setSelectedYear}>
          <SelectTrigger className="w-24 h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {yearOptions.map(y => (
              <SelectItem key={y} value={y} className="text-xs">{y}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center h-40">
            <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
          </div>
        ) : chartData.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
            <BarChart3 className="w-10 h-10 mb-2 opacity-30" />
            <p className="text-sm">Sem leituras registradas em {selectedYear}</p>
          </div>
        ) : (
          <>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={chartData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} unit=" m³" width={55} />
                <Tooltip
                  formatter={(value: number) => [`${value.toFixed(3)} m³`, 'Consumo']}
                  labelStyle={{ fontSize: 12 }}
                  contentStyle={{ fontSize: 12 }}
                />
                <Bar dataKey="consumption" radius={[4, 4, 0, 0]}>
                  {chartData.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={peakMonth && entry.month === peakMonth.month
                        ? '#f97316'
                        : entry.consumption < maxVal * 0.4
                          ? '#22d3ee'
                          : '#3b82f6'}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
            <div className="mt-3 flex items-center justify-between px-2 py-2 bg-muted/50 rounded-lg text-sm">
              <span className="text-muted-foreground">Total em {selectedYear}</span>
              <span className="font-bold text-teal-600">{totalAnual?.toFixed(3) ?? '—'} m³</span>
            </div>
            <div className="mt-2 flex gap-4 px-2 text-xs text-muted-foreground flex-wrap">
              {peakMonth && (
                <span className="flex items-center gap-1">
                  <span className="inline-block w-3 h-3 rounded-sm bg-orange-400"/>
                  {peakMonth.month} — maior consumo ({peakMonth.consumption.toFixed(3)} m³)
                </span>
              )}
              <span className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-sm bg-cyan-400"/>Baixo</span>
              <span className="flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-sm bg-blue-500"/>Normal</span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── MoradorDashboard ─────────────────────────────────────────────────────────
function MoradorDashboard({ router }: { router: ReturnType<typeof useRouter> }) {
  const { isPreviewing, effectiveContext: previewCtx } = useRolePreview();
  const { context: realCtx, loading: realLoading } = useUserContext();
  // Em preview mode, usa contexto simulado; senão usa o real
  const context = isPreviewing ? previewCtx : realCtx;
  const ctxLoading = isPreviewing ? false : realLoading;
  const apartments = context?.apartments ?? [];

  const [selectedMonthVal, setSelectedMonthVal] = useState(allMonthOptions[0].value);
  const selectedMonthOpt = useMemo(() => allMonthOptions.find(o => o.value === selectedMonthVal) || allMonthOptions[0], [selectedMonthVal]);

  const [selectedUtility, setSelectedUtility] = useState<UtilityKey>('water');

  const singleApartment = useMemo(() => {
    if (!context || apartments.length !== 1) return null;
    return apartments[0];
  }, [context, apartments.length]);

  const [selectedAptId, setSelectedAptId] = useState<string | null>(null);
  const activeAptId = useMemo(() => singleApartment?.id ?? selectedAptId ?? (apartments.length > 0 ? apartments[0].id : null), [singleApartment, selectedAptId, apartments]);

  // Buscar relatórios de consumo do morador para exibir dados mesmo sem GL IoT
  // Se tiver múltiplas unidades, buscamos os relatórios de todas elas para listar
  const { data: reportData, loading: reportLoading } = useMeterReport({
    month: selectedMonthOpt.month,
    year: selectedMonthOpt.year,
    apartmentId: apartments.length > 1 ? undefined : (activeAptId ?? undefined),
    utilityType: selectedUtility,
    enabled: !!(activeAptId || apartments.length > 0),
  });

  // Se tiver apenas uma unidade, pega o primeiro. Se tiver várias, filtra a ativa.
  const userReport = useMemo(() => {
    if (!reportData?.list) return null;
    if (apartments.length <= 1) return reportData.list[0] ?? null;
    return reportData.list.find(r => r.apartmentId === activeAptId) ?? reportData.list[0] ?? null;
  }, [reportData, apartments.length, activeAptId]);

  if (ctxLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Seletor de apartamento (apenas quando há mais de 1) */}
      {!singleApartment && apartments.length > 1 && (
        <div className="flex gap-2 flex-wrap">
          {apartments.map((apt: any) => {
            const block = apt.block as any;
            const cx = block?.complex;
            return (
              <Button
                key={apt.id}
                variant={selectedAptId === apt.id ? 'default' : 'outline'}
                size="sm"
                onClick={() => setSelectedAptId(apt.id)}
                className="flex items-center gap-1.5 text-xs"
              >
                <DoorClosed className="w-3.5 h-3.5" />
                {cx?.socialName ? `${cx.socialName} — ` : ''}Bl.{block?.name} Apto {apt.name}
              </Button>
            );
          })}
        </div>
      )}

      {apartments.length === 0 && (
        <div className="text-center py-8 text-muted-foreground text-sm">
          Nenhum apartamento vinculado à sua conta.
        </div>
      )}

      {/* Monitoramento em Tempo Real (GL) */}
      {activeAptId && (
        <>
          <ResidentMonitoringCard apartmentId={activeAptId} />

          {/* Seletor de Utilitário */}
          <div className="flex flex-wrap gap-2">
            <Button 
              variant={selectedUtility === 'water' ? 'default' : 'outline'} 
              size="sm" 
              onClick={() => setSelectedUtility('water')}
              className="gap-1.5 text-xs"
            >
              <Droplets className="w-3.5 h-3.5" /> {UTILITY_LABELS.water}
            </Button>
            <Button 
              variant={selectedUtility === 'hot_water' ? 'default' : 'outline'} 
              size="sm" 
              onClick={() => setSelectedUtility('hot_water')}
              className="gap-1.5 text-xs"
            >
              <Droplets className="w-3.5 h-3.5 text-red-500" /> {UTILITY_LABELS.hot_water}
            </Button>
            <Button 
              variant={selectedUtility === 'gas' ? 'default' : 'outline'} 
              size="sm" 
              onClick={() => setSelectedUtility('gas')}
              className="gap-1.5 text-xs"
            >
              <Activity className="w-3.5 h-3.5" /> Gás
            </Button>
            <Button 
              variant={selectedUtility === 'energy' ? 'default' : 'outline'} 
              size="sm" 
              onClick={() => setSelectedUtility('energy')}
              className="gap-1.5 text-xs"
            >
              <GaugeCircle className="w-3.5 h-3.5" /> Energia
            </Button>
          </div>

          {/* Card de Resumo de Consumo do Mês (Fallback / Garantia) */}
          <Card>
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <FileText className="w-5 h-5 text-teal-600" />
                Meu Consumo ({UTILITY_LABELS[selectedUtility]}) — {selectedMonthOpt.labelShort}
              </CardTitle>
              <MonthSelect value={selectedMonthVal} onChange={setSelectedMonthVal} />
            </CardHeader>
            <CardContent>
              {reportLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : userReport ? (
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4 p-4 rounded-xl bg-muted/40 border">
                  <div>
                    <p className="text-xs text-muted-foreground">Consumo</p>
                    <p className="text-xl font-bold text-teal-600 mt-0.5">
                      {userReport.consumption?.toFixed(2) ?? '0.00'} {UTILITY_UNITS[selectedUtility]}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Valor Individual</p>
                    <p className="text-xl font-bold text-blue-600 mt-0.5">{formatCurrency(userReport.partial)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Área Comum</p>
                    <p className="text-xl font-bold text-orange-600 mt-0.5">
                      {formatCurrency(Math.max(0, (userReport.totalUnit ?? 0) - (userReport.partial ?? 0)))}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Total Unidade</p>
                    <p className="text-xl font-bold text-blue-800 mt-0.5">{formatCurrency(userReport.totalUnit)}</p>
                  </div>
                  <div className="hidden md:block">
                    <p className="text-xs text-muted-foreground">Leitura Final</p>
                    {variosMedidores(userReport)
                      ? variosMedidores(userReport)!.map((m, i) => (
                          <p key={i} className="text-xs mt-1">
                            {m.nome ?? `Medidor ${i + 1}`}: <span className="font-semibold">{m.leituraAtual?.toFixed(3) ?? '—'}</span> {UTILITY_UNITS[selectedUtility]}
                          </p>
                        ))
                      : <p className="text-base font-semibold mt-1">
                          {userReport.lastReading?.reading?.toFixed(3) ?? '—'} {UTILITY_UNITS[selectedUtility]}
                        </p>}
                  </div>
                  <div className="flex items-center justify-end">
                    <Link href={`/apartment-report/${userReport.id}`}>
                      <Button size="sm" className="gap-1.5 text-xs">
                        Ver Filipeta Completa <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="text-center py-8 text-muted-foreground text-xs">
                  <Droplets className="w-8 h-8 mx-auto mb-2 opacity-30 text-teal-500" />
                  <p>Nenhum relatório de {UTILITY_LABELS[selectedUtility].toLowerCase()} fechado para {selectedMonthOpt.labelShort}.</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Gráfico de Consumo Anual para o Morador */}
          <ConsumoAnualGraph apartmentId={activeAptId} utilityType={selectedUtility} />
          
          {/* Dashboard de Área Comum Individual (Valor que a unidade pagou) */}
          <AreaCommonIndividualGraph apartmentId={activeAptId} utilityType={selectedUtility} />
        </>
      )}

      {!activeAptId && apartments.length > 1 && (
        <p className="text-xs text-muted-foreground text-center py-8">Selecione uma unidade acima para ver o monitoramento.</p>
      )}
    </div>
  );
}

// ─── SindicoDashboard ─────────────────────────────────────────────────────────
// Dashboard para Síndico e Administradora — exibe condomínios vinculados com
// 3 painéis: Filipetas, Resumo de Consumo, Conta da Concessionária

// ─── GLStatusCard ─────────────────────────────────────────────────────────────
// Só renderiza se o condomínio tiver medidores com GL (glId) vinculado.
// Caso contrário retorna null (não aparece nada).
function GLStatusCard({ complexId }: { complexId: string }) {
  const [status, setStatus] = useState<{ lastImport: string | null; daysSince: number | null; hasGL: boolean; loading: boolean }>({
    lastImport: null,
    daysSince: null,
    hasGL: false,
    loading: true,
  });

  useEffect(() => {
    if (!complexId) return;
    setStatus(s => ({ ...s, loading: true }));
    fetch(`/api/gl-status?complexId=${complexId}`, { credentials: 'include' })
      .then(r => r.json())
      .then(data => {
        setStatus({
          lastImport: data.lastImport ?? null,
          daysSince: data.daysSince ?? null,
          hasGL: data.hasGL ?? false,
          loading: false,
        });
      })
      .catch(() => setStatus({ lastImport: null, daysSince: null, hasGL: false, loading: false }));
  }, [complexId]);

  // Se carregou e não tem GL, não renderiza nada
  if (!status.loading && !status.hasGL) return null;

  if (status.loading) {
    return null; // não mostra skeleton para evitar flash em condomínios sem GL
  }

  const days = status.daysSince;
  const isStale = days !== null && days > 3;
  const isWarning = days !== null && days > 1 && days <= 3;
  const isOk = days !== null && days <= 1;

  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Activity className="w-4 h-4 text-blue-500" />
          Status das Leituras Automáticas
        </CardTitle>
      </CardHeader>
      <CardContent>
        {status.lastImport ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              {isOk && <CheckCircle2 className="w-5 h-5 text-green-500" />}
              {isWarning && <Clock className="w-5 h-5 text-amber-500" />}
              {isStale && <AlertTriangle className="w-5 h-5 text-red-500" />}
              <span className={`text-sm font-medium ${isOk ? 'text-green-600' : isWarning ? 'text-amber-600' : 'text-red-600'}`}>
                {isOk ? 'Atualizado' : isWarning ? `${days} dias sem nova leitura` : `${days} dias sem receber dados`}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Última leitura recebida: {status.lastImport}
            </p>
            {isStale && (
              <p className="text-xs text-amber-600 mt-1">
                Pode haver demora na importação automática. Se persistir, entre em contato com o suporte.
              </p>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-gray-400" />
            <span className="text-sm text-muted-foreground">Sem leituras automáticas registradas</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}


// ─── BlockComparisonCard ──────────────────────────────────────────────────────
function BlockComparisonCard({ complexId, month, year }: { complexId: string; month: string; year: string }) {
  const [data, setData] = useState<{ blocks: any[]; loading: boolean }>({ blocks: [], loading: true });

  useEffect(() => {
    if (!complexId) return;
    setData(s => ({ ...s, loading: true }));
    fetch(`/api/block-comparison?complexId=${complexId}&month=${month}&year=${year}`, { credentials: 'include' })
      .then(r => r.json())
      .then(d => setData({ blocks: d.blocks ?? [], loading: false }))
      .catch(() => setData({ blocks: [], loading: false }));
  }, [complexId, month, year]);

  if (data.loading) {
    return (
      <Card className="flex flex-col">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-blue-500" />
            Comparativo entre Blocos
          </CardTitle>
        </CardHeader>
        <CardContent><Skeleton className="h-24 w-full" /></CardContent>
      </Card>
    );
  }

  if (data.blocks.length === 0) {
    return (
      <Card className="flex flex-col">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-blue-500" />
            Comparativo entre Blocos
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground py-4 text-center">Sem dados para este período</p>
        </CardContent>
      </Card>
    );
  }

  const maxConsumption = Math.max(...data.blocks.map(b => b.totalConsumption));

  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-blue-500" />
          Comparativo entre Blocos
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {data.blocks.map((block) => (
          <div key={block.blockName} className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium">{block.blockName}</span>
              <span className="text-muted-foreground">
                {block.totalConsumption.toFixed(1)} m³ / {block.unitCount} un.
              </span>
            </div>
            <div className="h-2 bg-muted rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-500 rounded-full"
                style={{ width: `${(block.totalConsumption / maxConsumption) * 100}%` }}
              />
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SindicoDashboard() {
  const { isPreviewing, effectiveContext: previewCtx } = useRolePreview();
  const { context: realCtx, loading: realLoading } = useUserContext();
  const context = isPreviewing ? previewCtx : realCtx;
  const ctxLoading = isPreviewing ? false : realLoading;

  const complexes = useMemo(() => {
    if (!context) return [];
    const map = new Map<string, any>();
    context.complexes.forEach((c: any) => map.set(c.id, c));
    context.apartments.forEach((a: any) => {
      const cx = (a.block as any)?.complex;
      if (cx && !map.has(cx.id)) map.set(cx.id, cx);
    });
    return Array.from(map.values());
  }, [context]);

  const [selectedComplexIdx, setSelectedComplexIdx] = useState(0);
  const selectedComplex = complexes[selectedComplexIdx] ?? null;

  const [filipetaMonthVal, setFilipetaMonthVal] = useState(allMonthOptions[0].value);
  const [statsMonthVal, setStatsMonthVal]   = useState(allMonthOptions[0].value);
  const [billMonthVal, setBillMonthVal]     = useState(allMonthOptions[0].value);

  const filipetaMonthOpt = allMonthOptions.find(o => o.value === filipetaMonthVal)!;
  const statsMonthOpt    = allMonthOptions.find(o => o.value === statsMonthVal)!;
  const billMonthOpt     = allMonthOptions.find(o => o.value === billMonthVal)!;

  const { data: filipetaData, loading: loadingFilipetas } = useMeterReport({
    month: filipetaMonthOpt.month,
    year:  filipetaMonthOpt.year,
    complexId: selectedComplex?.id,
    utilityType: 'water', // Síndico vê água por padrão no resumo
    enabled: !!selectedComplex?.id,
  });

  const { data: statsData, loading: loadingStats } = useMeterReport({
    month: statsMonthOpt.month,
    year:  statsMonthOpt.year,
    complexId: selectedComplex?.id,
    utilityType: 'water',
    enabled: !!selectedComplex?.id,
  });

  const { dealershipReadings, loading: loadingBill } = useDealershipReadings({
    complexId: selectedComplex?.id ?? undefined,
    withDealership: true,
    withComplex: true,
    take: 100, // Aumentado para suportar mais tipos de utilitários
  });

  const billReading = useMemo(() => {
    if (!dealershipReadings?.length) return null;
    return dealershipReadings.find(
      dr => String(dr.monthRef).padStart(2, '0') === billMonthOpt.month && String(dr.yearRef) === billMonthOpt.year
    ) ?? null;
  }, [dealershipReadings, billMonthOpt]);

  const highConsumptionUnits = useMemo(() =>
    statsData?.list.filter(r => (r.consumption ?? 0) > 15) ?? [], [statsData]);
  const zeroConsumptionUnits = useMemo(() =>
    statsData?.list.filter(r => (r.consumption ?? 0) === 0) ?? [], [statsData]);
  const totalConsumption = useMemo(() =>
    filipetaData?.list.reduce((s, r) => s + (r.consumption ?? 0), 0) ?? null, [filipetaData]);
  const totalValue = useMemo(() =>
    filipetaData?.list.reduce((s, r) => s + (r.totalUnit ?? 0), 0) ?? null, [filipetaData]);

  if (ctxLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-48" />
        <div className="flex gap-2 flex-wrap">
          {[1,2,3].map(i => <Skeleton key={i} className="h-8 w-32" />)}
        </div>
      </div>
    );
  }

  return (
    <>
      {/* ── Condomínio selector ── */}
      {complexes.length > 0 ? (
        <section className="w-full space-y-3">
          <div className="flex items-center gap-2">
            <Building2 className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-semibold">Meus Condomínios</h2>
          </div>
          <div className="flex gap-2 flex-wrap">
            {complexes.map((cx, idx) => (
              <Button key={cx.id} variant={selectedComplexIdx === idx ? 'default' : 'outline'} size="sm"
                onClick={() => setSelectedComplexIdx(idx)} className="flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5" />{cx.socialName || cx.aliasName}
              </Button>
            ))}
          </div>
        </section>
      ) : (
        <section className="w-full py-12 flex flex-col items-center text-muted-foreground">
          <Building2 className="w-12 h-12 mb-3 opacity-30" />
          <p className="text-sm font-medium">Nenhum condomínio encontrado</p>
          <p className="text-xs mt-1">Sem condomínios vinculados à sua conta.</p>
        </section>
      )}

      {/* ── GL Status + Block Comparison ── */}
      {selectedComplex && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <GLStatusCard complexId={selectedComplex.id} />
          <BlockComparisonCard
            complexId={selectedComplex.id}
            month={statsMonthOpt.month}
            year={statsMonthOpt.year}
          />
        </div>
      )}

      {/* ── Three panels ── */}
      {selectedComplex && (
        <section className="w-full space-y-4">
          <div className="flex items-center gap-2 mb-1">
            <Building2 className="w-4 h-4 text-blue-600" />
            <span className="font-semibold">{selectedComplex.socialName || selectedComplex.aliasName}</span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">

            {/* Panel 1: Filipeta preview */}
            <Card className="flex flex-col">
              <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-500" />
                  Filipetas
                </CardTitle>
                <MonthSelect value={filipetaMonthVal} onChange={setFilipetaMonthVal} />
              </CardHeader>
              <CardContent className="flex-1 overflow-y-auto max-h-[520px] space-y-3 pr-1">
                {loadingFilipetas ? (
                  [1,2].map(i => <FilipetaMiniSkeleton key={i} />)
                ) : filipetaData && filipetaData.list.length > 0 ? (
                  <>
                    {filipetaData.list.slice(0, 5).map(r => <FilipetaMiniCard key={r.id} report={r} />)}
                    {filipetaData.list.length > 5 && (
                      <Link href="/meter-report" className="text-xs text-blue-500 flex items-center gap-1 hover:underline">
                        +{filipetaData.list.length - 5} unidades <ChevronRight className="w-3 h-3" />
                      </Link>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground py-4 text-center">Sem dados para {filipetaMonthOpt.labelShort}</p>
                )}
              </CardContent>
            </Card>

            {/* Panel 2: Consumption stats */}
            <Card className="flex flex-col">
              <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-teal-500" />
                  Resumo de Consumo
                </CardTitle>
                <MonthSelect value={statsMonthVal} onChange={setStatsMonthVal} />
              </CardHeader>
              <CardContent className="space-y-4">
                {loadingStats ? (
                  <div className="space-y-3">
                    <Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-32 w-full" />
                  </div>
                ) : statsData && statsData.list.length > 0 ? (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-xl border p-3 text-center">
                        <p className="text-[10px] text-muted-foreground mb-1 flex items-center justify-center gap-1">
                          <Droplets className="w-3 h-3 text-blue-400" /> Consumo Total
                        </p>
                        <p className="text-xl font-bold text-teal-600">{totalConsumption?.toFixed(2)} <span className="text-xs font-normal">m³</span></p>
                      </div>
                      <div className="rounded-xl border p-3 text-center">
                        <p className="text-[10px] text-muted-foreground mb-1">Total Arrecadado</p>
                        <p className="text-lg font-bold text-blue-600">{formatCurrency(totalValue)}</p>
                      </div>
                    </div>
                    <div className="rounded-xl border border-orange-200 bg-orange-50 dark:bg-orange-950/20 p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <AlertTriangle className="w-4 h-4 text-orange-500 shrink-0" />
                        <p className="text-xs font-semibold text-orange-700 dark:text-orange-400">
                          Consumo &gt; 15 m³ — {highConsumptionUnits.length} unidade{highConsumptionUnits.length !== 1 ? 's' : ''}
                        </p>
                      </div>
                      {highConsumptionUnits.length > 0 ? (
                        <div className="space-y-1 max-h-28 overflow-y-auto">
                          {highConsumptionUnits.map(r => (
                            <div key={r.id} className="flex justify-between text-xs">
                              <span className="text-muted-foreground">Bl.{r.apartment?.block?.name} · Apto {r.apartment?.name}</span>
                              <span className="font-semibold text-orange-600">{r.consumption?.toFixed(2)} m³</span>
                            </div>
                          ))}
                        </div>
                      ) : <p className="text-xs text-muted-foreground">Nenhuma unidade acima de 15 m³</p>}
                    </div>
                    <div className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/20 p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <Ban className="w-4 h-4 text-red-500 shrink-0" />
                        <p className="text-xs font-semibold text-red-700 dark:text-red-400">
                          Sem consumo — {zeroConsumptionUnits.length} unidade{zeroConsumptionUnits.length !== 1 ? 's' : ''}
                        </p>
                      </div>
                      {zeroConsumptionUnits.length > 0 ? (
                        <div className="space-y-1 max-h-28 overflow-y-auto">
                          {zeroConsumptionUnits.map(r => (
                            <div key={r.id} className="flex justify-between text-xs">
                              <span className="text-muted-foreground">Bl.{r.apartment?.block?.name} · Apto {r.apartment?.name}</span>
                              <span className="font-semibold text-red-600">0.000 m³</span>
                            </div>
                          ))}
                        </div>
                      ) : <p className="text-xs text-muted-foreground">Todas as unidades tiveram consumo</p>}
                    </div>
                    <div className="rounded-xl border overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-muted text-muted-foreground">
                          <tr>
                            <th className="text-left px-3 py-2">Unidade</th>
                            <th className="text-right px-3 py-2">m³</th>
                            <th className="text-right px-3 py-2">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {statsData.list.slice(0, 6).map(r => (
                            <tr key={r.id} className="hover:bg-muted/40">
                              <td className="px-3 py-1.5">Bl.{r.apartment?.block?.name} · {r.apartment?.name}</td>
                              <td className="px-3 py-1.5 text-right text-teal-600 font-medium">{r.consumption?.toFixed(3) ?? '—'}</td>
                              <td className="px-3 py-1.5 text-right font-medium">{formatCurrency(r.totalUnit)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {statsData.list.length > 6 && (
                      <Link href="/meter-report" className="text-xs text-blue-500 flex items-center gap-1 hover:underline">
                        Ver todas as {statsData.totalCount} unidades <ChevronRight className="w-3 h-3" />
                      </Link>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground py-4 text-center">Sem dados para {statsMonthOpt.labelShort}</p>
                )}
              </CardContent>
            </Card>

            {/* Panel 3: Bill summary */}
            <Card className="flex flex-col">
              <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-purple-500" />
                  Conta da Concessionária
                </CardTitle>
                <MonthSelect value={billMonthVal} onChange={setBillMonthVal} />
              </CardHeader>
              <CardContent>
                {loadingBill ? (
                  <div className="space-y-3">
                    <Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-8 w-full" />
                  </div>
                ) : billReading ? (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-purple-200 bg-purple-50 dark:bg-purple-950/20 p-4 text-center">
                      <p className="text-xs text-muted-foreground mb-1">Valor Total da Conta</p>
                      <p className="text-2xl font-bold text-purple-700 dark:text-purple-300">
                        {formatCurrency((billReading as any).totalValue)}
                      </p>
                    </div>
                    <div className="rounded-xl border p-3 flex items-center gap-3">
                      <CalendarCheck2 className="w-5 h-5 text-blue-500 shrink-0" />
                      <div>
                        <p className="text-xs text-muted-foreground">Data de Leitura</p>
                        <p className="font-semibold text-sm">
                          {(billReading as any).readingDate
                            ? format(new Date((billReading as any).readingDate.includes('T') ? (billReading as any).readingDate : `${(billReading as any).readingDate}T00:00:00`), 'dd/MM/yyyy')
                            : '—'}
                        </p>
                      </div>
                    </div>
                    {(billReading as any).nextReadingDate && (
                      <div className="rounded-xl border p-3 flex items-center gap-3">
                        <CalendarCheck2 className="w-5 h-5 text-teal-500 shrink-0" />
                        <div>
                          <p className="text-xs text-muted-foreground">Próxima Leitura</p>
                          <p className="font-semibold text-sm">
                            {format(new Date((billReading as any).nextReadingDate.includes('T') ? (billReading as any).nextReadingDate : `${(billReading as any).nextReadingDate}T00:00:00`), 'dd/MM/yyyy')}
                          </p>
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="rounded-xl border p-3 text-center">
                        <p className="text-muted-foreground mb-1">Consumo Total</p>
                        <p className="font-bold text-teal-600">{(billReading as any).dealershipConsumption ?? (billReading as any).monthlyConsumption ?? '—'} m³</p>
                      </div>
                      <div className="rounded-xl border p-3 text-center">
                        <p className="text-muted-foreground mb-1">Concessionária</p>
                        <p className="font-semibold truncate">{(billReading as any).dealership?.name ?? '—'}</p>
                      </div>
                    </div>
                    <Button variant="outline" size="sm" className="w-full text-xs" asChild>
                      <Link href="/dealership-readings">Ver detalhes completos</Link>
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                    <Receipt className="w-10 h-10 mb-2 opacity-30" />
                    <p className="text-sm font-medium">Sem conta registrada</p>
                    <p className="text-xs mt-1">para {billMonthOpt.labelShort}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </section>
      )}
    </>
  );
}

// ─── AdminStats hook ──────────────────────────────────────────────────────────
function useAdminStats() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const base = '/api';
      const res = await fetch(`${base}/admin-stats`, {
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        console.error('[useAdminStats] API error:', res.status, errData);
        setError(`Erro ${res.status}`);
        setData(null);
      } else {
        const d = await res.json();
        setData(d);
      }
    } catch (e: any) {
      console.error('[useAdminStats] Fetch error:', e);
      setError(e.message || 'Erro de conexão');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refetch(); }, [refetch]);

  return { data, loading, error, refetch };
}

// ─── ComplexDetailPanel ───────────────────────────────────────────────────────
function ComplexDetailPanel({ complex, onBack }: { complex: any; onBack: () => void }) {
  const [statsMonthVal, setStatsMonthVal] = useState(allMonthOptions[0].value);
  const statsMonthOpt = allMonthOptions.find(o => o.value === statsMonthVal)!;

  const { data: statsData, loading: statsLoading } = useMeterReport({
    month: statsMonthOpt.month,
    year: statsMonthOpt.year,
    complexId: complex.id,
    enabled: true,
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ChevronRight className="w-4 h-4 rotate-180" /> Voltar
        </button>
        <h2 className="text-lg font-semibold">{complex.socialName || complex.aliasName}</h2>
      </div>

      {/* Stats cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-4 flex flex-col items-center text-center gap-1">
            <Home className="w-5 h-5 text-teal-500 mb-1" />
            <p className="text-2xl font-extrabold text-teal-600">{complex.totalApartments ?? '—'}</p>
            <p className="text-xs text-muted-foreground">Apartamentos</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex flex-col items-center text-center gap-1">
            <GaugeCircle className="w-5 h-5 text-orange-500 mb-1" />
            <p className="text-2xl font-extrabold text-orange-600">{complex.totalMeters ?? '—'}</p>
            <p className="text-xs text-muted-foreground">Medidores</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex flex-col items-center text-center gap-1">
            <CalendarCheck2 className="w-5 h-5 text-blue-500 mb-1" />
            <p className="text-lg font-extrabold text-blue-600">{complex.lastReadingLabel ?? 'Sem leitura'}</p>
            <p className="text-xs text-muted-foreground">Última leitura</p>
          </CardContent>
        </Card>
      </div>

      <AreaCommonAnnualDashboard
        complexId={complex.id}
        complexName={complex.socialName || complex.aliasName}
      />

      {/* Month selector + consumption table */}
      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between">
          <CardTitle className="text-sm">Consumo — {statsMonthOpt.labelShort}</CardTitle>
          <MonthSelect value={statsMonthVal} onChange={setStatsMonthVal} />
        </CardHeader>
        <CardContent>
          {statsLoading ? (
            <Skeleton className="h-32 w-full" />
          ) : statsData && statsData.list.length > 0 ? (
            <div className="space-y-1 max-h-64 overflow-y-auto">
              {statsData.list.slice(0, 20).map((r: any) => (
                <div key={r.id} className="flex justify-between items-center text-xs py-1 border-b last:border-0">
                  <span className="text-muted-foreground">{r.apartment?.block?.name} / {r.apartment?.name}</span>
                  <div className="flex gap-4">
                    {r.consumption > 15 && <span className="text-orange-500 font-medium flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{r.consumption?.toFixed(1)} m³</span>}
                    {r.consumption === 0 && <span className="text-red-500 font-medium flex items-center gap-1"><Ban className="w-3 h-3" />Zero</span>}
                    {r.consumption > 0 && r.consumption <= 15 && <span className="text-teal-600 font-semibold">{r.consumption?.toFixed(1)} m³</span>}
                  </div>
                </div>
              ))}
            </div>
          ) : statsData && statsData.list.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">Sem dados para {statsMonthOpt.labelShort}</p>
          ) : (
            <p className="text-sm text-muted-foreground py-4 text-center">Selecione uma unidade para ver as filipetas.</p>
          )}
          {statsData && statsData.totalCount > 0 && (
            <div className="mt-2 pt-2 border-t flex justify-between items-center text-xs text-muted-foreground">
              <span>{statsData.totalCount} unidade{statsData.totalCount !== 1 ? 's' : ''}</span>
              <Link href="/meter-report" className="text-blue-500 flex items-center gap-1">
                Ver detalhes <ChevronRight className="w-3 h-3" />
              </Link>
            </div>
          )}
          {statsData && statsData.list.length === 0 && (
            <p className="text-sm text-muted-foreground text-center py-4">Sem dados de filipeta para {statsMonthOpt.labelShort}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── AdminKPIDashboard ────────────────────────────────────────────────────────
// Exclusivo para o papel "Administrador" (isSystem=true, role=Administrador)
// Exibe panorama geral com KPIs, logins, condomínios mais/menos atualizados
function AdminKPIDashboard({ showEmailHealth = false }: { showEmailHealth?: boolean }) {
  const { data: stats, loading: loadingStats, error: statsError, refetch } = useAdminStats();
  const [selectedComplex, setSelectedComplex] = useState<any>(null);
  const [emailStats, setEmailStats] = useState<any>(null);
  const [emailQuery, setEmailQuery] = useState('');
  const [emailSearch, setEmailSearch] = useState('');

  useEffect(() => {
    if (showEmailHealth) {
      const qs = emailSearch ? `?q=${encodeURIComponent(emailSearch)}` : '';
      fetch(`/api/debug/emails${qs}`, { credentials: 'include' })
        .then(r => r.ok ? r.json() : null)
        .then(data => setEmailStats(data))
        .catch(() => {});
    }
  }, [showEmailHealth, emailSearch]);

  if (loadingStats) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1,2,3,4].map(i => <Skeleton key={i} className="h-24 w-full rounded-xl" />)}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1,2].map(i => <Skeleton key={i} className="h-32 w-full rounded-xl" />)}
        </div>
        <Skeleton className="h-64 w-full rounded-xl" />
        <Skeleton className="h-48 w-full rounded-xl" />
      </div>
    );
  }

  if (statsError && !stats) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-3 text-muted-foreground">
        <AlertTriangle className="w-8 h-8 text-orange-400" />
        <p className="text-sm">Erro ao carregar dados: {statsError}</p>
        <Button variant="outline" size="sm" onClick={refetch}>Tentar novamente</Button>
      </div>
    );
  }

  if (selectedComplex) {
    return <ComplexDetailPanel complex={selectedComplex} onBack={() => setSelectedComplex(null)} />;
  }

  const COLORS = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b'];

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Activity className="w-5 h-5 text-blue-600" />
          <h2 className="text-lg font-semibold">Panorama Geral</h2>
        </div>

        {/* KPI cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            { icon: <Building2 className="w-6 h-6 text-blue-500 mb-1" />, value: stats?.totals?.complexes, label: 'Condomínios', color: 'text-blue-600' },
            { icon: <Home className="w-6 h-6 text-teal-500 mb-1" />, value: stats?.totals?.apartments, label: 'Apartamentos', color: 'text-teal-600' },
            { icon: <Users className="w-6 h-6 text-purple-500 mb-1" />, value: stats?.totals?.users, label: 'Usuários', color: 'text-purple-600' },
            { icon: <GaugeCircle className="w-6 h-6 text-orange-500 mb-1" />, value: stats?.totals?.meters, label: 'Medidores', color: 'text-orange-600' },
          ].map(item => (
            <Card key={item.label}>
              <CardContent className="p-4 flex flex-col items-center justify-center text-center gap-1">
                {item.icon}
                <p className={`text-3xl font-extrabold ${item.color}`}>{item.value ?? '—'}</p>
                <p className="text-xs text-muted-foreground font-medium">{item.label}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        <OperationsHealthCard />

        {showEmailHealth && emailStats && (
          <Card className="border-blue-200 bg-blue-50/30">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-500" /> Saúde do Envio de E-mails
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                {emailStats.stats?.map((s: any) => (
                  <div key={s.status} className="text-center p-2 bg-white rounded-lg border">
                    <p className="text-[10px] text-muted-foreground uppercase">{s.status}</p>
                    <p className={`text-xl font-bold ${s.status === 'sent' ? 'text-green-600' : s.status === 'failed' ? 'text-red-600' : 'text-blue-600'}`}>{s._count.id}</p>
                  </div>
                ))}
              </div>
              <div className="space-y-2">
                <form
                  className="flex gap-2 mb-2"
                  onSubmit={(e) => { e.preventDefault(); setEmailSearch(emailQuery.trim()); }}
                >
                  <input
                    value={emailQuery}
                    onChange={(e) => setEmailQuery(e.target.value)}
                    placeholder="Buscar por e-mail do morador ou assunto"
                    className="flex-1 h-8 rounded-md border bg-white px-2 text-xs"
                  />
                  <Button type="submit" size="sm" variant="outline" className="h-8 text-xs">Buscar</Button>
                  {emailSearch && (
                    <Button type="button" size="sm" variant="ghost" className="h-8 text-xs" onClick={() => { setEmailQuery(''); setEmailSearch(''); }}>Limpar</Button>
                  )}
                </form>
                <p className="text-[10px] font-bold text-muted-foreground uppercase">
                  {emailSearch ? `Envios para "${emailSearch}" (${emailStats.lastJobs?.length ?? 0}):` : 'Últimos disparos (por última atividade):'}
                </p>
                {emailStats.lastJobs?.slice(0, emailSearch ? 100 : 10).map((j: any) => (
                  <div key={j.id} className="flex items-center justify-between text-[11px] py-1 border-b last:border-0">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">{j.toEmail}</p>
                      <p className="text-xs font-semibold text-foreground truncate">{j.contextLabel || 'Contexto não identificado'}</p>
                      <p className="text-[10px] text-muted-foreground truncate">{j.subject}{j.monthRef && j.yearRef ? ` · Ref. ${j.monthRef}/${j.yearRef}` : ''}</p>
                      {j.errorMessage && <p className="text-[10px] text-orange-700 truncate">{j.errorMessage}</p>}
                    </div>
                    <div className="text-right shrink-0 ml-2">
                      <Badge variant={j.status === 'sent' ? 'default' : j.status === 'failed' ? 'destructive' : 'secondary'} className="text-[9px] px-1 h-4">
                        {j.status}
                      </Badge>
                      <p className="text-[9px] text-muted-foreground mt-0.5">
                        {EMAIL_CATEGORY_LABEL[j.category || 'outro'] || 'Outro'}
                        {j.origin === 'direct' ? ' · imediato' : ''}
                        {j.resent ? ' · reenvio' : ''}
                      </p>
                      <p className="text-[9px] text-muted-foreground">{j.sentAt ? 'enviado ' : 'criado '}{new Date(j.sentAt || j.createdAt).toLocaleString('pt-BR', {
                          day: '2-digit', month: '2-digit', year: '2-digit',
                          hour: '2-digit', minute: '2-digit',
                          timeZone: 'America/Sao_Paulo',
                        })}</p>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Users by type + today logins */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Users className="w-4 h-4 text-purple-500" /> Usuários por Perfil
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {[
                { label: 'Moradores',     value: stats?.usersByType?.moradores,     color: 'bg-blue-500' },
                { label: 'Síndicos',      value: stats?.usersByType?.sindicos,      color: 'bg-teal-500' },
                { label: 'Administradoras', value: stats?.usersByType?.administradoras, color: 'bg-purple-500' },
                { label: 'Programadores', value: stats?.usersByType?.programadores, color: 'bg-orange-500' },
              ].map(row => (
                <div key={row.label} className="flex items-center gap-2 text-xs">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${row.color}`} />
                  <span className="flex-1 text-muted-foreground">{row.label}</span>
                  <span className="font-semibold">{row.value ?? 0}</span>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <LogIn className="w-4 h-4 text-green-500" /> Logins Hoje
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {[
                { label: 'Moradores',     value: stats?.todayLogins?.moradores,     color: 'bg-blue-500' },
                { label: 'Síndicos',      value: stats?.todayLogins?.sindicos,      color: 'bg-teal-500' },
                { label: 'Administradoras', value: stats?.todayLogins?.administradoras, color: 'bg-purple-500' },
                { label: 'Programadores', value: stats?.todayLogins?.programadores, color: 'bg-orange-500' },
              ].map(row => (
                <div key={row.label} className="flex items-center gap-2 text-xs">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${row.color}`} />
                  <span className="flex-1 text-muted-foreground">{row.label}</span>
                  <span className="font-semibold">{row.value ?? 0}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        {/* 7-day login chart */}
        {stats?.loginsByDay && stats.loginsByDay.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-blue-500" /> Logins — Últimos 7 dias
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={180}>
                <BarChart data={stats.loginsByDay} margin={{ top: 5, right: 10, left: -20, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" className="opacity-20" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <Bar dataKey="moradores" name="Moradores" stackId="a" fill="#3b82f6" />
                  <Bar dataKey="sindicos" name="Síndicos" stackId="a" fill="#10b981" />
                  <Bar dataKey="administradoras" name="Administ." stackId="a" fill="#8b5cf6" />
                  <Bar dataKey="programadores" name="Programadores" stackId="a" fill="#f59e0b" radius={[2,2,0,0]} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        )}

        {/* Top 3 mais/menos atualizados + mais acessados + sem acesso */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* Mais atualizados */}
          <Card className="border-green-300 bg-green-50 dark:border-green-800 dark:bg-green-950/30">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-3">
                <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" />
                <p className="text-sm font-bold text-green-800 dark:text-green-200">Mais atualizados</p>
              </div>
              <div className="space-y-2">
                {(stats?.top3MostUpdated ?? (stats?.mostUpdated ? [stats.mostUpdated] : [])).map((cx: any, i: number) => (
                  <div key={cx.id} className="flex items-start gap-2">
                    <span className="text-[10px] text-green-500 font-bold mt-0.5 w-3 shrink-0">{i + 1}.</span>
                    <div className="min-w-0">
                      <p className="font-semibold text-xs truncate">{cx.socialName || cx.aliasName}</p>
                      <p className="text-[10px] text-muted-foreground">
                        Filipeta: <span className="font-medium text-green-600">{cx.lastReadingLabel ?? '—'}</span>
                      </p>
                    </div>
                  </div>
                ))}
                {!(stats?.top3MostUpdated?.length) && !stats?.mostUpdated && (
                  <p className="text-xs text-muted-foreground">Sem dados</p>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Menos atualizados */}
          <Card className="border-orange-300 bg-orange-50 dark:border-orange-800 dark:bg-orange-950/30">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-3">
                <Clock className="w-4 h-4 text-orange-500 shrink-0" />
                <p className="text-sm font-bold text-orange-800 dark:text-orange-200">Menos atualizados</p>
              </div>
              <div className="space-y-2">
                {(stats?.top3LeastUpdated ?? (stats?.leastUpdated ? [stats.leastUpdated] : [])).map((cx: any, i: number) => (
                  <div key={cx.id} className="flex items-start gap-2">
                    <span className="text-[10px] text-orange-500 font-bold mt-0.5 w-3 shrink-0">{i + 1}.</span>
                    <div className="min-w-0">
                      <p className="font-semibold text-xs truncate">{cx.socialName || cx.aliasName}</p>
                      <p className="text-[10px] text-muted-foreground">
                        Filipeta: <span className="font-medium text-orange-600">{cx.lastReadingLabel ?? 'Sem leitura'}</span>
                      </p>
                    </div>
                  </div>
                ))}
                {!(stats?.top3LeastUpdated?.length) && !stats?.leastUpdated && (
                  <p className="text-xs text-muted-foreground">Sem dados</p>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Mais acessados */}
          <Card className="border-blue-300 bg-blue-50 dark:border-blue-800 dark:bg-blue-950/30">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-3">
                <TrendingUp className="w-4 h-4 text-blue-500 shrink-0" />
                <p className="text-sm font-bold text-blue-800 dark:text-blue-200">Mais acessados (30d)</p>
              </div>
              <div className="space-y-2">
                {(stats?.top3MostAccessed ?? (stats?.mostAccessed ? [stats.mostAccessed] : [])).map((cx: any, i: number) => (
                  <div key={cx.id} className="flex items-start gap-2">
                    <span className="text-[10px] text-blue-500 font-bold mt-0.5 w-3 shrink-0">{i + 1}.</span>
                    <div className="min-w-0">
                      <p className="font-semibold text-xs truncate">{cx.socialName || cx.aliasName}</p>
                      <p className="text-[10px] text-muted-foreground">
                        <span className="font-medium text-blue-600">{cx.accessCount}</span> usuário{cx.accessCount !== 1 ? 's' : ''} únicos
                      </p>
                    </div>
                  </div>
                ))}
                {!(stats?.top3MostAccessed?.length) && !stats?.mostAccessed && (
                  <p className="text-xs text-muted-foreground">Nenhum acesso</p>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Sem acesso no mês */}
          <Card className="border-slate-300 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-3">
                <TrendingDown className="w-4 h-4 text-gray-400 shrink-0" />
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Sem acesso (30d)</p>
              </div>
              <div className="flex flex-col items-center justify-center py-2">
                <p className="text-4xl font-bold text-gray-500">{stats?.noAccessCount ?? '—'}</p>
                <p className="text-xs text-muted-foreground mt-1 text-center">
                  condomínio{stats?.noAccessCount !== 1 ? 's' : ''} sem nenhum acesso neste mês
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Complexes list */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Building2 className="w-5 h-5 text-blue-600" />
          <h2 className="text-lg font-semibold">Condomínios</h2>
        </div>
        {stats?.complexes && stats.complexes.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {stats.complexes.map((cx: any) => (
              <Card
                key={cx.id}
                className="cursor-pointer hover:shadow-md transition-shadow"
                onClick={() => setSelectedComplex(cx)}
              >
                <CardContent className="p-4 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-sm truncate">{cx.socialName || cx.aliasName}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {cx.totalApartments} apto{cx.totalApartments !== 1 ? 's' : ''} · {cx.totalMeters} medidor{cx.totalMeters !== 1 ? 'es' : ''}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Última leitura: <span className={cx.lastReadingLabel ? 'text-green-600 font-medium' : 'text-orange-500'}>{cx.lastReadingLabel ?? 'Sem leitura'}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-blue-500 shrink-0 text-xs">
                    Ver detalhes <ArrowRight className="w-3 h-3" />
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <div className="text-center py-12 text-muted-foreground">
            <Building2 className="w-12 h-12 mb-3 opacity-30 mx-auto" />
            <p className="text-sm font-medium">Nenhum condomínio cadastrado</p>
          </div>
        )}
      </section>
    </div>
  );
}

// ─── ProgramadorDashboard ────────────────────────────────────────────────────
// Exclusivo para o papel "Programador" (isSystem=true, role=Programador)
// Exibe atalhos rápidos para as principais operações administrativas
function ProgramadorDashboard() {
  const shortcuts = [
    {
      href: '/users',
      icon: Users,
      label: 'Usuários',
      description: 'Cadastrar / gerenciar usuários',
      color: 'bg-purple-50 border-purple-200 hover:bg-purple-100',
      iconColor: 'text-purple-600',
    },
    {
      href: '/complexes',
      icon: Building2,
      label: 'Condomínios',
      description: 'Cadastrar / gerenciar condomínios',
      color: 'bg-blue-50 border-blue-200 hover:bg-blue-100',
      iconColor: 'text-blue-600',
    },
    {
      href: '/blocks',
      icon: Home,
      label: 'Blocos',
      description: 'Cadastrar / gerenciar blocos',
      color: 'bg-sky-50 border-sky-200 hover:bg-sky-100',
      iconColor: 'text-sky-600',
    },
    {
      href: '/apartments',
      icon: DoorClosed,
      label: 'Apartamentos',
      description: 'Cadastrar / gerenciar unidades',
      color: 'bg-teal-50 border-teal-200 hover:bg-teal-100',
      iconColor: 'text-teal-600',
    },
    {
      href: '/meters',
      icon: GaugeCircle,
      label: 'Medidores',
      description: 'Cadastrar / gerenciar medidores',
      color: 'bg-orange-50 border-orange-200 hover:bg-orange-100',
      iconColor: 'text-orange-600',
    },
    {
      href: '/readings/create',
      icon: Droplets,
      label: 'Subir Leitura',
      description: 'Registrar nova leitura de medidor',
      color: 'bg-cyan-50 border-cyan-200 hover:bg-cyan-100',
      iconColor: 'text-cyan-600',
    },
    {
      href: '/dealership-readings/new',
      icon: Receipt,
      label: 'Cadastrar Conta',
      description: 'Lançar conta da concessionária',
      color: 'bg-green-50 border-green-200 hover:bg-green-100',
      iconColor: 'text-green-600',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Star className="w-5 h-5 text-blue-600" />
        <h2 className="text-lg font-semibold text-foreground">Acesso Rápido</h2>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
        {shortcuts.map(({ href, icon: Icon, label, description, color, iconColor }) => (
          <Link key={href} href={href}>
            <div
              className={`flex flex-col items-center justify-center gap-3 rounded-2xl border p-5 text-center cursor-pointer transition-all active:scale-95 ${color}`}
            >
              <div className={`w-12 h-12 rounded-full bg-white/70 flex items-center justify-center shadow-sm`}>
                <Icon className={`w-6 h-6 ${iconColor}`} />
              </div>
              <div>
                <p className="font-semibold text-sm text-foreground leading-tight">{label}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5 leading-tight hidden sm:block">{description}</p>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

// ─── Main Dashboard ───────────────────────────────────────────────────────────
export default function Dashboard() {
  const router = useRouter();
  const { preferences, refetch: refetchPreferences } = useUserPreferences();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [selectedComplex, setSelectedComplex] = useState<any>(undefined);
  const [selectedBlock, setSelectedBlock] = useState<any>(undefined);
  const [selectedApartment, setSelectedApartment] = useState<any>(undefined);
  const [selectedMeter, setSelectedMeter] = useState<any>(undefined);
  const { updatePreferences, loading: updatingPref } = useUpdateUserPreferences();
  const [error, setError] = useState<string | null>(null);
  const { isPreviewing: isPrevMode, previewRole, effectiveContext: prevCtx, canPreview, setPreviewRole } = useRolePreview();
  const { context, loading: ctxLoading } = useUserContext();
  const { user: currentUser } = useCurrentUser();

  useEffect(() => { clearCachedPermissions(); }, []);

  useEffect(() => {
    if (!addDialogOpen) {
      setSelectedComplex(undefined); setSelectedBlock(undefined);
      setSelectedApartment(undefined); setSelectedMeter(undefined); setError(null);
    }
  }, [addDialogOpen]);

  const handleSavePreference = async () => {
    if (!selectedMeter?.id) { setError('Selecione um medidor.'); return; }
    try {
      const newMeters = Array.from(new Set([...(preferences?.meters || []), selectedMeter.id]));
      await updatePreferences(newMeters);
      await refetchPreferences();
      setAddDialogOpen(false);
    } catch (e: any) { setError(e.message || 'Erro ao salvar preferência.'); }
  };

  // ── Role detection ──────────────────────────────────────────────────────────
  // Em preview mode, usa contexto simulado; senão usa o real
  const effectiveCtx = isPrevMode ? prevCtx : context;
  const effectiveLoading = isPrevMode ? false : ctxLoading;

  // Detecção unificada de papéis
  const { isSystem, isAdministrador, isProgramador, isMorador, isAdministradora, isSindico } = useMemo(() => {
    const sys = effectiveCtx?.isSystem ?? false;
    const roles = (effectiveCtx?.systemRoles || []).map((r: string) => r.toLowerCase());
    const userEmail = currentUser?.email?.toLowerCase() || '';
    
    // SUPER FALLBACK: Se o e-mail for o master, força como administrador (apenas se não estiver em preview)
    const isMasterEmail = !isPrevMode && (userEmail.includes('acquaxcontrol') || userEmail.includes('@acquax.com') || userEmail === 'tiacquax@gmail.com');
    
    // PRIORIDADE MÁXIMA: Se o usuário tem QUALQUER papel de Admin/Master em QUALQUER lugar, ele é Admin Master.
    const isAdmin = roles.some((r: string) => r.includes('admin') || r.includes('master')) || isMasterEmail;
    
    // Se for um programador (acesso técnico) mas não admin master
    const isProg = !isAdmin && (sys || roles.includes('programador'));
    
    // Se tem vínculo direto com empresa (Administradora)
    const isAdm = !isAdmin && !isProg && (effectiveCtx?.companyIds?.length > 0 || effectiveCtx?.directCompanyIds?.length > 0);
    
    // Se tem vínculo direto com condomínio/bloco (Síndico)
    const isSin = !isAdmin && !isProg && !isAdm && (
      (effectiveCtx?.directComplexIds?.length > 0) || 
      (effectiveCtx?.directBlockIds?.length > 0) ||
      (effectiveCtx?.complexes?.length > 0 && !effectiveCtx?.apartments?.length)
    );
    
    // Se tem apartamentos (Morador)
    const isMor = !isAdmin && !isProg && !isAdm && !isSin && (effectiveCtx?.apartments?.length > 0);

    return { 
      isSystem: sys || isAdmin || isProg, 
      isAdministrador: isAdmin, 
      isProgramador: isProg, 
      isMorador: isMor, 
      isAdministradora: isAdm, 
      isSindico: isSin 
    };
  }, [effectiveCtx, currentUser]);

  const renderDashboard = () => {
    if (effectiveLoading) {
      return (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
        </div>
      );
    }

    // Banner de depuração removido, mas mantemos o canPreview check
    const debugBanner = null;

    // Banner de preview mode
    const previewBanner = isPrevMode && (
      <div className="mb-4 rounded-lg border border-blue-300 bg-blue-50 dark:bg-blue-950/30 px-4 py-2 text-xs text-blue-700 dark:text-blue-300 flex items-center gap-2">
        <Eye className="w-3.5 h-3.5 shrink-0" />
        <span>Modo visualização ativo — você está vendo o sistema como <strong>{previewRole === 'morador' ? 'Morador' : previewRole === 'sindico' ? 'Síndico' : previewRole === 'administradora' ? 'Administradora' : previewRole === 'programador' ? 'Programador' : 'Administrador'}</strong></span>
      </div>
    );

    return (
      <>
        {debugBanner}
        {previewBanner}
        
        {/* Barra de Ferramentas de Administrador (Preview + Atalhos) */}
        {canPreview && (
          <Card className="mb-8 border-blue-300 bg-blue-50 dark:border-blue-700 dark:bg-slate-900 shadow-sm">
            <CardHeader className="py-3 px-4 flex flex-row items-center justify-between space-y-0 gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Star className="w-4 h-4 text-blue-600 dark:text-blue-300 fill-blue-600 dark:fill-blue-300 shrink-0" />
                <CardTitle className="text-sm font-bold text-blue-900 dark:text-blue-100 tracking-wide">CENTRAL MASTER · DEPLOY TESTE OK</CardTitle>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-semibold text-blue-800 dark:text-blue-200 uppercase tracking-wider">Visualizar como:</span>
                <Select value={previewRole} onValueChange={(v) => setPreviewRole(v as any)}>
                  <SelectTrigger className="h-9 w-[180px] text-xs bg-white dark:bg-slate-800 text-foreground border-blue-300 dark:border-blue-600">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="real">Meu Perfil Real</SelectItem>
                    <Separator className="my-1" />
                    <SelectItem value="administrador">Administrador Master</SelectItem>
                    <SelectItem value="administradora">Administradora (Empresa)</SelectItem>
                    <SelectItem value="sindico">Síndico (Condomínio)</SelectItem>
                    <SelectItem value="morador">Morador (Unidade)</SelectItem>
                    <SelectItem value="programador">Programador</SelectItem>
                  </SelectContent>
                </Select>
                {isPrevMode && (
                  <Button variant="ghost" size="sm" onClick={() => setPreviewRole('real')} className="h-8 px-2 text-blue-800 dark:text-blue-200 hover:text-blue-900 dark:hover:text-blue-100 hover:bg-blue-100 dark:hover:bg-blue-900/40">
                    <X className="w-3.5 h-3.5 mr-1" /> Sair
                  </Button>
                )}
              </div>
            </CardHeader>
          </Card>
        )}

        {isProgramador    ? <ProgramadorDashboard /> :
         isAdministrador  ? <AdminKPIDashboard showEmailHealth={true} /> :
         isMorador        ? <MoradorDashboard router={router} /> :
         <SindicoDashboard />}
      </>
    );
  };

  return (
    <div className="space-y-8 w-full">
      <div className="space-y-8 container mx-auto md:px-6">
        {renderDashboard()}

        {/* Shared add-meter dialog */}
        <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Adicionar Medidor à Dashboard</DialogTitle>
              <DialogDescription>Selecione o contexto e o medidor que deseja visualizar no dashboard.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div><Label>Condomínio</Label><SelectComplex getAvailableForEntity="reading" setSelectedComplex={setSelectedComplex} complex={selectedComplex} modal required autoSelectSingle={!isSystem} /></div>
              <div><Label>Bloco</Label><SelectBlock getAvailableForEntity="reading" setSelectedBlock={setSelectedBlock} block={selectedBlock} complexId={selectedComplex?.id} modal required /></div>
              <div><Label>Apartamento</Label><SelectApartment getAvailableForEntity="reading" setSelectedApartment={setSelectedApartment} apartment={selectedApartment} blockId={selectedBlock?.id} complexId={selectedComplex?.id} modal required /></div>
              <div><Label>Medidor</Label><SelectMeter setSelectedMeter={setSelectedMeter} meter={selectedMeter} apartmentId={selectedApartment?.id} modal required /></div>
              {error && <div className="text-red-500 text-sm mt-2">{error}</div>}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAddDialogOpen(false)} disabled={updatingPref}>Cancelar</Button>
              <Button onClick={handleSavePreference} disabled={updatingPref}>{updatingPref ? 'Salvando...' : 'Salvar preferência'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
