/**
 * Retry para conflitos transitórios do Prisma/MongoDB.
 *
 * No MongoDB o Prisma executa createMany/updateMany dentro de uma transação.
 * Quando outra escrita mexe nos mesmos documentos/índices ao mesmo tempo
 * (outra importação, o Field publicando leituras etc.), o MongoDB aborta a
 * transação com "write conflict" (Prisma P2034). O próprio erro pede para
 * tentar de novo — é o que este helper faz, com backoff exponencial + jitter.
 */

export function isTransientWriteConflict(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (!err) return false;
  if (err.code === 'P2034') return true;
  const msg = String(err.message ?? '');
  return (
    msg.includes('write conflict') ||
    msg.includes('WriteConflict') ||
    msg.includes('deadlock') ||
    msg.includes('Please retry your transaction') ||
    msg.includes('TransientTransactionError')
  );
}

export async function withWriteConflictRetry<T>(
  operation: () => Promise<T>,
  operationName: string,
  { maxRetries = 5, baseDelayMs = 150 }: { maxRetries?: number; baseDelayMs?: number } = {}
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientWriteConflict(error) || attempt >= maxRetries) throw error;
      const delayMs = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * baseDelayMs);
      console.warn(`⚠️ [${operationName}] Write conflict — tentativa ${attempt + 1}/${maxRetries} em ${delayMs}ms`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}
