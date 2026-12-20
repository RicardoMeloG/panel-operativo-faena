import { setTimeout as sleep } from 'node:timers/promises';

const backoffMs = [1000, 2000, 4000, 8000, 16000];
const transientCodes = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  '08001',
  '08003',
  '08006',
  '57P01',
  '57P03',
  'P1001',
  'P1002',
  'P1017',
]);

// pg-pool can close a connection without assigning an error code.
// Only emit known codes, never database URLs or driver messages.
function connectionFailure(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error);
    if ('code' in error && typeof error.code === 'string' && transientCodes.has(error.code)) {
      return error.code;
    }
    if (
      /^(Connection terminated unexpectedly|Connection terminated due to connection timeout|timeout exceeded when trying to connect)$/im.test(
        error.message,
      )
    ) {
      return 'connection_lost';
    }
    error = error.cause;
  }
  return undefined;
}

export async function withDatabaseRetry(
  stage: 'seed' | 'api',
  operation: () => Promise<void>,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    console.info(JSON.stringify({ stage, event: 'starting', attempt }));
    try {
      await operation();
      console.info(JSON.stringify({ stage, event: 'ready', attempt }));
      return;
    } catch (error) {
      const reason = connectionFailure(error);
      const delayMs = backoffMs[attempt - 1];
      if (!reason || delayMs === undefined) {
        console.error(
          JSON.stringify({ stage, event: 'failed', attempt, reason: reason ?? 'non_retryable' }),
        );
        throw error;
      }
      console.warn(JSON.stringify({ stage, event: 'retry', attempt, reason, delayMs }));
      await wait(delayMs);
    }
  }
}
