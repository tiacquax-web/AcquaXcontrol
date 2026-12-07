"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import axios from "axios"
import * as XLSX from "xlsx"
import { AlertCircle, ArrowRight, CheckCircle2, Download, Loader2, MinusCircle, Upload } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import ComboboxComplex from "@/components/ComboboxComplex"
import { useToast } from "@/hooks/use-toast"
import type { RenameInputRow, RenameRowResult } from "@/lib/apartment-rename"

interface BulkRenameModalProps {
    isOpen: boolean
    onClose: () => void
    onDone?: () => void
    initialComplex?: any
}

type Preview = {
    rows: RenameRowResult[]
    summary: { rename: number; unchanged: number; skip: number; errors: number }
}

const normHeader = (h: unknown) => String(h ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim()

function describeError(err: any): string {
    const status = err?.response?.status
    const msg = err?.response?.data?.error
    if (msg && typeof msg === "string") return msg
    if (status === 401) return "Sua sessão expirou. Entre de novo."
    if (status === 403) return "Você não tem permissão para alterar as unidades deste condomínio."
    if (status === 504 || err?.code === "ECONNABORTED") return "O servidor demorou demais para responder. Nenhuma unidade foi alterada; tente de novo."
    if (!err?.response) return "Não foi possível falar com o servidor. Verifique a internet e tente de novo."
    return `Erro no servidor (código ${status}). Tente de novo; se continuar, avise o suporte.`
}

// Lê a planilha e localiza as colunas pelo cabeçalho.
async function parseSheet(file: File): Promise<RenameInputRow[]> {
    const wb = XLSX.read(await file.arrayBuffer())
    const sheetName = wb.SheetNames.find(n => normHeader(n) === "unidades") ?? wb.SheetNames[0]
    const data = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: "", raw: false }) as unknown[][]
    if (data.length === 0) throw new Error("A planilha está vazia.")

    const header = data[0].map(normHeader)
    const find = (...tests: ((h: string) => boolean)[]) => {
        for (const t of tests) { const i = header.findIndex(t); if (i !== -1) return i }
        return -1
    }
    const idIdx = find(h => h === "id" || h.startsWith("id "), h => h.startsWith("id"))
    const blockIdx = find(h => h.startsWith("bloco"))
    const newIdx = find(h => h.includes("novo") || h.includes("nova"))
    const curIdx = find(h => h.includes("atual"), h => h.startsWith("apartamento") || h.startsWith("unidade") || h === "nome")
    if (newIdx === -1) throw new Error('Não achei a coluna "Nome novo". Use o modelo baixado nesta tela.')
    if (idIdx === -1 && curIdx === -1) throw new Error('A planilha precisa da coluna "ID" (do modelo) ou "Nome atual".')

    const cell = (r: unknown[], i: number) => (i === -1 ? "" : String(r[i] ?? "").trim())
    return data.slice(1)
        .map((r, i) => ({
            line: i + 2,
            id: cell(r, idIdx) || null,
            block: cell(r, blockIdx) || null,
            currentName: cell(r, curIdx) || null,
            newName: cell(r, newIdx) || null,
        }))
        .filter(r => r.id || r.currentName || r.newName)
}

