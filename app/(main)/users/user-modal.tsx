"use client"

import type React from "react"

import { useState, useEffect } from "react"
import { format } from "date-fns"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { User, Company, Complex, Block, Apartment, RoleAssignment } from "@prisma/client"
import { useRoleAssignmentMutations, useRoleAssignments } from "@/hooks/useRoleAssignments"
import { Loader2, X, CheckCircle2, RefreshCw, KeyRound, AlertTriangle, Copy } from "lucide-react"
import { useRoles } from "@/hooks/useRoles"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ContextType, Role } from "@prisma/client"
import ComplexesCombobox from "@/components/ComboboxComplex"
import BlocksCombobox from "@/components/ComboboxBlock"
import SelectApartment from "@/components/ComboboxApartment"
import SelectCompany from "@/components/ComboboxCompany"
import { mapContextType } from "@/types/types"
import { Separator } from "@/components/ui/separator"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Skeleton } from "@/components/ui/skeleton"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { useComplexes } from "@/hooks/useComplexes"
import { Alert, AlertDescription } from "@/components/ui/alert"
import axios from "axios"

interface UserModalProps {
    isOpen: boolean
    onClose: () => void
    onSave: (user: Partial<User>) => void
    user: User | undefined
    handleDeleteRoleAssignment: (roleAssignmentId: string) => Promise<void>
    openTab?: string
}

