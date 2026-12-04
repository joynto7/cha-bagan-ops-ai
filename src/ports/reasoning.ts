/**
 * Driven: the AI. Adapters: LLM, deterministic rules, and a fault adapter replaying llm-faults.json.
 * Output crossing this port is untrusted until validated by the output guardrail (R16).
 */
import type { LogLine, ConfigRevision, TraceSpan, ServiceInfo } from "../core/index.js";

export type FailureMode =
  "pool_overflow" | "host_ejection" | "deadline_exceeded" | "upstream_error" | "rate_limited" | "unknown";

export interface ReasoningStatus {
  readonly adapter: string;
  readonly available: boolean;
  readonly reason?: string; // e.g. "circuit open: 3 consecutive timeouts"
}

export interface Reasoning {
  status(): Promise<ReasoningStatus>;
  /** Map unstructured proxy log lines to mesh failure modes, citing log IDs. */
  classifyLogs(
    lines: readonly LogLine[],
  ): Promise<{ mode: FailureMode; citedIds: readonly string[]; rationale: string }>;
  /** Judge intent of a config change: mistake vs deliberate mitigation, citing the revision. */
  judgeChangeIntent(
    revision: ConfigRevision,
  ): Promise<{ reading: "likely_mistake" | "deliberate_mitigation" | "ambiguous"; rationale: string }>;
  /** Correlate spans to the owning service, resisting near-duplicate names. */
  correlateOwner(
    spans: readonly TraceSpan[],
    services: readonly ServiceInfo[],
  ): Promise<{ ownerServiceId: string | null; citedIds: readonly string[]; rationale: string }>;
  /** Operator-facing narrative with honest uncertainty; never an invented probability. */
  narrate(
    facts: Readonly<Record<string, unknown>>,
  ): Promise<{ narrative: string; unknowns: readonly string[] }>;
}