export default function BulkRenameModal({ isOpen, onClose, onDone, initialComplex }: BulkRenameModalProps) {
    const { toast } = useToast()
    const [complex, setComplex] = useState<any | undefined>(initialComplex)
    const [downloading, setDownloading] = useState(false)
    const [parsing, setParsing] = useState(false)
    const [applying, setApplying] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [fileName, setFileName] = useState<string | null>(null)
    const [inputRows, setInputRows] = useState<RenameInputRow[]>([])
    const [preview, setPreview] = useState<Preview | null>(null)
    const [onlyProblems, setOnlyProblems] = useState(false)
    const fileRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        if (isOpen) {
            setComplex(initialComplex)
            reset()
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen])

    const reset = () => {
        setError(null)
        setFileName(null)
        setInputRows([])
        setPreview(null)
        setOnlyProblems(false)
        if (fileRef.current) fileRef.current.value = ""
    }

    const handleComplex = (c: any) => {
        setComplex(c)
        reset()
    }

    const handleDownload = async () => {
        if (!complex?.id) return
        setDownloading(true)
        setError(null)
        try {
            const res = await axios.post("/api/user/apartments/bulk-rename/template", { complexId: complex.id }, { responseType: "blob" })
            const disposition = String(res.headers["content-disposition"] || "")
            const name = /filename="([^"]+)"/.exec(disposition)?.[1] || "renomear_unidades.xlsx"
            const url = window.URL.createObjectURL(new Blob([res.data]))
            const a = document.createElement("a")
            a.href = url
            a.download = name
            document.body.appendChild(a)
            a.click()
            a.remove()
            window.URL.revokeObjectURL(url)
        } catch (err: any) {
            // Resposta de erro vem como blob: converte para ler a mensagem.
            if (err?.response?.data instanceof Blob) {
                try { err.response.data = JSON.parse(await err.response.data.text()) } catch { /* ignora */ }
            }
            setError(describeError(err))
        } finally {
            setDownloading(false)
        }
    }

    const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0]
        if (!file || !complex?.id) return
        setError(null)
        setPreview(null)
        setFileName(file.name)
        setParsing(true)
        try {
            const rows = await parseSheet(file)
            if (rows.length === 0) throw new Error("Nenhuma linha preenchida na planilha.")
            const res = await axios.post("/api/user/apartments/bulk-rename", { complexId: complex.id, rows })
            setInputRows(rows)
            setPreview({ rows: res.data.rows, summary: res.data.summary })
            setOnlyProblems(res.data.summary.errors > 0)
        } catch (err: any) {
            setError(err?.response ? describeError(err) : (err?.message || "Erro ao ler a planilha. Verifique o formato."))
        } finally {
            setParsing(false)
        }
    }

    const handleApply = async () => {
        if (!complex?.id || !preview) return
        setApplying(true)
        setError(null)
        try {
            const res = await axios.post("/api/user/apartments/bulk-rename", { complexId: complex.id, rows: inputRows, apply: true })
            toast({ title: "Unidades renomeadas", description: `${res.data.renamed} unidade(s) com nome novo em ${complex.socialName}.` })
            onDone?.()
            onClose()
        } catch (err: any) {
            if (err?.response?.data?.rows) {
                setPreview({ rows: err.response.data.rows, summary: err.response.data.summary })
                setOnlyProblems(true)
            }
            setError(describeError(err))
        } finally {
            setApplying(false)
        }
    }

    const visibleRows = useMemo(() => {
        if (!preview) return []
        return onlyProblems ? preview.rows.filter(r => r.status === "error") : preview.rows.filter(r => r.status !== "skip")
    }, [preview, onlyProblems])

    const statusCell = (r: RenameRowResult) => {
        switch (r.status) {
            case "rename": return <span className="flex items-center gap-1 text-xs text-green-700"><CheckCircle2 className="h-4 w-4" /> Renomear</span>
            case "unchanged": return <span className="flex items-center gap-1 text-xs text-muted-foreground"><MinusCircle className="h-4 w-4" /> {r.message}</span>
            case "skip": return <span className="flex items-center gap-1 text-xs text-muted-foreground"><MinusCircle className="h-4 w-4" /> {r.message}</span>
            default: return <span className="flex items-start gap-1 text-xs text-red-600"><AlertCircle className="h-4 w-4 shrink-0" /> {r.message}</span>
        }
    }

    const canApply = !!preview && preview.summary.errors === 0 && preview.summary.rename > 0 && !applying

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !applying) onClose() }}>
            <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Renomear unidades em massa</DialogTitle>
                    <DialogDescription>
                        Troque a nomenclatura das unidades de um condomínio de uma vez. Medidores, leituras e relatórios continuam ligados às mesmas unidades.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-5">
                    <div className="space-y-2">
                        <p className="text-sm font-medium">1. Escolha o condomínio e baixe o modelo</p>
                        <div className="flex flex-col sm:flex-row gap-2">
                            <div className="flex-1">
                                <ComboboxComplex setSelectedComplex={handleComplex} complex={complex} autoSelectSingle={false} modal />
                            </div>
                            <Button variant="outline" onClick={handleDownload} disabled={!complex?.id || downloading}>
                                {downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                                Baixar modelo preenchido
                            </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            O modelo traz todas as unidades com bloco e nome atual. Preencha só a coluna <strong>Nome novo</strong> das unidades que mudam; deixe em branco as que ficam iguais. Não altere a coluna ID. Trocas entre unidades (ex.: 101 ↔ 102) são aceitas.
                        </p>
                    </div>

                    <div className="space-y-2">
                        <p className="text-sm font-medium">2. Envie a planilha preenchida</p>
                        <div className="flex items-center gap-2">
                            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleFile} />
                            <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={!complex?.id || parsing || applying}>
                                {parsing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                                {parsing ? "Conferindo planilha..." : "Escolher planilha"}
                            </Button>
                            {fileName && <span className="text-xs text-muted-foreground truncate">{fileName}</span>}
                        </div>
                    </div>

                    {error && (
                        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 flex gap-2">
                            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" /> <span>{error}</span>
                        </div>
                    )}

                    {preview && (
                        <div className="space-y-3">
                            <p className="text-sm font-medium">3. Confira a prévia</p>
                            <div className="grid grid-cols-3 gap-3">
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold text-green-600">{preview.summary.rename}</p>
                                    <p className="text-xs text-muted-foreground">Serão renomeadas</p>
                                </div>
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold text-gray-400">{preview.summary.unchanged + preview.summary.skip}</p>
                                    <p className="text-xs text-muted-foreground">Ficam iguais</p>
                                </div>
                                <div className="rounded-lg border p-3 text-center">
                                    <p className="text-xl font-bold text-red-500">{preview.summary.errors}</p>
                                    <p className="text-xs text-muted-foreground">Com erro</p>
                                </div>
                            </div>

                            {preview.summary.errors > 0 && (
                                <p className="text-xs text-red-600">
                                    Corrija as linhas com erro na planilha e envie de novo. A troca só é aplicada quando não houver nenhum erro, e é feita de uma vez (tudo ou nada).
                                </p>
                            )}

                            <div className="flex items-center justify-between">
                                <span className="text-xs text-muted-foreground">
                                    {onlyProblems ? "Mostrando só as linhas com erro" : "Mostrando as linhas preenchidas"}
                                </span>
                                {preview.summary.errors > 0 && (
                                    <Button variant="ghost" size="sm" onClick={() => setOnlyProblems(v => !v)}>
                                        {onlyProblems ? "Mostrar todas" : "Mostrar só erros"}
                                    </Button>
                                )}
                            </div>

                            <div className="max-h-80 overflow-auto rounded-md border">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead className="w-12">Linha</TableHead>
                                            <TableHead>Bloco</TableHead>
                                            <TableHead>Nome atual</TableHead>
                                            <TableHead></TableHead>
                                            <TableHead>Nome novo</TableHead>
                                            <TableHead>Situação</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {visibleRows.length === 0 ? (
                                            <TableRow>
                                                <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-6">
                                                    Nenhuma unidade com nome novo na planilha.
                                                </TableCell>
                                            </TableRow>
                                        ) : visibleRows.map(r => (
                                            <TableRow key={r.line} className={r.status === "error" ? "bg-red-50/60" : undefined}>
                                                <TableCell className="text-xs text-muted-foreground">{r.line}</TableCell>
                                                <TableCell className="text-sm">{r.block || "—"}</TableCell>
                                                <TableCell className="text-sm">{r.currentName || "—"}</TableCell>
                                                <TableCell><ArrowRight className="h-3 w-3 text-muted-foreground" /></TableCell>
                                                <TableCell className="text-sm font-medium">{r.newName || "—"}</TableCell>
                                                <TableCell>{statusCell(r)}</TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>

                            <Button className="w-full" size="lg" onClick={handleApply} disabled={!canApply}>
                                {applying
                                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Renomeando...</>
                                    : `Confirmar e renomear ${preview.summary.rename} unidade(s)`}
                            </Button>
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