export default function UserModal({ isOpen, onClose, onSave, user, handleDeleteRoleAssignment, openTab = 'basic' }: UserModalProps) {
    const [formData, setFormData] = useState<Partial<User>>({
        name: "",
        email: "",
        password: "",
        telephone: "",
        cell: "",
        documentPerson: "",
        photo: "",
    })
    const userExists = !!user?.id

    useEffect(() => {
        if (user) {
            setFormData({
                ...user,
                password: "", // Reset password field for security
            })
        } else {
            setFormData({
                name: "",
                email: "",
                password: "",
                telephone: "",
                cell: "",
                documentPerson: "",
                photo: "",
            })
        }
    }, [user, isOpen])

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const { name, value } = e.target
        setFormData((prev) => ({ ...prev, [name]: value }))
    }

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault()
        onSave(formData)
    }

    return (
        <Dialog open={isOpen} onOpenChange={onClose}>
            <DialogContent className="sm:max-w-[700px] max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{userExists ? "Editar Usuário" : "Novo Usuário"}</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleSubmit}>
                    <Tabs defaultValue={openTab}>
                        <TabsList className={`grid w-full ${userExists ? 'grid-cols-4' : 'grid-cols-3'}`}> 
                            <TabsTrigger value="basic">Informações Básicas</TabsTrigger>
                            <TabsTrigger value="contact">Contato</TabsTrigger>
                            <TabsTrigger value="roles">Papéis</TabsTrigger>
                            {userExists && <TabsTrigger value="security">Segurança</TabsTrigger>}
                        </TabsList>

                        <TabsContent value="basic" className="space-y-4 mt-4">
                            <div className="grid grid-cols-1 gap-4">
                                <div className="space-y-2">
                                    <Label htmlFor="name">
                                        Nome <span className="text-red-500">*</span>
                                    </Label>
                                    <Input
                                        id="name"
                                        name="name"
                                        value={formData.name || ""}
                                        onChange={handleChange}
                                        required
                                    />
                                </div>

                                <div className="space-y-2">
                                    <Label htmlFor="email">
                                        E-mail <span className="text-red-500">*</span>
                                    </Label>
                                    <Input
                                        id="email"
                                        name="email"
                                        type="email"
                                        value={formData.email || ""}
                                        onChange={handleChange}
                                        required
                                    />
                                </div>

                                {!userExists && (
                                    <div className="space-y-2">
                                        <Label htmlFor="password">
                                            Senha <span className="text-red-500">*</span>
                                        </Label>
                                        <Input
                                            id="password"
                                            name="password"
                                            type="password"
                                        autoComplete="new-password"
                                            value={formData.password || ""}
                                            onChange={handleChange}
                                            required
                                        />
                                    </div>
                                )}

                                <div className="space-y-2">
                                    <Label htmlFor="documentPerson">Documento</Label>
                                    <Input
                                        id="documentPerson"
                                        name="documentPerson"
                                        value={formData.documentPerson || ""}
                                        onChange={handleChange}
                                    />
                                </div>

                                {userExists && (user as any)?.updatedAt && (
                                    <div className="rounded-md border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                                        <span className="font-medium text-foreground">Última atualização: </span>
                                        {format(new Date((user as any).updatedAt), "dd/MM/yyyy 'às' HH:mm")}
                                        {(user as any).updatedBySelf
                                            ? ' — pelo próprio usuário'
                                            : (user as any).updatedByName
                                                ? ` — por ${(user as any).updatedByName}`
                                                : ' — autor não registrado'}
                                    </div>
                                )}
                            </div>
                        </TabsContent>

                        <TabsContent value="contact" className="space-y-4 mt-4">
                            <div className="grid grid-cols-1 gap-4">
                                <div className="space-y-2">
                                    <Label htmlFor="telephone">Telefone</Label>
                                    <Input
                                        id="telephone"
                                        name="telephone"
                                        value={formData.telephone || ""}
                                        onChange={handleChange}
                                    />
                                </div>

                                <div className="space-y-2">
                                    <Label htmlFor="cell">Celular</Label>
                                    <Input
                                        id="cell"
                                        name="cell"
                                        value={formData.cell || ""}
                                        onChange={handleChange}
                                    />
                                </div>

                                <div className="space-y-2">
                                    <Label htmlFor="photo">Foto (URL)</Label>
                                    <Input
                                        id="photo"
                                        name="photo"
                                        value={formData.photo || ""}
                                        onChange={handleChange}
                                    />
                                </div>
                            </div>
                        </TabsContent>

                        {userExists &&
                            <TabsContent value="roles" className="space-y-4 mt-4">
                                <div className="grid grid-cols-1 gap-4">
                                    <div className="space-y-2">
                                        {user?.id && <ManageUserRoles user={user} handleDeleteRoleAssignment={handleDeleteRoleAssignment} />}
                                    </div>
                                </div>
                            </TabsContent>
                        }

                        {!userExists &&
                            <TabsContent value="roles" className="space-y-4 mt-4">
                                <div className="grid grid-cols-1 gap-4">
                                    <div className="space-y-2">
                                        <p className="text-center">Após criar o usuário, você poderá atribuir papéis a ele.</p>
                                    </div>
                                </div>
                            </TabsContent>
                        }

                        <TabsContent value="security" className="space-y-4 mt-4">
                            <div className="grid grid-cols-1 gap-4">
                                <div className="space-y-2">
                                    <Label htmlFor="password"><u>Nova</u> Senha</Label>
                                    <Input
                                        id="password"
                                        name="password"
                                        type="password"
                                        autoComplete="new-password"
                                        placeholder="Deixe em branco se não deseja alterar"
                                        value={formData.password || ""}
                                        onChange={handleChange}
                                    />
                                </div>
                                <Separator />
                                {user?.id && <ResetUserSection userId={user.id} userName={user.name} />}
                            </div>
                        </TabsContent>

                    </Tabs>
                    <DialogFooter className="mt-6">
                        <Button type="button" variant="outline" onClick={onClose}>
                            Cancelar
                        </Button>
                        <Button type="submit">{userExists ? "Atualizar" : "Criar"} Usuário</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}

