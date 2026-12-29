'use client';

import React, { useRef, useState } from 'react';
import { Camera, ChevronLeft, ChevronRight, ZoomIn } from 'lucide-react';
import { sanitizeImageUrl } from '@/lib/utils';
import { photoThumbUrl } from '@/lib/photo-url';
import type { UtilityAccent } from '@/lib/utility-colors';
import type { MedidorDaUnidade } from '@/lib/medidores-unidade';

/**
 * Unidade com mais de um medidor do mesmo tipo (29/12/2026, pedido da Giulia):
 * o card abre no total da unidade e, arrastando para o lado (ou pelas setas),
 * mostra cada medidor com foto, leituras, consumo e valor.
 * Na impressão sai só o total, que já lista todos os medidores.
 */
const num = (v: number | null) => (v != null ? v.toFixed(3) : '—');
const brl = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);

function Foto({ url, alt, largura, className }: { url: string | null; alt: string; largura: number; className: string }) {
  if (!url) {
    return (
      <div className={`${className} flex flex-col items-center justify-center gap-1 text-gray-500`}>
        <Camera className="h-6 w-6 opacity-40" />
        <span className="text-[10px] text-gray-400">Sem foto</span>
      </div>
    );
  }
  const src = url.startsWith('data:') ? url : photoThumbUrl(sanitizeImageUrl(url) ?? url, largura);
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} loading="lazy" decoding="async" className={`${className} object-contain`} />;
}

