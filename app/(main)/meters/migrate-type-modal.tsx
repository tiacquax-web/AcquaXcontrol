"use client"

import { useEffect, useMemo, useState } from "react"
import axios from "axios"
import { AlertCircle, ArrowRight, Info, Loader2, RefreshCw, Search } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import ComboboxComplex from "@/components/ComboboxComplex"
import { useToast } from "@/hooks/use-toast"
import { UTILITY_KEYS, UTILITY_LABELS, type UtilityKey } from "@/lib/utility-types"

interface MigrateTypeModalProps {
    isOpen: boolean
    onClose: () => void
    onDone?: () => void
    initialComplex?: any
}

type MeterRow = {
    id: string
    register: string
    status: string
    location: string | null
    block: string | null
    apartment: string | null
    typeName: string
    readings: number
}

type Preview = {
    complexName: string
    fromLabel: string
    toLabel: string
    targetTypeMeter: { name: string; acronym: string; willCreate: boolean }
    meters: MeterRow[]
    metersAlreadyTo: number
    bills: { dealershipReadings: number; reports: number; reportConflicts: number }
}

function describeError(err: any): string {
    const status = err?.response?.status
    const msg = err?.response?.data?.error
    if (msg && typeof msg === "string") return msg
    if (status === 401) return "Sua sessão expirou. Entre de novo."
    if (status === 403) return "Você não tem permissão para alterar os medidores deste condomínio."
    if (status === 504 || err?.code === "ECONNABORTED") return "O servidor demorou demais para responder. Gere a prévia de novo: o que já foi migrado não é repetido."
    if (!err?.response) return "Não foi possível falar com o servidor. Verifique a internet e tente de novo."
    return `Erro no servidor (código ${status}). Tente de novo; se continuar, avise o suporte.`
}

const norm = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim()

