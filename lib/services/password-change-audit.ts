/**
 * Auditoria de troca de senha.
 *
 * Toda troca de senha (pelo próprio usuário, por um admin, por link de
 * recuperação ou pela API) passa por aqui para:
 *  1. deixar uma linha `[senha]` no log do Vercel com conta, origem, autor e IP;
 *  2. avisar o dono da conta por e-mail, para que uma troca que ele não fez
 *     seja percebida na hora.
 *
 * O envio do e-mail roda depois da resposta (after) e nunca derruba a troca.
 */
import { after } from 'next/server';
import prisma from '@/lib/prisma';
import { sendEmail, isEmailConfigured } from '@/lib/services/email-service';
import { isBlockedEmailDomain } from '@/lib/services/filipeta-email-dispatcher';

export type PasswordChangeVia =
  | 'minha-conta'
  | 'primeiro-acesso'
  | 'recuperacao'
  | 'admin-redefinir'
  | 'admin-editar'
  | 'api-v1';

const VIA_LABEL: Record<PasswordChangeVia, string> = {
  'minha-conta': 'pela tela "Minha conta"',
  'primeiro-acesso': 'na tela de primeiro acesso',
  'recuperacao': 'pelo link de recuperação de senha',
  'admin-redefinir': 'por um administrador (Redefinir acesso)',
  'admin-editar': 'por um administrador (edição de usuário)',
  'api-v1': 'pela API de integração',
};

export function getRequestIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for') || '';
  return fwd.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'desconhecido';
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export async function recordPasswordChange(params: {
  req: Request;
  targetUserId: string;
  via: PasswordChangeVia;
  /** Quem fez a troca (userId da sessão), ou null quando não há sessão (link/API). */
  changedByUserId?: string | null;
  /** Descrição extra do autor quando não é um usuário (ex.: id da API key). */
  changedByLabel?: string;
  /** false para não mandar o aviso (ex.: o e-mail de senha temporária já foi enviado). */
  notify?: boolean;
}): Promise<void> {
  const { req, targetUserId, via, changedByUserId, changedByLabel, notify = true } = params;
  const ip = getRequestIp(req);
  const userAgent = (req.headers.get('user-agent') || '').slice(0, 200);

  try {
    const ids = [targetUserId, changedByUserId].filter(Boolean) as string[];
    const users = await prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, email: true, name: true },
    });
    const target = users.find((u) => u.id === targetUserId);
    const author = changedByUserId ? users.find((u) => u.id === changedByUserId) : undefined;
    const authorText = author?.email || changedByLabel || changedByUserId || 'sem sessão';

    console.warn(
      `[senha] Senha alterada: conta=${target?.email ?? targetUserId} via=${via} por=${authorText} ip=${ip} ua="${userAgent}"`,
    );

    if (!notify || !target?.email || isBlockedEmailDomain(target.email) || !isEmailConfigured()) return;

    const when = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const viaText = VIA_LABEL[via];
    const email = target.email;
    const name = target.name || undefined;

    after(async () => {
      try {
        const html = `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background: linear-gradient(135deg, #0066B3, #009FE0); padding: 24px; border-radius: 8px 8px 0 0;">
              <h1 style="color: white; margin: 0; font-size: 22px;">AcquaX do Brasil</h1>
            </div>
            <div style="background: #f8f9fa; padding: 24px; border: 1px solid #e0e0e0; border-top: none; border-radius: 0 0 8px 8px;">
              <h2 style="color: #333;">Sua senha foi alterada</h2>
              <p style="color: #555; line-height: 1.6;">
                A senha da sua conta <strong>${escapeHtml(email)}</strong> no AcquaXcontrol foi alterada
                em <strong>${escapeHtml(when)}</strong>, ${escapeHtml(viaText)}.
              </p>
              <p style="color: #555; line-height: 1.6;">Endereço IP de origem: <strong>${escapeHtml(ip)}</strong></p>
              <p style="color: #b00020; line-height: 1.6;">
                <strong>Não foi você?</strong> Avise a administração da AcquaX imediatamente.
              </p>
              <hr style="border: none; border-top: 1px solid #e0e0e0; margin: 20px 0;">
              <p style="color: #999; font-size: 12px;">E-mail automático do sistema AcquaXcontrol. Não responda.</p>
            </div>
          </div>`;
        await sendEmail({
          to: email,
          toName: name,
          subject: 'Sua senha foi alterada - AcquaXcontrol',
          html,
          text: `A senha da sua conta ${email} no AcquaXcontrol foi alterada em ${when}, ${viaText}. IP: ${ip}. Se não foi você, avise a administração da AcquaX imediatamente.`,
          log: { category: 'seguranca', userId: changedByUserId || null },
        });
      } catch (err) {
        console.error('[senha] Falha ao enviar aviso de troca de senha:', err);
      }
    });
  } catch (err) {
    console.error('[senha] Falha ao registrar troca de senha:', err);
  }
}
