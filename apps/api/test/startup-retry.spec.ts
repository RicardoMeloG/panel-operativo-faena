import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDatabaseRetry } from '../src/database/startup-retry';

void describe('PostgreSQL startup recovery', () => {
  void it('recovers from the two pg-pool disconnects seen during demo startup', async () => {
    let attempts = 0;
    const waits: number[] = [];
    await withDatabaseRetry(
      'seed',
      async () => {
        attempts++;
        if (attempts < 3) throw new Error('Connection terminated unexpectedly');
      },
      async (ms) => {
        waits.push(ms);
      },
    );
    assert.equal(attempts, 3);
    assert.deepEqual(waits, [1000, 2000]);
  });

  void it('limits retries even for nested connection failures and preserves the original error', async () => {
    const cause = Object.assign(new Error('socket closed'), { code: 'ECONNRESET' });
    const failure = new Error('query failed', { cause });
    const waits: number[] = [];
    let attempts = 0;
    await assert.rejects(
      withDatabaseRetry(
        'api',
        async () => {
          attempts++;
          throw failure;
        },
        async (ms) => {
          waits.push(ms);
        },
      ),
      (err) => err === failure,
    );
    assert.equal(attempts, 6);
    assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000]);
  });

  void it('retries a transient Prisma connection error', async () => {
    let calls = 0;
    await withDatabaseRetry(
      'api',
      async () => {
        if (++calls === 1) throw Object.assign(new Error('closed'), { code: 'P1017' });
      },
      async () => {},
    );
    assert.equal(calls, 2);
  });

  void it('fails immediately on authentication, schema and constraint errors', async () => {
    for (const code of ['P1000', '28P01', 'P2021', 'P2002', '23505']) {
      const failure = Object.assign(new Error('non-retryable'), { code });
      await assert.rejects(
        withDatabaseRetry(
          'seed',
          async () => {
            throw failure;
          },
          async () => {
            assert.fail('Unexpected backoff');
          },
        ),
        (err) => err === failure,
      );
    }
  });
});