export default function MigrateTypeModal({ isOpen, onClose, onDone, initialComplex }: MigrateTypeModalProps) {
    const { toast } = useToast()
    const [complex, setComplex] = useState<any | undefined>(initialComplex)
    const [from, setFrom] = useState<UtilityKey>("gas")
    const [to, setTo] = useState<UtilityKey>("hot_water")
    const [loading, setLoading] = useState(false)
    const [applying, setApplying] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [preview, setPreview] = useState<Preview | null>(null)
    const [selected, setSelected] = useState<Set<string>>(new Set())
    const [includeBills, setIncludeBills] = useState(false)
    const [search, setSearch] = useState("")

    useEffect(() => {
        if (isOpen) {
            setComplex(initialComplex)
            setPreview(null)
            setError(null)
            setSelected(new Set())
            setIncludeBills(false)
            setSearch("")
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen])

    const loadPreview = async (c = complex, f = from, t = to) => {
        if (!c?.id || f === t) { setPreview(null); return }
        setLoading(true)
        setError(null)
        try {
            const res = await axios.post("/api/user/meters/migrate-type", { complexId: c.id, from: f, to: t })
            setPreview(res.data)
            // Padrão: todos selecionados (caso mais comum: o condomínio inteiro foi cadastrado errado).
            setSelected(new Set((res.data.meters as MeterRow[]).map(m => m.id)))
            setIncludeBills(false)
        } catch (err: any) {
            setPreview(null)
            setError(describeError(err))
        } finally {
            setLoading(false)
        }
    }

    // Recarrega a prévia ao trocar condomínio ou tipos.
    useEffect(() => {
        if (!isOpen) return
        if (from === to) { setPreview(null); setError("O tipo novo precisa ser diferente do atual."); return }
        loadPreview(complex, from, to)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, complex?.id, from, to])

    const visibleMeters = useMemo(() => {
        if (!preview) return []
        const q = norm(search)
        if (!q) return preview.meters
        return preview.meters.filter(m => [m.register, m.block, m.apartment, m.location].some(v => norm(v).includes(q)))
    }, [preview, search])

    const allSelected = !!preview && selected.size === preview.meters.length
    const allVisibleSelected = visibleMeters.length > 0 && visibleMeters.every(m => selected.has(m.id))
    const totalBills = preview ? preview.bills.dealershipReadings + preview.bills.reports : 0
    const selectedReadings = preview ? preview.meters.filter(m => selected.has(m.id)).reduce((s, m) => s + m.readings, 0) : 0

    // Contas só podem mudar junto com todos os medidores do tipo atual.
    useEffect(() => { if (!allSelected) setIncludeBills(false) }, [allSelected])

    const toggle = (id: string) => setSelected(prev => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id); else next.add(id)
        return next
    })
    const toggleVisible = () => setSelected(prev => {
        const next = new Set(prev)
        if (allVisibleSelected) visibleMeters.forEach(m => next.delete(m.id))
        else visibleMeters.forEach(m => next.add(m.id))
        return next
    })

    const canApply = !!preview && !applying && !loading && (selected.size > 0 || (includeBills && totalBills > 0))

    const handleApply = async () => {
        if (!complex?.id || !preview) return
        setApplying(true)
        setError(null)
        try {
            const res = await axios.post("/api/user/meters/migrate-type", {
                complexId: complex.id, from, to, apply: true, includeBills,
                meterIds: Array.from(selected),
            })
            const d = res.data
            const parts = [`${d.metersUpdated} medidor(es) agora são ${UTILITY_LABELS[to]}`]
            if (includeBills) parts.push(`${d.dealershipReadingsUpdated} conta(s) da concessionária e ${d.reportsUpdated} conta(s) por unidade atualizadas`)
            toast({ title: "Tipo migrado", description: `${parts.join("; ")}. Chassi, leituras e histórico continuam iguais. Se o Levantamento ficar vazio, use "Contas pelas leituras".` })
            onDone?.()
            await loadPreview()
        } catch (err: any) {
            setError(describeError(err))
        } finally {
            setApplying(false)
        }
    }

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !applying) onClose() }}>
            <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Migrar tipo de medidor</DialogTitle>
                    <DialogDescription>
                        Troque o tipo de medição dos medidores de um condomínio (ex.: Gás para Água Quente). Chassi, unidade, leituras, histórico e vínculos continuam os mesmos: só o tipo muda.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-5">
                    <div className="grid grid-cols-1 sm:grid-cols-[2fr_1fr_auto_1fr] gap-2 items-end">
                        <div className="space-y-1">
                            <Label className="text-xs">Condomínio</Label>
                            <ComboboxComplex setSelectedComplex={setComplex} complex={complex} autoSelectSingle={false} modal />
                        </div>
                        <div className="space-y-1">
                            <Label className="text-xs">Tipo atual</Label>
                            <Select value={from} onValueChange={(v) => setFrom(v as UtilityKey)} disabled={applying}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {UTILITY_KEYS.map(k => <SelectItem key={k} value={k}>{UTILITY_LABELS[k]}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </div>
                        <ArrowRight className="h-4 w-4 text-muted-foreground mb-3 hidden sm:block" />
                        <div className="space-y-1">
                            <Label className="text-xs">Tipo novo</Label>
                            <Select value={to} onValueChange={(v) => setTo(v as UtilityKey)} disabled={applying}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {UTILITY_KEYS.map(k => <SelectItem key={k} value={k} disabled={k === from}>{UTILITY_LABELS[k]}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>

                    {!complex?.id && <p className="text-sm text-muted-foreground">Escolha o condomínio para ver os medidores.</p>}

                    {error && (
                        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 flex gap-2">
                            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" /> <span>{error}</span>
                        </div>
                    )}

                    {loading && (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Buscando medidores...</div>
                    )}

                    {preview && !loading && (
                        <div className="space-y-4">
                            <div className="grid grid-cols-3 gap-3">
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold">{preview.meters.length}</p>
                                    <p className="text-xs text-muted-foreground">Medidores {preview.fromLabel}</p>
                                </div>
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold text-blue-600">{selected.size}</p>
                                    <p className="text-xs text-muted-foreground">Selecionados para {preview.toLabel}</p>
                                </div>
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold text-green-600">{selectedReadings.toLocaleString("pt-BR")}</p>
                                    <p className="text-xs text-muted-foreground">Leituras preservadas</p>
                                </div>
                            </div>

                            {preview.targetTypeMeter.willCreate && (
                                <p className="text-xs text-muted-foreground flex gap-1">
                                    <Info className="h-3 w-3 mt-0.5 shrink-0" /> O tipo de medidor &quot;{preview.targetTypeMeter.name}&quot; ({preview.targetTypeMeter.acronym}) ainda não existe e será criado.
                                </p>
                            )}

                            {preview.meters.length === 0 ? (
                                <p className="text-sm text-muted-foreground">
                                    Nenhum medidor {preview.fromLabel} em {preview.complexName}.
                                    {preview.metersAlreadyTo > 0 && ` Já há ${preview.metersAlreadyTo} medidor(es) ${preview.toLabel}.`}
                                </p>
                            ) : (
                                <>
                                    <div className="flex items-center gap-2">
                                        <div className="relative flex-1">
                                            <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                                            <Input className="pl-8" placeholder="Filtrar por bloco, unidade ou chassi" value={search} onChange={e => setSearch(e.target.value)} />
                                        </div>
                                        <Button variant="outline" size="sm" onClick={toggleVisible}>
                                            {allVisibleSelected ? "Desmarcar" : "Marcar"} {search ? "filtrados" : "todos"}
                                        </Button>
                                        <Button variant="ghost" size="icon" title="Atualizar" onClick={() => loadPreview()} disabled={applying}>
                                            <RefreshCw className="h-4 w-4" />
                                        </Button>
                                    </div>

                                    <div className="max-h-80 overflow-auto rounded-md border">
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="w-10">
                                                        <Checkbox checked={allVisibleSelected} onCheckedChange={toggleVisible} aria-label="Marcar todos" />
                                                    </TableHead>
                                                    <TableHead>Bloco</TableHead>
                                                    <TableHead>Unidade</TableHead>
                                                    <TableHead>Chassi</TableHead>
                                                    <TableHead>Tipo</TableHead>
                                                    <TableHead></TableHead>
                                                    <TableHead>Novo tipo</TableHead>
                                                    <TableHead className="text-right">Leituras</TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {visibleMeters.map(m => (
                                                    <TableRow key={m.id} className="cursor-pointer" onClick={() => toggle(m.id)}>
                                                        <TableCell onClick={e => e.stopPropagation()}>
                                                            <Checkbox checked={selected.has(m.id)} onCheckedChange={() => toggle(m.id)} />
                                                        </TableCell>
                                                        <TableCell className="text-sm">{m.block || "—"}</TableCell>
                                                        <TableCell className="text-sm">{m.apartment || "—"}</TableCell>
                                                        <TableCell className="text-sm font-mono">
                                                            {m.register}
                                                            {m.status !== "Ativo" && <span className="ml-1 text-xs text-muted-foreground">({m.status})</span>}
                                                        </TableCell>
                                                        <TableCell className="text-sm text-muted-foreground">{m.typeName}</TableCell>
                                                        <TableCell><ArrowRight className="h-3 w-3 text-muted-foreground" /></TableCell>
                                                        <TableCell className="text-sm font-medium">{selected.has(m.id) ? preview.targetTypeMeter.name : <span className="text-muted-foreground">fica {m.typeName}</span>}</TableCell>
                                                        <TableCell className="text-sm text-right">{m.readings.toLocaleString("pt-BR")}</TableCell>
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>
                                    </div>
                                </>
                            )}

                            {totalBills > 0 && (
                                <div className="rounded-md border p-3 space-y-2">
                                    <div className="flex items-start gap-2">
                                        <Checkbox id="include-bills" checked={includeBills} disabled={!allSelected} onCheckedChange={(v) => setIncludeBills(v === true)} className="mt-0.5" />
                                        <Label htmlFor="include-bills" className="text-sm font-normal leading-snug">
                                            Mudar também as contas já lançadas como {preview.fromLabel} neste condomínio para {preview.toLabel}
                                            {" "}({preview.bills.dealershipReadings} conta(s) da concessionária e {preview.bills.reports} conta(s) por unidade), com os valores de consumo e R$ preservados.
                                        </Label>
                                    </div>
                                    <p className="text-xs text-muted-foreground">
                                        {allSelected
                                            ? "Deixe desmarcado se o condomínio tem mesmo contas de " + preview.fromLabel + " (por exemplo, se só parte dos medidores estava errada)."
                                            : "Disponível só quando todos os medidores " + preview.fromLabel + " do condomínio estão selecionados."}
                                    </p>
                                    {preview.bills.reportConflicts > 0 && (
                                        <p className="text-xs text-amber-700">
                                            {preview.bills.reportConflicts} conta(s) por unidade ficam como {preview.fromLabel} porque a unidade já tem conta de {preview.toLabel} no mesmo mês.
                                        </p>
                                    )}
                                </div>
                            )}

                            <Button className="w-full" size="lg" onClick={handleApply} disabled={!canApply}>
                                {applying
                                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Migrando...</>
                                    : selected.size > 0
                                        ? `Confirmar: ${selected.size} medidor(es) de ${preview.fromLabel} para ${preview.toLabel}`
                                        : `Confirmar: mudar as contas para ${preview.toLabel}`}
                            </Button>
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
