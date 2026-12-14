export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (error: unknown) => boolean;
  sleep?: (delayMs: number) => Promise<void>;
}

const defaultSleep = (delayMs: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });

export async function retryAsync<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const attempts = Math.max(1, Math.floor(options.attempts ?? 3));
  const delayMs = Math.max(0, options.delayMs ?? 500);
  const maxDelayMs = Math.max(delayMs, options.maxDelayMs ?? 5_000);
  const sleep = options.sleep ?? defaultSleep;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (
        attempt >= attempts ||
        (options.shouldRetry !== undefined && !options.shouldRetry(error))
      ) {
        throw error;
      }
      await sleep(Math.min(delayMs * 2 ** (attempt - 1), maxDelayMs));
    }
  }

  throw lastError;
}
