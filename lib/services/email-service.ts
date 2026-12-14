import nodemailer from 'nodemailer';
import prisma from '@/lib/prisma';

let transporter: nodemailer.Transporter | null = null;

/** Conexões SMTP simultâneas (o processador da fila usa a mesma concorrência). */
export const EMAIL_MAX_CONNECTIONS = Math.max(1, Number(process.env.EMAIL_CONCURRENCY || 5));

export interface EmailConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  fromName: string;
  fromEmail: string;
}

/**
 * Configuração de SMTP, agnóstica de provedor.
 *
 * Precedência: SMTP_* (genérico) → ZOHO_* (legado) → EMAIL_* (legado).
 * Assim dá para trocar de provedor (Zoho, Amazon SES, Resend SMTP, etc.)
 * só mudando variáveis de ambiente, sem tocar no código.
 *
 * Amazon SES:
 *   SMTP_HOST = email-smtp.<região>.amazonaws.com
 *   SMTP_PORT = 587 (STARTTLS) ou 465 (SSL)
 *   SMTP_USER/SMTP_PASS = credenciais SMTP geradas no console do SES
 *   SMTP_FROM = remetente verificado no SES (domínio ou e-mail)
 */
function getEmailConfig(): EmailConfig {
  const host =
    process.env.SMTP_HOST || process.env.ZOHO_SMTP_HOST || process.env.EMAIL_HOST || 'smtp.zoho.com';
  const rawPort = process.env.SMTP_PORT || process.env.ZOHO_SMTP_PORT || process.env.EMAIL_PORT || '465';
  const parsedPort = Number.parseInt(rawPort, 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 465;
  const user = process.env.SMTP_USER || process.env.ZOHO_SMTP_USER || process.env.EMAIL_USER || '';
  const pass = process.env.SMTP_PASS || process.env.ZOHO_SMTP_PASS || process.env.EMAIL_PASS || '';
  const fromName =
    process.env.SMTP_FROM_NAME || process.env.ZOHO_SMTP_FROM_NAME || process.env.EMAIL_FROM_NAME || 'AcquaX do Brasil';
  const fromEmail =
    process.env.SMTP_FROM || process.env.ZOHO_SMTP_FROM || process.env.EMAIL_FROM || user;

  return { host, port, user, pass, fromName, fromEmail };
}

/** Nome do provedor em uso, só para diagnóstico/log. */
export function getEmailProviderLabel(): string {
  const host = (process.env.SMTP_HOST || process.env.ZOHO_SMTP_HOST || process.env.EMAIL_HOST || '').toLowerCase();
  if (host.includes('amazonaws.com')) return 'Amazon SES';
  if (host.includes('zoho')) return 'Zoho';
  if (host.includes('resend')) return 'Resend';
  return host || 'desconhecido';
}

/**
 * Na Vercel a função "congela" entre execuções e as conexões do pool SMTP
 * morrem do lado do servidor sem o processo perceber; na execução seguinte o
 * envio ficava preso num socket morto até estourar o timeout. Se o pool ficou
 * parado mais que isso, é descartado e as conexões são abertas de novo.
 * (Nenhum envio dura tanto: o socketTimeout é 30s.)
 */
const POOL_MAX_IDLE_MS = 90_000;
let transporterLastUsedAt = 0;

function getTransporter(): nodemailer.Transporter {
  const now = Date.now();
  if (transporter && now - transporterLastUsedAt > POOL_MAX_IDLE_MS) {
    try { transporter.close(); } catch { /* já fechado */ }
    transporter = null;
  }
  transporterLastUsedAt = now;
  if (transporter) return transporter;

  const config = getEmailConfig();
  if (!config.user || !config.pass) {
    throw new Error(
      'SMTP não configurado: defina SMTP_USER/SMTP_PASS (ou ZOHO_SMTP_USER/ZOHO_SMTP_PASS).',
    );
  }

  const secureEnv = process.env.SMTP_SECURE;
  const secure = secureEnv === undefined || secureEnv === ''
    ? config.port === 465
    : /^(1|true|yes)$/i.test(secureEnv);

  transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 30_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    pool: true,
    maxConnections: EMAIL_MAX_CONNECTIONS,
    maxMessages: 100,
  });

  return transporter;
}

const TRANSIENT_ERROR_PATTERNS = [
  'timeout', 'timed out', 'etimedout', 'econnreset', 'econnrefused', 'econnaborted',
  'esocket', 'epipe', 'ehostunreach', 'enetunreach', 'eai_again', 'socket hang up',
  'greeting never received', 'connection closed', 'unexpected socket close',
  'connection pool', 'server selection', 'temporarily', 'try again', 'too many connections',
];

