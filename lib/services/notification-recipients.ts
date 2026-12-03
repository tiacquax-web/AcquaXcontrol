import prisma from '@/lib/prisma';

const MANAGEMENT_ROLE_NAMES = [
  'Síndico',
  'Administradora',
  'Sindico',
  'Administrador',
  'Admin',
] as const;

export interface NotificationRecipient {
  id: string;
  name: string;
  email: string;
}

function uniqueRecipients(
  users: Array<{ id: string; name: string; email: string | null; deletedAt?: Date | null } | null>,
): NotificationRecipient[] {
  const seen = new Set<string>();
  const recipients: NotificationRecipient[] = [];

  for (const user of users) {
    if (!user || user.deletedAt || !user.email || seen.has(user.id)) continue;
    seen.add(user.id);
    recipients.push({ id: user.id, name: user.name, email: user.email });
  }

  return recipients;
}

export async function findComplexManagementRecipients(complexId: string): Promise<NotificationRecipient[]> {
  if (!complexId) return [];

  const assignments = await prisma.roleAssignment.findMany({
    where: {
      contextId: complexId,
      contextType: 'complex',
      deletedAt: null,
      Role: {
        deletedAt: null,
        name: { in: [...MANAGEMENT_ROLE_NAMES] },
      },
    },
    select: {
      User: {
        select: { id: true, name: true, email: true, deletedAt: true },
      },
    },
  });

  return uniqueRecipients(assignments.map((assignment) => assignment.User));
}

/**
 * Retorna usuários vinculados diretamente ao apartamento. Sem fallback para evitar sobrecarga.
 */
export async function findApartmentRecipients(apartmentId: string): Promise<NotificationRecipient[]> {
  if (!apartmentId) return [];

  const assignments = await prisma.roleAssignment.findMany({
    where: {
      contextId: apartmentId,
      contextType: 'apartment',
      deletedAt: null,
    },
    select: {
      User: {
        select: { id: true, name: true, email: true, deletedAt: true },
      },
    },
  });

  return uniqueRecipients(assignments.map((assignment) => assignment.User));
}

/**
 * Versão em lote de findApartmentRecipients: uma única consulta para vários
 * apartamentos (evita N consultas sequenciais na criação de EmailJobs).
 */
export async function findApartmentRecipientsBatch(
  apartmentIds: string[],
): Promise<Map<string, NotificationRecipient[]>> {
  const result = new Map<string, NotificationRecipient[]>();
  const ids = Array.from(new Set(apartmentIds.filter(Boolean)));
  if (ids.length === 0) return result;

  const assignments = await prisma.roleAssignment.findMany({
    where: {
      contextId: { in: ids },
      contextType: 'apartment',
      deletedAt: null,
    },
    select: {
      contextId: true,
      User: {
        select: { id: true, name: true, email: true, deletedAt: true },
      },
    },
  });

  const usersByApartment = new Map<string, Array<(typeof assignments)[number]['User']>>();
  for (const assignment of assignments) {
    const list = usersByApartment.get(assignment.contextId) ?? [];
    list.push(assignment.User);
    usersByApartment.set(assignment.contextId, list);
  }
  for (const id of ids) {
    result.set(id, uniqueRecipients(usersByApartment.get(id) ?? []));
  }
  return result;
}

export function isExternalNotificationEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return false;

  // Bloqueio rigoroso de domínios internos e variações de "acquax"
  const isInternal = [
    'acquax',
    'acquaxdobrasil',
    'acquaxcontrol',
  ].some((blocked) => normalized.includes(blocked));

  return !isInternal;
}
