// Failed sign-ins, counted per username as typed, whether or not it exists: the lock reveals nothing.
// In memory; a restart clears it.
type Attempts = { failures: number[]; lockedUntil: number };
export type Limiter = Map<string, Attempts>;

const LIMITER_MAX_ENTRIES = 10_000;

export function isLocked(limiter: Limiter, key: string, time: number): boolean {
  return (limiter.get(key)?.lockedUntil ?? 0) > time;
}

/** Failures in the last `lockMs`, which are not a lock yet. */
export function recentFailures(limiter: Limiter, key: string, lockMs: number, time: number): number {
  return limiter.get(key)?.failures.filter((at) => at > time - lockMs).length ?? 0;
}

/** Counts one failure. True when it locked the username. */
export function recordFailure(limiter: Limiter, key: string, { maxFailures, lockMs, time }: { maxFailures: number; lockMs: number; time: number }): boolean {
  const attempts = limiter.get(key) ?? { failures: [], lockedUntil: 0 };
  attempts.failures = [...attempts.failures.filter((at) => at > time - lockMs), time];
  if (attempts.failures.length >= maxFailures) {
    attempts.lockedUntil = time + lockMs;
    attempts.failures = [];
  }
  if (!limiter.has(key) && limiter.size >= LIMITER_MAX_ENTRIES) limiter.clear();
  limiter.set(key, attempts);
  return attempts.lockedUntil > time;
}
