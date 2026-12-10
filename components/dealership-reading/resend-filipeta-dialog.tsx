"use client"

import { useMemo, useState } from "react"
import { Loader2, Send } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"

type ReportRow = {
    id?: string
    apartment?: { name?: string | null; block?: { name?: string | null } | null } | null
}

/**
 * Reenvio INTENCIONAL da filipeta. A filipeta sai uma vez quando a conta é
 * gerada; reenviar só por aqui, escolhendo as unidades.
 */
export function ResendFilipetaDialog({ open, onOpenChange, reports }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    reports: ReportRow[]
}) {
    const { toast } = useToast()
    const [selected, setSelected] = useState<Set<string>>(new Set())
    const [filter, setFilter] = useState("")
    const [sending, setSending] = useState(false)

    // Só unidades com conta salva (sem id não há o que reenviar).
    const rows = useMemo(() => reports
        .filter(r => !!r.id)
        .map(r => ({
            id: r.id as string,
            block: r.apartment?.block?.name || "",
            unit: r.apartment?.name || "",
        })), [reports])
    const visible = rows.filter(r => {
        const f = filter.trim().toLowerCase()
        return !f || `${r.block} ${r.unit}`.toLowerCase().includes(f)
    })
    const allVisibleSelected = visible.length > 0 && visible.every(r => selected.has(r.id))

    const toggle = (id: string) => setSelected(prev => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id); else next.add(id)
        return next
    })
    const toggleVisible = () => setSelected(prev => {
        const next = new Set(prev)
        if (allVisibleSelected) visible.forEach(r => next.delete(r.id)); else visible.forEach(r => next.add(r.id))
        return next
    })

    const close = (value: boolean) => {
        if (!value) { setSelected(new Set()); setFilter("") }
        onOpenChange(value)
    }

    const send = async () => {
        setSending(true)
        try {
            const res = await fetch("/api/user/resend-filipeta", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reportIds: Array.from(selected) }),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(data?.error || "Erro ao reenviar")
            const extras = [
                data.semMedidor ? `${data.semMedidor} sem medidor do tipo da conta` : null,
                data.semEmail ? `${data.semEmail} sem e-mail cadastrado` : null,
            ].filter(Boolean).join(", ")
            toast({
                title: "Reenvio na fila",
                description: `${data.queued} e-mail(s) para ${data.units} unidade(s)${extras ? `. Não enviados: ${extras}` : ""}.`,
            })
            close(false)
        } catch (e) {
            toast({ title: "Erro ao reenviar", description: e instanceof Error ? e.message : String(e), variant: "destructive" })
        } finally {
            setSending(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent className="max-w-lg max-h-[85vh] flex flex-col">
                <DialogHeader>
                    <DialogTitle>Reenviar filipetas</DialogTitle>
                    <DialogDescription>
                        A filipeta é enviada uma vez, quando a conta é gerada. Use isto só para reenviar de propósito: escolha as unidades e confirme.
                    </DialogDescription>
                </DialogHeader>
                <input
                    value={filter}
                    onChange={e => setFilter(e.target.value)}
                    placeholder="Filtrar por bloco ou unidade"
                    className="h-9 rounded-md border px-2 text-sm"
                />
                <div className="flex items-center gap-2 text-sm py-1">
                    <Checkbox id="resend-all" checked={allVisibleSelected} onCheckedChange={toggleVisible} />
                    <label htmlFor="resend-all">Marcar {filter ? "as filtradas" : "todas"} ({visible.length})</label>
                </div>
                <div className="flex-1 overflow-y-auto border rounded-md divide-y min-h-[120px]">
                    {visible.length === 0 && <p className="p-3 text-sm text-muted-foreground">Nenhuma unidade com conta salva.</p>}
                    {visible.map(r => (
                        <label key={r.id} className="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer hover:bg-muted/50">
                            <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} />
                            <span>{r.block ? `Bloco ${r.block} · ` : ""}Unidade {r.unit}</span>
                        </label>
                    ))}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={() => close(false)} disabled={sending}>Cancelar</Button>
                    <Button onClick={send} disabled={sending || selected.size === 0}>
                        {sending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
                        Reenviar para {selected.size} unidade(s)
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
