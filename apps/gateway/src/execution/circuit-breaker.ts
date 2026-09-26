export type BreakerState = 'closed' | 'open' | 'half_open';

interface Entry {
  state: BreakerState;
  failures: number;
  openedAt: number;
  trialInFlight: boolean;
}

/** Per-connector circuit breaker (per gateway process). Open → capability is `degraded` in search. */
export class CircuitBreaker {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly threshold = 5,
    private readonly openMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  private entry(key: string): Entry {
    let e = this.entries.get(key);
    if (!e)
      this.entries.set(
        key,
        (e = { state: 'closed', failures: 0, openedAt: 0, trialInFlight: false }),
      );
    return e;
  }

  state(key: string): BreakerState {
    const e = this.entries.get(key);
    if (!e) return 'closed';
    if (e.state === 'open' && this.now() - e.openedAt >= this.openMs) e.state = 'half_open';
    return e.state;
  }

  /** Returns false when the call must be rejected (open, or a half-open trial already running). */
  allow(key: string): boolean {
    const s = this.state(key);
    if (s === 'closed') return true;
    if (s === 'open') return false;
    const e = this.entry(key);
    if (e.trialInFlight) return false;
    e.trialInFlight = true;
    return true;
  }

  success(key: string): void {
    const e = this.entry(key);
    e.state = 'closed';
    e.failures = 0;
    e.trialInFlight = false;
  }

  failure(key: string): void {
    const e = this.entry(key);
    e.trialInFlight = false;
    e.failures++;
    if (e.state === 'half_open' || e.failures >= this.threshold) {
      e.state = 'open';
      e.openedAt = this.now();
    }
  }

  isDegraded(key: string): boolean {
    return this.state(key) !== 'closed';
  }
}
