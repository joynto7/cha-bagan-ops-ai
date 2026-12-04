/**
 * Circuit breaker around a primary Reasoning adapter (the LLM) with a deterministic fallback (rules).
 * A failed or rejected answer is replaced by the fallback's; after `failureThreshold` consecutive
 * failures the circuit opens and the primary is skipped until `resetAfterMs` has passed (half-open).
 */
import type { ConfigRevision, LogLine, ServiceInfo, TraceSpan } from "../../core/index.js";
import type { Reasoning, ReasoningStatus } from "../../ports/reasoning.js";

export interface BreakerOptions {
  readonly failureThreshold: number;
  readonly resetAfterMs: number;
  readonly now?: () => number;
}

export class FallbackReasoning implements Reasoning {
  private failures = 0;
  private openedAt: number | null = null;
  private lastError: string | null = null;
  private readonly now: () => number;

  constructor(
    private readonly primary: Reasoning,
    private readonly fallback: Reasoning,
    private readonly options: BreakerOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  private open(): boolean {
    if (this.openedAt === null) return false;
    if (this.now() - this.openedAt >= this.options.resetAfterMs) return false; // half-open: try once
    return true;
  }

  async status(): Promise<ReasoningStatus> {
    const primary = await this.primary.status();
    if (this.open())
      return {
        adapter: primary.adapter,
        available: false,
        reason: `circuit open: ${this.failures} consecutive failures (${this.lastError}); answering with rules`,
      };
    return primary;
  }

  private async call<T>(run: (r: Reasoning) => Promise<T>, label: (t: T) => T): Promise<T> {
    if (!this.open()) {
      try {
        const result = await run(this.primary);
        this.failures = 0;
        this.openedAt = null;
        return result;
      } catch (err) {
        this.failures += 1;
        this.lastError = (err as Error).message;
        if (this.failures >= this.options.failureThreshold) this.openedAt = this.now();
      }
    }
    return label(await run(this.fallback));
  }

  private note = (reason: string) => `[rules fallback: ${this.lastError ?? "circuit open"}] ${reason}`;

  classifyLogs(lines: readonly LogLine[]) {
    return this.call(
      (r) => r.classifyLogs(lines),
      (t) => ({ ...t, rationale: this.note(t.rationale) }),
    );
  }
  judgeChangeIntent(revision: ConfigRevision) {
    return this.call(
      (r) => r.judgeChangeIntent(revision),
      (t) => ({ ...t, rationale: this.note(t.rationale) }),
    );
  }
  correlateOwner(spans: readonly TraceSpan[], services: readonly ServiceInfo[]) {
    return this.call(
      (r) => r.correlateOwner(spans, services),
      (t) => ({ ...t, rationale: this.note(t.rationale) }),
    );
  }
  narrate(facts: Readonly<Record<string, unknown>>) {
    return this.call(
      (r) => r.narrate(facts),
      (t) => t,
    );
  }
}
