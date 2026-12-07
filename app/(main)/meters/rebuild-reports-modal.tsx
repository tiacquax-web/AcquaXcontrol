"use client"

import { useEffect, useState } from "react"
import axios from "axios"
import { AlertCircle, Info, Loader2 } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import ComboboxComplex from "@/components/ComboboxComplex"
import { useToast } from "@/hooks/use-toast"
import { UTILITY_KEYS, UTILITY_LABELS, type UtilityKey } from "@/lib/utility-types"

interface Props {
    isOpen: boolean
    onClose: () => void
    initialComplex?: any
    initialUtility?: UtilityKey
}

type MonthSummary = {
    ym: string
    withReading: number
    withPhoto: number
    noPrevious: number
    withoutReading: number
    create: number
    complete: number
    ok: number
    hasDealershipReading: boolean
}

type Preview = {
    complexName: string
    utilityLabel: string
    months: MonthSummary[]
    totals: { apartmentsWithMeter: number; meters: number; readings: number; create: number; complete: number; ok: number }
}

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]
const ymLabel = (ym: string) => `${MESES[Number(ym.slice(5)) - 1]}/${ym.slice(0, 4)}`
const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`

function describeError(err: any): string {
    const status = err?.response?.status
    const msg = err?.response?.data?.error
    if (msg && typeof msg === "string") return msg
    if (status === 401) return "Sua sessão expirou. Entre de novo."
    if (status === 403) return "Você não tem permissão para alterar as contas deste condomínio."
    if (status === 504 || err?.code === "ECONNABORTED") return "O servidor demorou demais. Gere a prévia de novo: o que já foi feito não é repetido."
    if (!err?.response) return "Não foi possível falar com o servidor. Verifique a internet e tente de novo."
    return `Erro no servidor (código ${status}). Tente de novo; se continuar, avise o suporte.`
}

export default function RebuildReportsModal({ isOpen, onClose, initialComplex, initialUtility = "hot_water" }: Props) {
    const { toast } = useToast()
    const now = new Date()
    const [complex, setComplex] = useState<any | undefined>(initialComplex)
    const [utility, setUtility] = useState<UtilityKey>(initialUtility)
    const [from, setFrom] = useState(ymOf(new Date(now.getFullYear(), now.getMonth() - 11, 1)))
    const [to, setTo] = useState(ymOf(now))
    const [loading, setLoading] = useState(false)
    const [applying, setApplying] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [preview, setPreview] = useState<Preview | null>(null)

    useEffect(() => {
        if (isOpen) {
            setComplex(initialComplex)
            setUtility(initialUtility)
            setPreview(null)
            setError(null)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen])

    const loadPreview = async () => {
        if (!complex?.id) return
        setLoading(true)
        setError(null)
        try {
            const res = await axios.post("/api/user/meters/rebuild-reports", { complexId: complex.id, utility, from, to })
            setPreview(res.data)
        } catch (err: any) {
            setPreview(null)
            setError(describeError(err))
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        if (!isOpen || !complex?.id || !from || !to || from > to) { setPreview(null); return }
        const t = setTimeout(loadPreview, 300)
        return () => clearTimeout(t)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, complex?.id, utility, from, to])

    const handleApply = async () => {
        if (!complex?.id) return
        setApplying(true)
        setError(null)
        try {
            const res = await axios.post("/api/user/meters/rebuild-reports", { complexId: complex.id, utility, from, to, apply: true })
            toast({ title: "Contas montadas", description: `${res.data.created} conta(s) criada(s) e ${res.data.updated} completada(s) de ${UTILITY_LABELS[utility]} em ${complex.socialName}.` })
            await loadPreview()
        } catch (err: any) {
            setError(describeError(err))
        } finally {
            setApplying(false)
        }
    }

    const todo = preview ? preview.totals.create + preview.totals.complete : 0

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !applying) onClose() }}>
            <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Montar contas pelas leituras</DialogTitle>
                    <DialogDescription>
                        Cria as contas por unidade de um tipo usando as leituras já salvas nos medidores (leitura, foto e consumo do mês), sem planilha. Use depois de migrar o tipo dos medidores, para o Levantamento, a Filipeta e o gráfico mostrarem os meses que ficaram de fora.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-5">
                    <div className="grid grid-cols-1 sm:grid-cols-[2fr_1fr_1fr_1fr] gap-2 items-end">
                        <div className="space-y-1">
                            <Label className="text-xs">Condomínio</Label>
                            <ComboboxComplex setSelectedComplex={setComplex} complex={complex} autoSelectSingle={false} modal />
                        </div>
                        <div className="space-y-1">
                            <Label className="text-xs">Tipo</Label>
                            <Select value={utility} onValueChange={(v) => setUtility(v as UtilityKey)} disabled={applying}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {UTILITY_KEYS.map(k => <SelectItem key={k} value={k}>{UTILITY_LABELS[k]}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-1">
                            <Label className="text-xs">De</Label>
                            <Input type="month" value={from} onChange={e => setFrom(e.target.value)} disabled={applying} />
                        </div>
                        <div className="space-y-1">
                            <Label className="text-xs">Até</Label>
                            <Input type="month" value={to} onChange={e => setTo(e.target.value)} disabled={applying} />
                        </div>
                    </div>

                    {!complex?.id && <p className="text-sm text-muted-foreground">Escolha o condomínio.</p>}

                    {error && (
                        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 flex gap-2">
                            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" /> <span>{error}</span>
                        </div>
                    )}

                    {loading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Conferindo leituras...</div>}

                    {preview && !loading && (
                        <div className="space-y-4">
                            <div className="grid grid-cols-3 gap-3">
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold">{preview.totals.apartmentsWithMeter}</p>
                                    <p className="text-xs text-muted-foreground">Unidades com medidor {preview.utilityLabel}</p>
                                </div>
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold text-green-600">{preview.totals.create}</p>
                                    <p className="text-xs text-muted-foreground">Contas a criar</p>
                                </div>
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold text-blue-600">{preview.totals.complete}</p>
                                    <p className="text-xs text-muted-foreground">Contas a completar (sem leitura/foto)</p>
                                </div>
                            </div>

                            {preview.totals.apartmentsWithMeter === 0 && (
                                <p className="text-sm text-amber-700">Nenhum medidor {preview.utilityLabel} neste condomínio. Migre o tipo dos medidores primeiro.</p>
                            )}

                            <div className="max-h-80 overflow-auto rounded-md border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Mês</TableHead>
                                            <TableHead className="text-right">Com leitura</TableHead>
                                            <TableHead className="text-right">Com foto</TableHead>
                                            <TableHead className="text-right">Sem leitura</TableHead>
                                            <TableHead className="text-right">Criar</TableHead>
                                            <TableHead className="text-right">Completar</TableHead>
                                            <TableHead className="text-right">Já certas</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {preview.months.map(m => (
                                            <TableRow key={m.ym}>
                                                <TableCell className="text-sm">
                                                    {ymLabel(m.ym)}
                                                    {!m.hasDealershipReading && m.withReading > 0 && <span className="ml-1 text-xs text-muted-foreground">(sem conta da concessionária)</span>}
                                                </TableCell>
                                                <TableCell className="text-sm text-right">{m.withReading}{m.noPrevious > 0 && <span className="text-xs text-amber-700"> ({m.noPrevious} sem anterior)</span>}</TableCell>
                                                <TableCell className="text-sm text-right">{m.withPhoto}</TableCell>
                                                <TableCell className="text-sm text-right text-muted-foreground">{m.withoutReading}</TableCell>
                                                <TableCell className="text-sm text-right font-medium text-green-700">{m.create || ""}</TableCell>
                                                <TableCell className="text-sm text-right font-medium text-blue-700">{m.complete || ""}</TableCell>
                                                <TableCell className="text-sm text-right text-muted-foreground">{m.ok || ""}</TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>

                            <p className="text-xs text-muted-foreground flex gap-1">
                                <Info className="h-3 w-3 mt-0.5 shrink-0" />
                                O consumo é a leitura do mês menos a anterior. Valores em R$ de contas novas ficam zerados (não há planilha de onde tirar). Contas que já existem não são sobrescritas: só recebem a leitura/foto ou o consumo que faltam. Inclua um mês antes do período que você quer ver, para a leitura anterior aparecer.
                            </p>

                            <Button className="w-full" size="lg" onClick={handleApply} disabled={applying || todo === 0}>
                                {applying
                                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Montando contas...</>
                                    : todo === 0 ? "Nada a fazer nesse período" : `Confirmar: criar ${preview.totals.create} e completar ${preview.totals.complete} conta(s) de ${preview.utilityLabel}`}
                            </Button>
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
