/**
 * Platform status and degraded modes (R13, R17, 14C). One place decides what the platform may do
 * given the state of its dependencies, and labels it:
 * - normal: everything answers;
 * - degraded: analysis continues on a labelled fallback (rules instead of the LLM, the stored replay
 *   instead of a live backend, buffered self-telemetry during a Collector outage, a stalled worker);
 * - read-only: the shared state store / audit trail is unreachable, so remediation is refused
 *   (fail-closed) and the instance reports not-ready so the load balancer routes around it.
 */
export type DependencyImpact = "store" | "worker" | "llm" | "telemetry" | "collector" | "alerting";

export interface DependencyCheck {
  readonly name: string;
  readonly impact: DependencyImpact;
  check(): Promise<{ up: boolean; detail: string }>;
}

export interface DependencyState {
  readonly name: string;
  readonly impact: DependencyImpact;
  readonly up: boolean;
  readonly detail: string;
}

export type PlatformMode = "normal" | "degraded" | "read-only";

export interface PlatformStatus {
  readonly instance: string;
  readonly checkedAt: string;
  readonly mode: PlatformMode;
  readonly ready: boolean;
  readonly draining: boolean;
  /** Human-readable labels for every degradation in force. */
  readonly labels: readonly string[];
  readonly dependencies: readonly DependencyState[];
}

const CONSEQUENCE: Record<DependencyImpact, string> = {
  store: "state store / audit trail unreachable — READ-ONLY: remediation refused (fail-closed)",
  worker: "worker stalled — actions queue in the outbox but are not applied until it returns",
  llm: "LLM unavailable — the deterministic rules adapter answers (labelled on every decision)",
  telemetry:
    "a live telemetry backend is down — the stored replay (backup path) serves analysis, labelled degraded",
  collector:
    "OTel Collector down — self-telemetry buffered, mesh telemetry has a gap (no double-counting on resume)",
  alerting: "dead-man's switch silent — alerting pipeline not confirmed working",
};

/**
 * Health of the Reasoning dependency. When the LLM adapter is configured it is up only while a model
 * answers: LLM adapters report `llm:<model>` (Claude or a local model), so the rules adapter standing
 * in (no key / no endpoint) or an open circuit breaker both count as "LLM unavailable".
 */
export function reasoningHealth(
  status: { readonly adapter: string; readonly available: boolean; readonly reason?: string },
  configured: string,
): { up: boolean; detail: string } {
  const isLlm = status.adapter === "llm" || status.adapter.startsWith("llm:");
  const up = status.available && (configured !== "llm" || isLlm);
  return { up, detail: `${status.adapter}${status.reason ? ` — ${status.reason}` : ""}` };
}

export class PlatformStatusService {
  private cached: { at: number; status: PlatformStatus } | null = null;
  private draining = false;

  constructor(
    private readonly instance: string,
    private readonly checks: () => readonly DependencyCheck[],
    private readonly now: () => number = Date.now,
    private readonly ttlMs = 2000,
  ) {}

  /** Stop taking new traffic (SIGTERM): readiness fails so the balancer drains this instance. */
  drain() {
    this.draining = true;
    this.cached = null;
  }

  async status(fresh = false): Promise<PlatformStatus> {
    if (!fresh && this.cached && this.now() - this.cached.at < this.ttlMs) return this.cached.status;
    const dependencies = await Promise.all(
      this.checks().map(async (c): Promise<DependencyState> => {
        try {
          const r = await c.check();
          return { name: c.name, impact: c.impact, up: r.up, detail: r.detail };
        } catch (err) {
          return { name: c.name, impact: c.impact, up: false, detail: (err as Error).message };
        }
      }),
    );
    const down = dependencies.filter((d) => !d.up);
    const storeDown = down.some((d) => d.impact === "store");
    const mode: PlatformMode = storeDown ? "read-only" : down.length > 0 ? "degraded" : "normal";
    const labels = [...new Set(down.map((d) => CONSEQUENCE[d.impact]))];
    if (this.draining)
      labels.unshift("draining — this instance is shutting down; the balancer routes elsewhere");
    const status: PlatformStatus = {
      instance: this.instance,
      checkedAt: new Date(this.now()).toISOString(),
      mode,
      ready: !storeDown && !this.draining,
      draining: this.draining,
      labels,
      dependencies,
    };
    this.cached = { at: this.now(), status };
    return status;
  }
}