// ─── ResetUserSection ─────────────────────────────────────────────────────────
function ResetUserSection({ userId, userName }: { userId: string; userName: string | null }) {
    const { toast } = useToast()
    const [open, setOpen] = useState(false)
    const [loading, setLoading] = useState(false)
    const [newPassword, setNewPassword] = useState('')
    const [tempPassword, setTempPassword] = useState<string | null>(null)
    const [copied, setCopied] = useState(false)

    const handleReset = async () => {
        setLoading(true)
        try {
            const res = await axios.post(`/api/user/users/${userId}/reset`, {
                newPassword: newPassword.trim() || undefined,
                mustUpdateCredentials: true,
            })
            const { tempPassword: tp } = res.data
            setTempPassword(tp || newPassword.trim() || null)
            setNewPassword('')
            toast({ title: 'Usuário redefinido', description: 'O acesso do usuário foi restaurado com sucesso.' })
        } catch (err: any) {
            const msg = err?.response?.data?.error || 'Erro ao redefinir usuário'
            toast({ title: 'Erro', description: msg, variant: 'destructive' })
        } finally {
            setLoading(false)
        }
    }

    const handleCopy = () => {
        if (!tempPassword) return
        navigator.clipboard.writeText(tempPassword)
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
    }

    const handleClose = () => {
        setOpen(false)
        setNewPassword('')
        setTempPassword(null)
        setCopied(false)
    }

    return (
        <>
            <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-3">
                <div className="flex items-start gap-3">
                    <RefreshCw className="h-5 w-5 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                    <div className="flex-1">
                        <p className="font-semibold text-amber-900 dark:text-amber-200 text-sm">Redefinir / Restaurar Usuário</p>
                        <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">
                            Redefine a senha e força a troca de credenciais no próximo acesso.
                            Utilize caso o usuário esteja bloqueado ou tenha perdido o acesso.
                        </p>
                    </div>
                </div>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="border-amber-400 dark:border-amber-600 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50"
                    onClick={() => setOpen(true)}
                >
                    <KeyRound className="h-4 w-4 mr-2" />
                    Redefinir Usuário
                </Button>
            </div>

            <Dialog open={open} onOpenChange={handleClose}>
                <DialogContent className="sm:max-w-[440px]">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <RefreshCw className="h-5 w-5 text-amber-500" />
                            Redefinir Usuário
                        </DialogTitle>
                        <DialogDescription>
                            Restaurar acesso de <strong>{userName || 'usuário'}</strong>.
                            O usuário será obrigado a trocar a senha no próximo login.
                        </DialogDescription>
                    </DialogHeader>

                    {tempPassword ? (
                        /* ── Resultado: mostrar senha temporária ── */
                        <div className="space-y-4 py-2">
                            <Alert className="border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-950/40">
                                <AlertDescription className="text-green-800 dark:text-green-300 text-sm">
                                    Usuário redefinido com sucesso! Compartilhe a senha temporária abaixo com o usuário.
                                </AlertDescription>
                            </Alert>
                            <div className="space-y-1.5">
                                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Senha Temporária</p>
                                <div className="flex items-center gap-2">
                                    <code className="flex-1 rounded-md border bg-muted px-3 py-2 text-sm font-mono font-semibold tracking-wide">
                                        {tempPassword}
                                    </code>
                                    <Button type="button" size="icon" variant="outline" onClick={handleCopy} title="Copiar senha">
                                        {copied
                                            ? <CheckCircle2 className="h-4 w-4 text-green-500" />
                                            : <Copy className="h-4 w-4" />
                                        }
                                    </Button>
                                </div>
                            </div>
                            <Alert className="border-amber-200 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40">
                                <AlertTriangle className="h-4 w-4 text-amber-500 dark:text-amber-400" />
                                <AlertDescription className="text-amber-800 dark:text-amber-300 text-xs">
                                    Esta senha é exibida apenas uma vez. Certifique-se de anotá-la antes de fechar.
                                </AlertDescription>
                            </Alert>
                            <DialogFooter>
                                <Button type="button" onClick={handleClose}>Fechar</Button>
                            </DialogFooter>
                        </div>
                    ) : (
                        /* ── Formulário de redefinição ── */
                        <div className="space-y-4 py-2">
                            <div className="space-y-1.5">
                                <Label htmlFor="reset-password" className="text-sm">
                                    Nova Senha <span className="text-muted-foreground font-normal">(opcional)</span>
                                </Label>
                                <Input
                                    id="reset-password"
                                    type="password"
                                        autoComplete="new-password"
                                    placeholder="Deixe em branco para gerar automaticamente"
                                    value={newPassword}
                                    onChange={e => setNewPassword(e.target.value)}
                                    disabled={loading}
                                />
                                <p className="text-xs text-muted-foreground">
                                    Se não informada, uma senha temporária segura será gerada automaticamente.
                                </p>
                            </div>
                            <Alert className="border-amber-200 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40">
                                <AlertTriangle className="h-4 w-4 text-amber-500 dark:text-amber-400" />
                                <AlertDescription className="text-amber-800 dark:text-amber-300 text-xs">
                                    O usuário deverá alterar a senha no próximo acesso ao sistema.
                                </AlertDescription>
                            </Alert>
                            <DialogFooter className="gap-2">
                                <Button type="button" variant="outline" onClick={handleClose} disabled={loading}>
                                    Cancelar
                                </Button>
                                <Button
                                    type="button"
                                    onClick={handleReset}
                                    disabled={loading}
                                    className="bg-amber-600 hover:bg-amber-700 text-white"
                                >
                                    {loading
                                        ? <><Loader2 className="h-4 w-4 animate-spin mr-2" />Redefinindo...</>
                                        : <><RefreshCw className="h-4 w-4 mr-2" />Confirmar Redefinição</>
                                    }
                                </Button>
                            </DialogFooter>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </>
    )
}

// ─── ManageUserRoles ──────────────────────────────────────────────────────────
function ManageUserRoles({ user, handleDeleteRoleAssignment }: { user: User, handleDeleteRoleAssignment: (roleAssignmentId: string) => Promise<void> }) {
    const { roleAssignments, error, loading, refetch } = useRoleAssignments({ userId: user.id });
    const { roles, error: rolesError, loading: rolesLoading } = useRoles({});
    const [addingRole, setAddingRole] = useState(false);

    const handleDeleteRoleAssignmentClick = async (roleAssignmentId: string) => {
        setAddingRole(false);
        await handleDeleteRoleAssignment(roleAssignmentId);
        refetch();
    };

    const onAddedRole = (roleAssignment: Partial<RoleAssignment> & { name: string }) => {
        setAddingRole(false);
        refetch();
    }

    return (
        <div className="space-y-4 mt-4">
            <h3 className="text-lg font-semibold">Atribuições de Papéis</h3>
            {loading && !roleAssignments.length ? (
                <div className="flex flex-col gap-2 py-8">
                    {[...Array(3)].map((_, i) => (
                        <div key={i} className="flex gap-2">
                            <Skeleton className="h-6 w-1/4" />
                            <Skeleton className="h-6 w-1/4" />
                            <Skeleton className="h-6 w-1/4" />
                            <Skeleton className="h-6 w-1/6 ml-auto" />
                        </div>
                    ))}
                </div>
            ) : error ? (
                <div className="text-center py-8 text-red-500">
                    Erro ao carregar papéis: {error}
                </div>
            ) : (
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Tipo de Contexto</TableHead>
                            <TableHead>Contexto</TableHead>
                            <TableHead>Papel</TableHead>
                            <TableHead className="text-right">Ações</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {roleAssignments.map((assignment) => (
                            <TableRow key={assignment.roleId}>
                                <TableCell>{mapContextType[assignment.contextType]}</TableCell>
                                <TableCell title={assignment.contextId || undefined}>{assignment.contextName || (assignment.contextType === ContextType.system ? 'Sistema' : assignment.contextId || '—')}</TableCell>
                                <TableCell>{assignment.Role.name}</TableCell>
                                <TableCell className="text-right">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        type="button"
                                        onClick={() => handleDeleteRoleAssignmentClick(assignment.id)}
                                    >
                                        Remover
                                    </Button>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            )}

            {addingRole ? (
                <RoleAssignmentCreationForm
                    user={user}
                    availableRoles={roles}
                    onAddedRole={onAddedRole}
                    setAddingRole={setAddingRole}
                />
            ) : (
                <Button onClick={() => setAddingRole(true)} className="mt-4">
                    Adicionar Novo Papel
                </Button>
            )}
        </div>
    );
}


function RoleAssignmentCreationForm({ user, availableRoles, setAddingRole, onAddedRole }: { user: User, availableRoles: Role[], onAddedRole: (roleAssignment: Partial<RoleAssignment> & { name: string }) => void, setAddingRole: (value: boolean) => void }) {
    const [contextType, setContextType] = useState<ContextType>();
    const [contextId, setContextId] = useState<string | null>(null);
    const [selectedRole, setSelectedRole] = useState<Role>();
    const { createRoleAssignment, loading, error } = useRoleAssignmentMutations();
    const { toast } = useToast();

    // Multi-complex selection
    const [selectedComplexIds, setSelectedComplexIds] = useState<Set<string>>(new Set());
    const [complexSearch, setComplexSearch] = useState("");
    const { complexes: allComplexes, loading: complexesLoading } = useComplexes({ nameQuery: complexSearch, take: 50 });
    const [bulkAdding, setBulkAdding] = useState(false);
    const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; errors: string[] } | null>(null);

    const [cascateContextSearching, setCascateContextSearching] = useState<{
        company: Company | null;
        complex: Complex | null;
        block: Block | null;
        apartment: Apartment | null;
    }>({
        company: null,
        complex: null,
        block: null,
        apartment: null,
    });

    function handleCasacteContextSelect(selectedContextType: ContextType, contextModel: Company | Complex | Block | Apartment | null) {
        setCascateContextSearching((prev) => {
            // Only update valid cascade keys (company, complex, block, apartment)
            const validKeys: Array<keyof typeof prev> = ['company', 'complex', 'block', 'apartment'];
            if (!validKeys.includes(selectedContextType as any)) return prev;

            const updated = { ...prev, [selectedContextType]: contextModel };
            // Cascade reset: changing a parent context clears all downstream selections
            if (selectedContextType === ContextType.company) {
                updated.complex = null;
                updated.block = null;
                updated.apartment = null;
            } else if (selectedContextType === ContextType.complex) {
                updated.block = null;
                updated.apartment = null;
            } else if (selectedContextType === ContextType.block) {
                updated.apartment = null;
            }
            return updated;
        });

        if (contextType === selectedContextType) {
            setContextId(contextModel?.id ?? null);
        }
    }

    // Sync contextId whenever selectedComplexIds changes (complex context type only)
    useEffect(() => {
        if (contextType !== ContextType.complex) return;
        if (selectedComplexIds.size === 1) {
            setContextId([...selectedComplexIds][0]);
        } else {
            setContextId(null);
        }
    }, [selectedComplexIds, contextType]);

    useEffect(() => {
        if (error) {
            toast({ title: "Erro ao adicionar papel", description: error, variant: "destructive" });
        }
    }, [error, toast]);

    const handleSelectContextType = (value: ContextType) => {
        setContextType(value);
        setSelectedComplexIds(new Set());
        // Reset cascade state when switching context type
        setCascateContextSearching({ company: null, complex: null, block: null, apartment: null });
        if (value === ContextType.system) {
            setContextId(ContextType.system);
        } else {
            setContextId(null);
        }
    }

    const toggleComplexSelection = (id: string, e?: React.MouseEvent) => {
        // Prevent double-fire when clicking the row div while Checkbox's onClick already handled it
        if (e) e.stopPropagation();
        setSelectedComplexIds(prev => {
            const updated = new Set(prev);
            if (updated.has(id)) updated.delete(id);
            else updated.add(id);
            return updated;
        });
    };

    const selectAllComplexes = (checked: boolean | 'indeterminate') => {
        if (checked === true) {
            const ids = new Set((allComplexes ?? []).map(c => c.id));
            setSelectedComplexIds(ids);
            // contextId sync handled by useEffect (size > 1 → null)
        } else {
            setSelectedComplexIds(new Set());
            // contextId sync handled by useEffect (size = 0 → null)
        }
    };

    const renderContextSearchFields = () => {
        // For complex context: show multi-select
        if (contextType === ContextType.complex) {
            return (
                <div className="space-y-3">
                    <div className="flex items-center justify-between">
                        <Label className="text-sm font-semibold">Selecionar Condomínios:</Label>
                        <span className="text-xs text-muted-foreground">{selectedComplexIds.size} selecionado(s)</span>
                    </div>
                    <Input
                        placeholder="Buscar condomínio..."
                        value={complexSearch}
                        onChange={(e) => setComplexSearch(e.target.value)}
                        className="h-8 text-sm"
                    />
                    <div className="border rounded-md max-h-48 overflow-y-auto">
                        {complexesLoading ? (
                            <div className="flex justify-center p-4"><Loader2 className="h-4 w-4 animate-spin" /></div>
                        ) : (
                            <div className="p-1">
                                <div className="flex items-center gap-2 p-2 border-b">
                                    <Checkbox
                                        id="select-all-complexes"
                                        checked={(allComplexes ?? []).length > 0 && selectedComplexIds.size === (allComplexes ?? []).length}
                                        onCheckedChange={selectAllComplexes}
                                    />
                                    <label htmlFor="select-all-complexes" className="text-xs font-medium cursor-pointer select-none">
                                        Selecionar todos ({(allComplexes ?? []).length})
                                    </label>
                                </div>
                                {(allComplexes ?? []).map(cx => (
                                    <div
                                        key={cx.id}
                                        className="flex items-center gap-2 p-2 hover:bg-muted/50 rounded cursor-pointer"
                                        onClick={(e) => toggleComplexSelection(cx.id, e)}
                                    >
                                        <Checkbox
                                            id={`cx-${cx.id}`}
                                            checked={selectedComplexIds.has(cx.id)}
                                            onCheckedChange={() => toggleComplexSelection(cx.id)}
                                            onClick={(e) => e.stopPropagation()}
                                        />
                                        <label htmlFor={`cx-${cx.id}`} className="text-sm cursor-pointer select-none flex-1">
                                            {cx.socialName || cx.aliasName || cx.id}
                                        </label>
                                    </div>
                                ))}
                                {(allComplexes ?? []).length === 0 && (
                                    <p className="text-center text-sm text-muted-foreground p-4">Nenhum condomínio encontrado</p>
                                )}
                            </div>
                        )}
                    </div>
                    {selectedComplexIds.size > 0 && (
                        <div className="flex flex-wrap gap-1">
                            {[...selectedComplexIds].slice(0, 5).map(id => {
                                const cx = (allComplexes ?? []).find(c => c.id === id);
                                return <Badge key={id} variant="secondary" className="text-xs">{cx?.socialName || cx?.aliasName || id.slice(0, 8)}</Badge>;
                            })}
                            {selectedComplexIds.size > 5 && <Badge variant="outline" className="text-xs">+{selectedComplexIds.size - 5} mais</Badge>}
                        </div>
                    )}
                </div>
            );
        }

        return (
            <>
                {/* COMPANY */}
                {(contextType == ContextType.company || contextType == ContextType.block || contextType == ContextType.apartment) && (
                    <SelectCompany
                        modal
                        autoSelectSingle={false}
                        company={cascateContextSearching.company as Company}
                        setSelectedCompany={(company) => {
                            handleCasacteContextSelect(ContextType.company, company as Company ?? null);
                        }}
                    />
                )}
                {/* BLOCK */}
                {(contextType == ContextType.block || contextType == ContextType.apartment) && cascateContextSearching.company && (
                    <ComplexesCombobox
                        modal
                        autoSelectSingle={false}
                        complex={cascateContextSearching.complex as Complex}
                        setSelectedComplex={(complex) => {
                            handleCasacteContextSelect(ContextType.complex, complex as Complex ?? null);
                        }}
                    />
                )}
                {(contextType == ContextType.block || contextType == ContextType.apartment) && cascateContextSearching.complex && (
                    <BlocksCombobox
                        modal
                        complexId={cascateContextSearching.complex.id}
                        block={cascateContextSearching.block as Block}
                        setSelectedBlock={(block) => {
                            handleCasacteContextSelect(ContextType.block, block as Block ?? null);
                        }}
                    />
                )}
                {/* APARTMENT */}
                {(contextType == ContextType.apartment) && cascateContextSearching.block && (
                    <SelectApartment
                        modal
                        apartment={cascateContextSearching.apartment as Apartment}
                        blockId={cascateContextSearching.block.id}
                        setSelectedApartment={(apartment) => {
                            handleCasacteContextSelect(ContextType.apartment, apartment as Apartment ?? null);
                        }}
                    />
                )}
            </>
        );
    };

    const handleAddRole = async () => {
        if (!user || !selectedRole || !contextType) return;

        // Multi-complex bulk assignment
        if (contextType === ContextType.complex && selectedComplexIds.size > 0) {
            setBulkAdding(true);
            const complexList = [...selectedComplexIds];
            setBulkProgress({ done: 0, total: complexList.length, errors: [] });
            let done = 0;
            const errors: string[] = [];
            for (const cxId of complexList) {
                try {
                    await createRoleAssignment({ userId: user.id, roleId: selectedRole.id, contextType, contextId: cxId });
                    done++;
                    setBulkProgress({ done, total: complexList.length, errors });
                } catch (err: any) {
                    const msg = err?.message || cxId;
                    errors.push(msg);
                    done++;
                    setBulkProgress({ done, total: complexList.length, errors });
                }
            }
            setBulkAdding(false);
            if (errors.length === 0) {
                toast({ title: "Sucesso", description: `${complexList.length} papel(éis) adicionado(s) com sucesso!` });
            } else {
                toast({ title: "Concluído com erros", description: `${done - errors.length} adicionados, ${errors.length} erros.`, variant: "destructive" });
            }
            onAddedRole({ id: selectedRole.id, name: selectedRole.name, contextType, contextId: 'bulk' });
            return;
        }

        if (!contextId) return;
        try {
            const createdRoleAssignment = await createRoleAssignment({ userId: user.id, roleId: selectedRole.id, contextType, contextId });
            if (createdRoleAssignment?.id) {
                toast({ title: "Sucesso", description: "Papel adicionado com sucesso!", variant: "default" });
                onAddedRole({ id: selectedRole.id, name: selectedRole.name, contextType, contextId });
            } else {
                // Hook captura o erro internamente — expõe via `error`
                const errMsg = error || "Não foi possível adicionar o papel. Verifique os dados e tente novamente.";
                toast({ title: "Erro ao adicionar papel", description: errMsg, variant: "destructive" });
            }
        } catch (err: any) {
            console.error("Error adding role:", err);
            const errMsg = err?.response?.data?.error || err?.message || "Erro inesperado ao adicionar papel.";
            toast({ title: "Erro ao adicionar papel", description: errMsg, variant: "destructive" });
        }
    };

    const isAddDisabled = !selectedRole || !contextType || (
        contextType === ContextType.complex
            ? selectedComplexIds.size === 0
            : !contextId
    ) || bulkAdding;

    return (
        <Card>
            <CardHeader className="flex flex-row justify-start">
                <CardTitle className="mt-0 text-lg font-semibold w-fit">Adicionar Papel</CardTitle>
            </CardHeader>
            <CardContent>
                <div className="space-y-2 mt-4">
                    {/* SELECT ROLE */}
                    <div className="flex space-x-2">
                        <Select onValueChange={(value) => setSelectedRole(availableRoles.find((role) => role.id === value))}>
                            <SelectTrigger>
                                <SelectValue placeholder="Selecione um papel" />
                            </SelectTrigger>
                            <SelectContent>
                                {availableRoles.map((role) => (
                                    <SelectItem key={role.id} value={role.id}>
                                        {role.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {/* SELECT CONTEXT TYPE */}
                        <Select onValueChange={handleSelectContextType}>
                            <SelectTrigger>
                                <SelectValue placeholder="Em que contexto?" />
                            </SelectTrigger>
                            <SelectContent>
                                {Object.values(ContextType).map((type) => (
                                    <SelectItem key={type} value={type}>
                                        {mapContextType[type]}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    {/* CONTEXT REFERENCE */}
                    {contextType && contextType != ContextType.system && (
                        <div className="pb-4">
                            <Separator className="my-6" />
                            <div className="space-y-2">
                                <Label className="text-sm font-semibold">Informar {mapContextType[contextType]} abaixo:</Label>
                                {renderContextSearchFields()}
                            </div>
                            <Input
                                className="hidden"
                                placeholder="Context ID"
                                value={contextId || ""}
                                onChange={(e) => setContextId(e.target.value)}
                            />
                        </div>
                    )}

                    {/* Bulk progress */}
                    {bulkProgress && (
                        <div className="text-sm text-muted-foreground bg-muted/50 rounded p-2">
                            {bulkAdding
                                ? `Adicionando... ${bulkProgress.done}/${bulkProgress.total}`
                                : <span className="flex items-center gap-1"><CheckCircle2 className="h-4 w-4 text-green-500" /> Concluído: {bulkProgress.done - bulkProgress.errors.length} de {bulkProgress.total} adicionados.</span>
                            }
                        </div>
                    )}

                    <div className="flex space-x-2">
                        <Button type="button" onClick={handleAddRole} disabled={isAddDisabled} size="sm">
                            {bulkAdding ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                            {contextType === ContextType.complex && selectedComplexIds.size > 1
                                ? `Adicionar em ${selectedComplexIds.size} condomínios`
                                : "Adicionar"
                            }
                        </Button>
                        <Button variant="outline" onClick={() => setAddingRole(false)} size="sm">
                            Cancelar
                        </Button>
                    </div>
                </div>
            </CardContent>
        </Card>
    )
}
