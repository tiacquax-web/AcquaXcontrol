// Troca de nomenclatura de unidades em massa (por planilha).
//
// Lógica pura (sem banco) para validar as linhas da planilha contra as
// unidades atuais do condomínio e montar o plano de renomeação. Medidores,
// leituras e relatórios apontam para o id da unidade, então trocar o nome
// não desfaz nenhum vínculo.

export type RenameApartment = {
    id: string
    name: string
    blockId: string | null
    blockName: string | null
}

export type RenameInputRow = {
    line: number          // número da linha na planilha (para mostrar ao usuário)
    id?: string | null    // id da unidade (coluna "ID" do modelo)
    block?: string | null // nome do bloco
    currentName?: string | null
    newName?: string | null
}

export type RenameRowStatus = 'rename' | 'unchanged' | 'skip' | 'error'

export type RenameRowResult = {
    line: number
    apartmentId: string | null
    block: string
    currentName: string
    newName: string
    status: RenameRowStatus
    message: string
}

export type RenamePlanItem = { id: string; from: string; to: string; blockId: string | null }

export type RenameValidation = {
    rows: RenameRowResult[]
    plan: RenamePlanItem[]
    summary: { rename: number; unchanged: number; skip: number; errors: number }
}

const norm = (s: string | null | undefined) => String(s ?? '').trim()
// Comparação "humana" de nomes: ignora maiúsculas/minúsculas e espaços extras.
const key = (s: string | null | undefined) => norm(s).replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR')
const scopeKey = (blockId: string | null) => blockId ?? '__sem_bloco__'

export const NAME_MAX_LENGTH = 60

export function validateRename(apartments: RenameApartment[], input: RenameInputRow[]): RenameValidation {
    const byId = new Map(apartments.map(a => [a.id, a]))
    // bloco+nome atual → unidades (lista para detectar ambiguidade)
    const byBlockAndName = new Map<string, RenameApartment[]>()
    for (const a of apartments) {
        const k = `${key(a.blockName)}|${key(a.name)}`
        const list = byBlockAndName.get(k) ?? []
        list.push(a)
        byBlockAndName.set(k, list)
    }

    const rows: RenameRowResult[] = []
    const seenApartment = new Map<string, number>() // apartmentId → linha onde apareceu

    for (const r of input) {
        const base: RenameRowResult = {
            line: r.line,
            apartmentId: null,
            block: norm(r.block),
            currentName: norm(r.currentName),
            newName: norm(r.newName).replace(/\s+/g, ' '),
            status: 'error',
            message: '',
        }

        // Localiza a unidade: pelo ID do modelo; se não houver, por bloco + nome atual.
        let apt: RenameApartment | undefined
        const id = norm(r.id)
        if (id) {
            apt = byId.get(id)
            if (!apt) {
                rows.push({ ...base, message: 'ID da unidade não pertence a este condomínio (ou a unidade foi excluída). Baixe o modelo de novo.' })
                continue
            }
        } else {
            if (!base.currentName) {
                if (!base.newName) { rows.push({ ...base, status: 'skip', message: 'Linha vazia' }); continue }
                rows.push({ ...base, message: 'Informe o nome atual da unidade (ou use o modelo baixado, que já traz o ID).' })
                continue
            }
            const found = byBlockAndName.get(`${key(base.block)}|${key(base.currentName)}`) ?? []
            if (found.length === 0) {
                rows.push({ ...base, message: `Unidade "${base.currentName}"${base.block ? ` no bloco "${base.block}"` : ' sem bloco'} não encontrada neste condomínio.` })
                continue
            }
            if (found.length > 1) {
                rows.push({ ...base, message: `Há mais de uma unidade "${base.currentName}" neste bloco. Use o modelo baixado (com a coluna ID).` })
                continue
            }
            apt = found[0]
        }

        const row: RenameRowResult = { ...base, apartmentId: apt.id, block: apt.blockName ?? '', currentName: apt.name }

        const prev = seenApartment.get(apt.id)
        if (prev !== undefined) {
            rows.push({ ...row, message: `A mesma unidade já aparece na linha ${prev}.` })
            continue
        }
        seenApartment.set(apt.id, r.line)

        if (!row.newName) { rows.push({ ...row, status: 'skip', message: 'Sem nome novo — fica como está' }); continue }
        if (row.newName === apt.name) { rows.push({ ...row, status: 'unchanged', message: 'Nome novo igual ao atual' }); continue }
        if (row.newName.length > NAME_MAX_LENGTH) { rows.push({ ...row, message: `Nome novo muito longo (máx. ${NAME_MAX_LENGTH} caracteres).` }); continue }

        rows.push({ ...row, status: 'rename', message: '' })
    }

    // Estado final de cada bloco: quem é renomeado assume o nome novo, os
    // demais continuam com o nome atual. Isso já cobre trocas em cadeia
    // (101→102 e 102→101): só há conflito se dois nomes FINAIS coincidirem.
    const finalName = new Map<string, string>()
    for (const a of apartments) finalName.set(a.id, a.name)
    for (const row of rows) if (row.status === 'rename' && row.apartmentId) finalName.set(row.apartmentId, row.newName)

    const holders = new Map<string, RenameApartment[]>() // bloco|nome final → unidades
    for (const a of apartments) {
        const k = `${scopeKey(a.blockId)}|${key(finalName.get(a.id))}`
        const list = holders.get(k) ?? []
        list.push(a)
        holders.set(k, list)
    }
    const lineOf = new Map<string, number>()
    for (const row of rows) if (row.apartmentId) lineOf.set(row.apartmentId, row.line)

    for (const row of rows) {
        if (row.status !== 'rename' || !row.apartmentId) continue
        const apt = byId.get(row.apartmentId)!
        const others = (holders.get(`${scopeKey(apt.blockId)}|${key(row.newName)}`) ?? []).filter(o => o.id !== apt.id)
        if (others.length === 0) continue
        const o = others[0]
        const oLine = lineOf.get(o.id)
        const where = apt.blockName ? `no bloco "${apt.blockName}"` : 'entre as unidades sem bloco'
        row.status = 'error'
        row.message = oLine !== undefined && finalName.get(o.id) !== o.name
            ? `Nome "${row.newName}" repetido ${where}: a linha ${oLine} também renomeia para ele.`
            : `Nome "${row.newName}" repetido ${where}: a unidade "${o.name}" já usa esse nome${oLine !== undefined ? '' : ' e não está sendo renomeada'}.`
    }

    const plan: RenamePlanItem[] = rows
        .filter(r => r.status === 'rename' && r.apartmentId)
        .map(r => {
            const a = byId.get(r.apartmentId!)!
            return { id: a.id, from: a.name, to: r.newName, blockId: a.blockId }
        })

    const summary = {
        rename: rows.filter(r => r.status === 'rename').length,
        unchanged: rows.filter(r => r.status === 'unchanged').length,
        skip: rows.filter(r => r.status === 'skip').length,
        errors: rows.filter(r => r.status === 'error').length,
    }
    return { rows, plan, summary }
}

// Unidades que precisam de um nome provisório antes do nome final, porque o
// nome novo ainda está em uso por outra unidade do mesmo bloco que também
// será renomeada (troca em cadeia). Sem isso o índice único (nome, bloco)
// recusaria a gravação no meio do caminho.
export function needsTemporaryName(plan: RenamePlanItem[]): Set<string> {
    const vacated = new Set(plan.map(p => `${scopeKey(p.blockId)}|${p.from}`))
    return new Set(plan.filter(p => vacated.has(`${scopeKey(p.blockId)}|${p.to}`)).map(p => p.id))
}