/**
 * Falha temporária (rede, timeout, servidor ocupado, banco sem conexão livre):
 * o e-mail deve ser tentado de novo, não dado como perdido. Erros SMTP 4xx
 * também são temporários pela própria especificação.
 */
export function isTransientEmailError(message: string | undefined | null): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  if (TRANSIENT_ERROR_PATTERNS.some(p => m.includes(p))) return true;
  return /(^|\D)4[2-5]\d[ -]/.test(message);
}

/**
 * Contexto de auditoria: todo envio direto (fora da fila) fica registrado em
 * EmailJob com origin = 'direct', para aparecer na Saúde do Envio de E-mails.
 */
export interface EmailLogContext {
  category?: string;
  complexId?: string | null;
  apartmentId?: string | null;
  monthRef?: string | null;
  yearRef?: string | null;
  userId?: string | null;
  /** true quando quem envia é o próprio cron da fila (o job já registra o envio). */
  skipLog?: boolean;
}

export interface SendEmailParams {
  to: string;
  toName?: string;
  subject: string;
  html: string;
  text?: string;
  log?: EmailLogContext;
}

async function logEmailSend(
  params: SendEmailParams,
  result: { success: boolean; error?: string },
): Promise<void> {
  if (params.log?.skipLog) return;
  try {
    await prisma.emailJob.create({
      data: {
        toEmail: params.to,
        toName: params.toName || null,
        subject: params.subject,
        category: params.log?.category || 'outro',
        origin: 'direct',
        priority: 9,
        monthRef: params.log?.monthRef || '',
        yearRef: params.log?.yearRef || '',
        complexId: params.log?.complexId || null,
        apartmentId: params.log?.apartmentId || null,
        status: result.success ? 'sent' : 'failed',
        errorMessage: result.success ? null : (result.error || 'Erro ao enviar'),
        sentAt: result.success ? new Date() : null,
        attempts: 1,
        createdByUserId: params.log?.userId || null,
      },
    });
  } catch (logError: any) {
    console.warn('[EmailService] Não foi possível registrar o envio:', logError?.message || logError);
  }
}

export async function sendEmail(params: SendEmailParams): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const { to, toName, subject, html, text } = params;
  if (!to || !to.includes('@')) {
    return { success: false, error: 'Destinatário de e-mail inválido.' };
  }

  let outcome: { success: boolean; messageId?: string; error?: string };
  try {
    const config = getEmailConfig();
    const mailTransporter = getTransporter();
    const info = await mailTransporter.sendMail({
      from: `"${config.fromName}" <${config.fromEmail}>`,
      to: toName ? `"${toName}" <${to}>` : to,
      subject,
      html,
      text: text || html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 500),
      ...(process.env.EMAIL_REPLY_TO ? { replyTo: process.env.EMAIL_REPLY_TO } : {}),
    });

    outcome = { success: true, messageId: info.messageId };
  } catch (error: any) {
    const base = error?.response ? `${error.message} (${error.response})` : error?.message;
    const message = error?.code && base && !String(base).includes(error.code) ? `${base} [${error.code}]` : base;
    console.error('[EmailService] Falha no envio:', message || error);
    outcome = { success: false, error: message || 'Erro ao enviar email' };
  }

  await logEmailSend(params, outcome);
  return outcome;
}

/** Retorna se há credenciais suficientes para tentar o envio. */
export function isEmailConfigured(): boolean {
  const config = getEmailConfig();
  return Boolean(config.user && config.pass && config.fromEmail);
}

/**
 * Verifica a conexão SMTP sem enviar uma mensagem. Útil para diagnósticos
 * administrativos e para diferenciar configuração ausente de credencial rejeitada.
 */
export async function verifyEmailConnection(): Promise<{ success: boolean; error?: string }> {
  if (!isEmailConfigured()) {
    return { success: false, error: 'SMTP não configurado.' };
  }

  try {
    await getTransporter().verify();
    return { success: true };
  } catch (error: any) {
    const message = error?.response ? `${error.message} (${error.response})` : error?.message;
    return { success: false, error: message || 'Não foi possível verificar o SMTP.' };
  }
}

export function getEmailConfigSummary() {
  const config = getEmailConfig();
  return {
    host: config.host,
    port: String(config.port),
    user: config.user ? `${config.user.substring(0, 3)}***` : 'NOT SET',
    fromName: config.fromName,
    configured: isEmailConfigured(),
  };
}
