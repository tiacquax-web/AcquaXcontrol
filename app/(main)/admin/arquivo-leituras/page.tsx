'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Archive, Loader2, RotateCcw } from 'lucide-react';

interface Row { complexId: string; complexName: string; month: string; count: number }

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const fmtMes = (ym: string) => { const [y, m] = ym.split('-'); return `${MESES[Number(m) - 1]}/${y}`; };
const fmtNum = (n: number) => n.toLocaleString('pt-BR');

function dataPadrao(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 2);
  return d.toISOString().slice(0, 10);
}

async function api(method: 'GET' | 'POST', qs = '', body?: any) {
  const res = await fetch(`/api/admin/reading-archive${qs}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || 'Erro'), { status: res.status });
  return json;
}

export default function ArquivoLeiturasPage() {
  const { toast } = useToast();
  const [negado, setNegado] = useState(false);
  const [complexes, setComplexes] = useState<{ id: string; name: string }[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [carregando, setCarregando] = useState(true);

  const [complexId, setComplexId] = useState('');
  const [before, setBefore] = useState(dataPadrao());
  const [previa, setPrevia] = useState<number | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [progresso, setProgresso] = useState('');

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const [c, r] = await Promise.all([api('GET', '?list=complexes'), api('GET')]);
      setComplexes(c.complexes || []);
      setRows(r.rows || []);
    } catch (e: any) {
      if (e.status === 403 || e.status === 401) setNegado(true);
      else toast({ title: 'Erro', description: e.message, variant: 'destructive' });
    } finally {
      setCarregando(false);
    }
  }, [toast]);

  useEffect(() => { carregar(); }, [carregar]);
  useEffect(() => { setPrevia(null); }, [complexId, before]);

  const grupos = useMemo(() => {
    const m = new Map<string, { name: string; total: number; meses: Row[] }>();
    for (const r of rows) {
      const g = m.get(r.complexId) ?? { name: r.complexName, total: 0, meses: [] };
      g.total += r.count;
      g.meses.push(r);
      m.set(r.complexId, g);
    }
    return [...m.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, 'pt-BR'));
  }, [rows]);

  // Resumo rápido: por condomínio, o mês mais antigo e o mais recente guardados.
  const resumo = useMemo(() => grupos.map(([cid, g]) => {
    const meses = g.meses.map((r) => r.month).sort();
    return { cid, name: g.name, de: meses[0], ate: meses[meses.length - 1], qtdMeses: meses.length, total: g.total };
  }), [grupos]);
  const totalGeral = useMemo(() => resumo.reduce((acc, r) => acc + r.total, 0), [resumo]);

  const verPrevia = async () => {
    setOcupado('previa');
    try {
      const r = await api('GET', `?count=1&complexId=${complexId}&before=${before}`);
      setPrevia(r.count);
    } catch (e: any) {
      toast({ title: 'Erro', description: e.message, variant: 'destructive' });
    } finally { setOcupado(null); }
  };

  const arquivar = async () => {
    setOcupado('arquivar');
    let cursor: string | null = null;
    let total = 0;
    let protegidas = 0;
    try {
      for (;;) {
        const r: any = await api('POST', '', { action: 'archive', complexId, before, cursor });
        total += r.moved; protegidas += r.protectedSkipped; cursor = r.cursor;
        setProgresso(`${fmtNum(total)} leituras guardadas na gaveta...`);
        if (r.done) break;
      }
      toast({ title: 'Pronto', description: `${fmtNum(total)} leituras guardadas. ${fmtNum(protegidas)} ficaram por serem usadas em relatórios.` });
      setPrevia(null);
      await carregar();
    } catch (e: any) {
      toast({ title: 'Parou no meio (nada se perdeu)', description: `${e.message} Pode clicar de novo para continuar.`, variant: 'destructive' });
      await carregar();
    } finally { setOcupado(null); setProgresso(''); }
  };

  const restaurar = async (cid: string, month: string) => {
    const chave = `${cid}|${month}`;
    setOcupado(chave);
    let total = 0;
    try {
      for (;;) {
        const r: any = await api('POST', '', { action: 'restore', complexId: cid, month });
        total += r.restored;
        setProgresso(`${fmtNum(total)} leituras devolvidas...`);
        if (r.done) break;
      }
      toast({ title: 'Restaurado', description: `${fmtNum(total)} leituras de ${fmtMes(month)} voltaram para o sistema.` });
      await carregar();
    } catch (e: any) {
      toast({ title: 'Parou no meio (nada se perdeu)', description: `${e.message} Pode clicar de novo para continuar.`, variant: 'destructive' });
      await carregar();
    } finally { setOcupado(null); setProgresso(''); }
  };

  if (negado) {
    return (
      <div className="p-6 max-w-3xl">
        <Card>
          <CardHeader><CardTitle>Acesso restrito</CardTitle></CardHeader>
          <CardContent className="text-sm text-muted-foreground">Esta ferramenta é só para a equipe AcquaX.</CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-semibold">Gaveta de leituras antigas</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Leituras automáticas antigas ficam guardadas fora do sistema para ele ficar mais rápido. Ninguém vê o que está
          na gaveta até você restaurar. Leituras manuais e as usadas em relatórios nunca são guardadas.
        </p>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-lg">Resumo da gaveta</CardTitle></CardHeader>
        <CardContent>
          {carregando ? (
            <div className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Carregando...</div>
          ) : resumo.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum condomínio tem leituras guardadas.</p>
          ) : (
            <>
              <p className="text-sm mb-3">
                <strong>{resumo.length}</strong> {resumo.length === 1 ? 'condomínio tem' : 'condomínios têm'} leituras guardadas, total de <strong>{fmtNum(totalGeral)}</strong> leituras.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-muted-foreground border-b">
                      <th className="py-2 pr-3 font-medium">Condomínio</th>
                      <th className="py-2 pr-3 font-medium">Mais antigo</th>
                      <th className="py-2 pr-3 font-medium">Mais recente</th>
                      <th className="py-2 pr-3 font-medium text-right">Meses</th>
                      <th className="py-2 font-medium text-right">Leituras</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resumo.map((r) => (
                      <tr key={r.cid} className="border-b last:border-0">
                        <td className="py-2 pr-3">{r.name}</td>
                        <td className="py-2 pr-3">{fmtMes(r.de)}</td>
                        <td className="py-2 pr-3">{fmtMes(r.ate)}</td>
                        <td className="py-2 pr-3 text-right">{r.qtdMeses}</td>
                        <td className="py-2 text-right">{fmtNum(r.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg flex items-center gap-2"><Archive className="h-5 w-5" /> Guardar leituras na gaveta</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-[1fr_200px]">
            <div>
              <Label>Condomínio</Label>
              <select
                className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
                value={complexId}
                onChange={(e) => setComplexId(e.target.value)}
                disabled={!!ocupado}
              >
                <option value="">Selecione...</option>
                {complexes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <Label>Guardar leituras anteriores a</Label>
              <Input type="date" value={before} onChange={(e) => setBefore(e.target.value)} disabled={!!ocupado} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" onClick={verPrevia} disabled={!complexId || !!ocupado}>
              {ocupado === 'previa' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Ver quantas leituras
            </Button>
            <Button onClick={arquivar} disabled={!complexId || !!ocupado}>
              {ocupado === 'arquivar' && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Guardar na gaveta
            </Button>
            {previa !== null && <span className="text-sm">Até {fmtNum(previa)} leituras (as usadas em relatórios ficam).</span>}
            {progresso && <span className="text-sm text-muted-foreground">{progresso}</span>}
          </div>
          <p className="text-xs text-muted-foreground">Por segurança, só é possível guardar leituras com mais de 1 ano.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">O que está na gaveta</CardTitle></CardHeader>
        <CardContent>
          {carregando ? (
            <div className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Carregando...</div>
          ) : grupos.length === 0 ? (
            <p className="text-sm text-muted-foreground">A gaveta está vazia.</p>
          ) : (
            <div className="space-y-4">
              {grupos.map(([cid, g]) => (
                <details key={cid} className="rounded-md border p-3">
                  <summary className="cursor-pointer font-medium">
                    {g.name} <span className="text-sm text-muted-foreground font-normal">· {g.meses.length} meses · {fmtNum(g.total)} leituras</span>
                  </summary>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {g.meses.map((r) => {
                      const chave = `${cid}|${r.month}`;
                      return (
                        <div key={chave} className="flex items-center justify-between rounded border px-3 py-2 text-sm">
                          <span>{fmtMes(r.month)} · {fmtNum(r.count)}</span>
                          <Button size="sm" variant="ghost" onClick={() => restaurar(cid, r.month)} disabled={!!ocupado}>
                            {ocupado === chave ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                            <span className="ml-1">Restaurar</span>
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </details>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
