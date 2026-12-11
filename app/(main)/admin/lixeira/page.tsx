'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { useDebounce } from '@/hooks/use-debounce';

type TrashType = 'meter' | 'apartment' | 'block';

interface Item {
  id: string;
  title: string;
  subtitle: string;
  complex: string | null;
  block: string | null;
  apartment: string | null;
  deletedAt: string | null;
  deletedBy: string | null;
}

const LABELS: Record<TrashType, { tab: string; nome: string }> = {
  meter: { tab: 'Medidores', nome: 'Chassi' },
  apartment: { tab: 'Apartamentos', nome: 'Apartamento' },
  block: { tab: 'Blocos', nome: 'Bloco' },
};

function fmtData(iso: string | null) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export default function LixeiraPage() {
  const { toast } = useToast();
  const [type, setType] = useState<TrashType>('meter');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 350);
  const [items, setItems] = useState<Item[]>([]);
  const [limit, setLimit] = useState(200);
  const [carregando, setCarregando] = useState(true);
  const [negado, setNegado] = useState(false);
  const [recuperando, setRecuperando] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const qs = new URLSearchParams({ type });
      if (debouncedSearch) qs.set('search', debouncedSearch);
      const res = await fetch(`/api/admin/trash?${qs}`);
      const json = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) { setNegado(true); return; }
      if (!res.ok) throw new Error(json.error || 'Erro');
      setItems(json.items || []);
      setLimit(json.limit || 200);
    } catch (e: any) {
      toast({ title: 'Erro', description: e.message, variant: 'destructive' });
    } finally {
      setCarregando(false);
    }
  }, [type, debouncedSearch, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  const recuperar = async (item: Item) => {
    const onde = [item.complex, item.block && `Bloco ${item.block}`, item.apartment && `Apto ${item.apartment}`].filter(Boolean).join(' · ');
    if (!window.confirm(`Recuperar ${LABELS[type].nome.toLowerCase()} ${item.title}?\n${onde}`)) return;
    setRecuperando(item.id);
    try {
      const res = await fetch('/api/admin/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, id: item.id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Erro ao recuperar');
      toast({ title: 'Recuperado', description: json.message });
      setItems((prev) => prev.filter((i) => i.id !== item.id));
    } catch (e: any) {
      toast({ title: 'Não foi possível recuperar', description: e.message, variant: 'destructive' });
    } finally {
      setRecuperando(null);
    }
  };

  if (negado) {
    return (
      <div className="p-6">
        <Card><CardContent className="py-10 text-center text-muted-foreground">Acesso restrito à equipe AcquaX.</CardContent></Card>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Trash2 className="h-5 w-5" /> Lixeira</CardTitle>
          <CardDescription>
            Itens excluídos, do mais recente para o mais antigo. Clique em Recuperar para trazer de volta.
            As leituras de um medidor excluído continuam guardadas e voltam junto com ele.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col md:flex-row gap-3 md:items-center md:justify-between">
            <Tabs value={type} onValueChange={(v) => setType(v as TrashType)}>
              <TabsList>
                {(Object.keys(LABELS) as TrashType[]).map((t) => (
                  <TabsTrigger key={t} value={t}>{LABELS[t].tab}</TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Input
              className="md:max-w-xs"
              placeholder={type === 'meter' ? 'Buscar por chassi ou local' : 'Buscar por nome'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {carregando ? (
            <div className="flex items-center gap-2 py-10 justify-center text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
            </div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center text-muted-foreground">Nada na lixeira.</div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{LABELS[type].nome}</TableHead>
                    <TableHead>Condomínio</TableHead>
                    {type !== 'block' && <TableHead>Bloco</TableHead>}
                    {type === 'meter' && <TableHead>Apartamento</TableHead>}
                    <TableHead>Excluído em</TableHead>
                    <TableHead>Por</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <div className="font-medium">{item.title}</div>
                        {item.subtitle && <div className="text-xs text-muted-foreground">{item.subtitle}</div>}
                      </TableCell>
                      <TableCell>{item.complex || '-'}</TableCell>
                      {type !== 'block' && <TableCell>{item.block || <span className="text-muted-foreground">sem bloco</span>}</TableCell>}
                      {type === 'meter' && <TableCell>{item.apartment || '-'}</TableCell>}
                      <TableCell className="whitespace-nowrap">{fmtData(item.deletedAt)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{item.deletedBy || '-'}</TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" disabled={recuperando === item.id} onClick={() => recuperar(item)}>
                          {recuperando === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                          <span className="ml-1">Recuperar</span>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {items.length >= limit && (
            <p className="text-xs text-muted-foreground">Mostrando os {limit} mais recentes. Use a busca para achar itens mais antigos.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
