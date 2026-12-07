import { NextRequest, NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { validateUserSession } from '@/lib/users'
import { canRenameInComplex, loadComplexApartments } from '@/lib/apartment-rename-server'

// Modelo da troca de nomenclatura: uma linha por unidade do condomínio, já
// preenchida com bloco e nome atual; o usuário só preenche "Nome novo".
export async function POST(req: NextRequest): Promise<Response> {
    try {
        const { userId, error: sessionError, status: sessionStatus } = await validateUserSession(req)
        if (sessionError || !userId) return NextResponse.json({ error: sessionError || 'Sessão expirada. Entre de novo.' }, { status: sessionStatus || 401 })

        const { complexId } = await req.json().catch(() => ({}))
        if (!complexId) return NextResponse.json({ error: 'Selecione o condomínio.' }, { status: 400 })

        const access = await canRenameInComplex(userId, complexId)
        if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

        const apartments = await loadComplexApartments(complexId)
        if (apartments.length === 0) return NextResponse.json({ error: 'Este condomínio não tem unidades cadastradas.' }, { status: 404 })

        const rows: (string | null)[][] = [
            ['Bloco', 'Nome atual', 'Nome novo', 'ID (não alterar)'],
            ...apartments.map(a => [a.blockName ?? '', a.name, '', a.id]),
        ]
        const sheet = XLSX.utils.aoa_to_sheet(rows)
        sheet['!cols'] = [{ wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 40 }]
        sheet['!autofilter'] = { ref: `A1:D${rows.length}` }

        const instructions = XLSX.utils.aoa_to_sheet([
            ['Como usar'],
            ['1. Na aba "Unidades", preencha a coluna "Nome novo" só nas unidades que vão mudar de nome.'],
            ['2. Deixe "Nome novo" em branco para manter o nome atual.'],
            ['3. Não apague nem altere a coluna "ID" — é ela que liga a linha à unidade (medidores, leituras e relatórios continuam ligados).'],
            ['4. Pode trocar nomes entre unidades (ex.: 101 vira 102 e 102 vira 101); o sistema faz a troca de uma vez.'],
            ['5. Dois nomes iguais no mesmo bloco não são aceitos.'],
            ['6. Volte em Apartamentos → Renomear em massa e envie esta planilha. Você verá a prévia antes de confirmar.'],
        ])
        instructions['!cols'] = [{ wch: 110 }]

        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, sheet, 'Unidades')
        XLSX.utils.book_append_sheet(wb, instructions, 'Instruções')
        const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })

        const safeName = (access.complexName || 'condominio').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '')
        return new NextResponse(buffer, {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="renomear_unidades_${safeName}.xlsx"`,
            },
        })
    } catch (error) {
        console.error('[bulk-rename/template]', error)
        return NextResponse.json({ error: 'Erro ao gerar o modelo. Tente de novo.' }, { status: 500 })
    }
}
