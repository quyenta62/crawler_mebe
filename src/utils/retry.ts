import { logger } from './logger';

export interface RetryOptions {
  attempts: number;
  baseDelayMs: number;
  label: string;
  /** Return false for errors that must not be retried (e.g. login required). */
  isRetryable: (error: unknown) => boolean;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs `fn`, retrying retryable failures with exponential backoff and jitter. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= options.attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (!options.isRetryable(error) || attempt === options.attempts) throw error;
      const delay = options.baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
      logger.warn(`${options.label} failed, retrying`, {
        attempt,
        maxAttempts: options.attempts,
        delayMs: delay,
        error: errorMessage(error).split('\n')[0],
      });
      await sleep(delay);
    }
  }
  throw lastError;
}

const NETWORK_ERROR_PATTERNS = [
  /net::ERR_/i,
  /Timeout \d+ms exceeded/i,
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND/i,
  /Navigation failed because page crashed/i,
];

export function isNetworkError(error: unknown): boolean {
  const message = errorMessage(error);
  return NETWORK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
