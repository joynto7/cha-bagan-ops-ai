/**
 * Driven: the AI. Adapters: LLM, deterministic rules, and a fault adapter replaying llm-faults.json.
 * Output crossing this port is untrusted until validated by the output guardrail (R16).
 */
import type {
  AgentProposal,
  AutonomyLevel,
  ConfigRevision,
  FailureMode,
  IncidentStatus,
  LogLine,
  ServiceInfo,
  TraceSpan,
} from "../core/index.js";

export type { FailureMode };

export interface ReasoningStatus {
  readonly adapter: string;
  readonly available: boolean;
  readonly reason?: string; // e.g. "circuit open: 3 consecutive timeouts"
}

/** What the agent knows at the start of one step: facts and tool results, never raw authority. */
export interface AgentStepContext {
  readonly incidentId: string;
  /** `<reading>/<scenario>`, so a fault adapter can target one simulated system. */
  readonly environment: string;
  readonly step: number;
  readonly status: IncidentStatus;
  readonly level: AutonomyLevel;
  readonly tools: readonly string[];
  readonly attribution: {
    readonly statement: string;
    readonly confirmed: boolean;
    readonly evidence: readonly string[];
  } | null;
  readonly plan: {
    readonly id: string;
    readonly recommended: string;
    readonly actions: readonly {
      readonly id: string;
      readonly level: string;
      readonly applicable: boolean;
      readonly requiresApproval: boolean;
    }[];
  } | null;
  readonly executed: readonly string[];
  /** Earlier steps of this run: the tool, what it returned and whether a guardrail rejected it. */
  readonly history: readonly {
    readonly tool: string;
    readonly verdict: string;
    readonly result: string;
  }[];
}

/**
 * The model's next step. `raw` is exactly what the model produced; `proposal` is null when it failed
 * the output schema (the reason is in `parseError`), so the loop records the rejection, not a repair.
 */
export interface AgentDecision {
  readonly raw: string;
  readonly tokens: number;
  readonly proposal: AgentProposal | null;
  readonly parseError: string | null;
}

export interface Reasoning {
  /** One bounded agent step: propose the next tool call. Guardrails outside the model judge it. */
  decideStep(context: AgentStepContext): Promise<AgentDecision>;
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
