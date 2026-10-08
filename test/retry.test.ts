import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isNetworkError, withRetry } from '../src/utils/retry';

test('retries network errors and gives up after the attempt limit', async () => {
  let calls = 0;
  const result = await withRetry(
    async () => {
      if (++calls < 3) throw new Error('page.goto: net::ERR_CONNECTION_RESET');
      return 'ok';
    },
    { attempts: 3, baseDelayMs: 1, label: 't', isRetryable: isNetworkError },
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(
    withRetry(async () => { calls++; throw new Error('net::ERR_INTERNET_DISCONNECTED'); }, { attempts: 2, baseDelayMs: 1, label: 't', isRetryable: isNetworkError }),
  );
  assert.equal(calls, 2);
});

test('does not retry non-network errors', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(async () => { calls++; throw new Error('login required'); }, { attempts: 3, baseDelayMs: 1, label: 't', isRetryable: isNetworkError }),
  );
  assert.equal(calls, 1);
  assert.equal(isNetworkError(new Error('page.goto: Timeout 45000ms exceeded.')), true);
});