export default function MedidoresCarrossel({ medidores, consumoTotal, unit, accent, onAmpliar }: {
  medidores: MedidorDaUnidade[];
  consumoTotal: number | null;
  unit: string;
  accent: UtilityAccent;
  onAmpliar: (url: string) => void;
}) {
  const trilho = useRef<HTMLDivElement>(null);
  const [atual, setAtual] = useState(0);
  const paginas = medidores.length + 1;
  const nomeDe = (m: MedidorDaUnidade, i: number) => m.nome?.trim() || `Medidor ${i + 1}`;

  const irPara = (i: number) => {
    const el = trilho.current;
    if (el) el.scrollTo({ left: Math.max(0, Math.min(paginas - 1, i)) * el.clientWidth, behavior: 'smooth' });
  };

  return (
    <div className="medidores-carrossel">
      <div className="flex items-center justify-between gap-2 border-b border-gray-100 bg-gray-50 px-2 py-1 print:hidden">
        <button type="button" onClick={() => irPara(atual - 1)} disabled={atual === 0} aria-label="Medidor anterior"
          className="rounded-full p-1.5 text-gray-600 hover:bg-gray-200 disabled:opacity-25">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex min-w-0 flex-col items-center gap-1">
          <span className="max-w-full truncate text-[11px] font-semibold text-gray-700">
            {atual === 0 ? `Total de ${medidores.length} medidores` : `${atual} de ${medidores.length} · ${nomeDe(medidores[atual - 1], atual - 1)}`}
          </span>
          <div className="flex gap-1.5">
            {Array.from({ length: paginas }, (_, i) => (
              <button key={i} type="button" onClick={() => irPara(i)} aria-label={i === 0 ? 'Ver o total' : `Ver ${nomeDe(medidores[i - 1], i - 1)}`}
                className={`h-1.5 rounded-full transition-all ${i === atual ? `w-4 ${accent.header}` : 'w-1.5 bg-gray-300'}`} />
            ))}
          </div>
        </div>
        <button type="button" onClick={() => irPara(atual + 1)} disabled={atual === paginas - 1} aria-label="Próximo medidor"
          className="rounded-full p-1.5 text-gray-600 hover:bg-gray-200 disabled:opacity-25">
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      <div
        ref={trilho}
        onScroll={e => setAtual(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}
        className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain print:block print:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* Total da unidade */}
        <div className="flex w-full shrink-0 snap-center snap-always flex-col">
          <div className="grid h-[220px] auto-rows-fr grid-cols-2 gap-px bg-black">
            {medidores.map((m, i) => (
              <button key={i} type="button" onClick={() => irPara(i + 1)} title={`Ver ${nomeDe(m, i)}`}
                className={`relative min-h-0 overflow-hidden bg-black ${medidores.length % 2 === 1 && i === medidores.length - 1 ? 'col-span-2' : ''}`}>
                <Foto url={m.urlCover} alt={`Medidor ${nomeDe(m, i)}`} largura={400} className="absolute inset-0 h-full w-full" />
                <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 py-0.5 text-center text-[10px] text-white">{nomeDe(m, i)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-1 flex-col gap-2 p-3 text-xs">
            <div className={`${accent.bg} rounded-lg p-2 text-center`}>
              <div className={`${accent.softIcon} mb-0.5 text-[10px] uppercase tracking-wide`}>Consumo total do período</div>
              <div className={`text-lg font-bold ${accent.mid}`}>{num(consumoTotal)} <span className="text-sm font-normal">{unit}</span></div>
            </div>
            <ul className="divide-y divide-gray-100">
              {medidores.map((m, i) => (
                <li key={i} className="flex items-baseline justify-between gap-2 py-1">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-gray-700">{nomeDe(m, i)}</span>
                    <span className="block text-[10px] text-gray-400">
                      {num(m.leituraAnterior)} → {num(m.leituraAtual)}{m.informativo ? ' · só informativo' : ''}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={`block font-semibold ${accent.mid}`}>{num(m.consumo)} {unit}</span>
                    {m.valor != null && !m.informativo && <span className="block text-[10px] text-gray-500">{brl(m.valor)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Um medidor por vez */}
        {medidores.map((m, i) => {
          const foto = m.urlCover ? (m.urlCover.startsWith('data:') ? m.urlCover : sanitizeImageUrl(m.urlCover)) : null;
          return (
            <div key={i} className="flex w-full shrink-0 snap-center snap-always flex-col print:hidden">
              <div className="relative h-[220px] bg-black">
                <Foto url={m.urlCover} alt={`Medidor ${nomeDe(m, i)}`} largura={800} className="absolute inset-0 h-full w-full" />
                {foto && (
                  <button type="button" onClick={() => onAmpliar(foto)} title="Ampliar foto" aria-label="Ampliar foto"
                    className="absolute bottom-2 right-2 rounded-full bg-black/60 p-1.5 text-white hover:bg-black/80">
                    <ZoomIn className="h-4 w-4" />
                  </button>
                )}
              </div>
              <div className="flex flex-col gap-2 p-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg bg-gray-50 p-2 text-center">
                    <div className="mb-0.5 text-[10px] uppercase tracking-wide text-gray-400">Leit. Anterior</div>
                    <div className="font-semibold text-gray-700">{num(m.leituraAnterior)}</div>
                    <div className="text-[10px] text-gray-400">{unit}</div>
                  </div>
                  <div className="rounded-lg bg-blue-50 p-2 text-center">
                    <div className="mb-0.5 text-[10px] uppercase tracking-wide text-blue-400">Leit. Atual</div>
                    <div className="text-base font-bold text-blue-700">{num(m.leituraAtual)}</div>
                    <div className="text-[10px] text-blue-400">{unit}</div>
                  </div>
                </div>
                <div className={`${accent.bg} rounded-lg p-2 text-center`}>
                  <div className={`${accent.softIcon} mb-0.5 text-[10px] uppercase tracking-wide`}>Consumo deste medidor</div>
                  <div className={`text-lg font-bold ${accent.mid}`}>{num(m.consumo)} <span className="text-sm font-normal">{unit}</span></div>
                </div>
                {m.informativo ? (
                  <p className="text-center text-[11px] text-gray-500">Só informativo: não entra no total da unidade.</p>
                ) : m.valor != null && (
                  <div className="flex justify-between">
                    <span className="text-gray-400">Valor deste medidor</span>
                    <span className="font-medium text-gray-700">{brl(m.valor)}</span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
