export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string): RateLimitDecision;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  now?: () => number;
  maxTrackedKeys?: number;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  if (!Number.isSafeInteger(options.windowMs) || options.windowMs < 1) {
    throw new Error('Rate limit window must be a positive integer.');
  }
  if (!Number.isSafeInteger(options.maxRequests) || options.maxRequests < 1) {
    throw new Error('Rate limit maximum requests must be a positive integer.');
  }

  const now = options.now ?? (() => Date.now());
  const maxTrackedKeys = options.maxTrackedKeys ?? 5000;
  const entries = new Map<string, RateLimitEntry>();

  function makeRoom(currentTime: number): void {
    if (entries.size < maxTrackedKeys) return;

    for (const [key, entry] of entries) {
      if (entry.resetAt <= currentTime) entries.delete(key);
    }

    while (entries.size >= maxTrackedKeys) {
      const oldestKey = entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  return {
    consume(key: string): RateLimitDecision {
      const currentTime = now();
      makeRoom(currentTime);

      const existing = entries.get(key);
      if (!existing || existing.resetAt <= currentTime) {
        entries.set(key, { count: 1, resetAt: currentTime + options.windowMs });
        return { allowed: true, retryAfterSeconds: 0 };
      }

      if (existing.count >= options.maxRequests) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - currentTime) / 1000)),
        };
      }

      existing.count += 1;
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}
