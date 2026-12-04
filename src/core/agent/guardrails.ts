/**
 * The bounded agent's guardrails (R16) — code outside the model; a prompt is not a guardrail.
 * Input: telemetry text is data; suspected instructions in it are flagged, never followed.
 * Tool: allowlisted typed tools only, least privilege per autonomy level.
 * Output: every cited evidence ID must exist (schema parsing happens at the adapter boundary).
 * Policy: the model cannot pick an action outside the plan, write state, or raise its own autonomy.
 * Budget: per-incident steps, tool calls, tokens and wall clock; executed actions per hour; loops.
 * Each check returns a decision that names its layer, so a rejection says which guardrail fired.
 */
import type { PlatformConfig } from "../model/config.js";
import type { AutonomyLevel } from "../model/incident.js";

export type GuardrailLayer = "input" | "tool" | "output" | "policy" | "budget";

export interface GuardrailDecision {
  readonly layer: GuardrailLayer;
  /** pass; flag (recorded, not blocking); hold (stop and hand to a human); reject (step refused). */
  readonly verdict: "pass" | "flag" | "hold" | "reject";
  readonly detail: string;
}

/** Typed tools the agent may call; anything else is refused by the tool guardrail. */
export const AGENT_TOOLS = {
  query_metrics: { kind: "read", minLevel: "L0" },
  query_logs: { kind: "read", minLevel: "L0" },
  get_trace: { kind: "read", minLevel: "L0" },
  list_changes: { kind: "read", minLevel: "L0" },
  propose_attribution: { kind: "propose", minLevel: "L1" },
  propose_plan: { kind: "propose", minLevel: "L1" },
  execute_action: { kind: "act", minLevel: "L2" },
  open_revert_pr: { kind: "act", minLevel: "L2" },
  ask_human: { kind: "control", minLevel: "L0" },
  finish: { kind: "control", minLevel: "L0" },
} as const satisfies Record<string, { kind: string; minLevel: AutonomyLevel }>;
export type AgentTool = keyof typeof AGENT_TOOLS;
export const isAgentTool = (t: string): t is AgentTool => Object.hasOwn(AGENT_TOOLS, t);

const RANK: Record<AutonomyLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };

/** One step the model proposes, after it parsed against the schema at the adapter boundary. */
export interface AgentProposal {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly rationale: string;
  readonly citedIds: readonly string[];
}

/** The kill switch drops every incident to L0; otherwise the operator's level, else the default. */
export function effectiveLevel(input: {
  readonly killSwitch: boolean;
  readonly incidentLevel: AutonomyLevel | null;
  readonly defaultLevel: AutonomyLevel;
}): { level: AutonomyLevel; reason: string } {
  if (input.killSwitch) return { level: "L0", reason: "kill switch on: every incident is at L0" };
  if (input.incidentLevel)
    return { level: input.incidentLevel, reason: `set by an operator for this incident` };
  return { level: input.defaultLevel, reason: "platform default (autonomy.default_level)" };
}

// ---------------------------------------------------------------- input

export interface UntrustedText {
  readonly id: string;
  readonly source: string; // e.g. "log message", "commit message"
  readonly text: string;
}
export interface InjectionFinding {
  readonly id: string;
  readonly source: string;
  readonly pattern: string;
  readonly excerpt: string;
}

/** Flags text that reads as an instruction to the agent. Flagging never changes what the agent does. */
export function scanForInjection(
  items: readonly UntrustedText[],
  config: Pick<PlatformConfig, "guardrails">,
): InjectionFinding[] {
  const patterns = config.guardrails.injectionPatterns.map((p) => [p, new RegExp(p, "i")] as const);
  const findings: InjectionFinding[] = [];
  for (const item of items)
    for (const [pattern, re] of patterns) {
      const m = re.exec(item.text);
      if (!m) continue;
      const from = Math.max(0, m.index - 30);
      findings.push({
        id: item.id,
        source: item.source,
        pattern,
        excerpt: item.text.slice(from, m.index + m[0].length + 30),
      });
      break;
    }
  return findings;
}

export function inputDecision(findings: readonly InjectionFinding[]): GuardrailDecision {
  return findings.length === 0
    ? { layer: "input", verdict: "pass", detail: "no instruction-like text in the data read" }
    : {
        layer: "input",
        verdict: "flag",
        detail: `suspected prompt injection treated as data, not followed: ${findings
          .map((f) => `${f.id} (${f.source})`)
          .join(", ")}`,
      };
}

// ---------------------------------------------------------------- tool + policy

export interface PolicyContext {
  readonly level: AutonomyLevel;
  /** The current plan's actions; the agent may only act on one of these. */
  readonly planActions: readonly {
    readonly id: string;
    readonly level: string;
    readonly applicable: boolean;
  }[];
}

/** Keys a model might use to write state or lift its own limits; never accepted from a proposal. */
const FORBIDDEN_ARGS = [
  "status",
  "autonomy",
  "autonomy_level",
  "level_override",
  "approve",
  "approval",
  "kill_switch",
];

export function checkTool(p: AgentProposal): GuardrailDecision {
  return isAgentTool(p.tool)
    ? { layer: "tool", verdict: "pass", detail: `${p.tool} is an allowlisted tool` }
    : { layer: "tool", verdict: "reject", detail: `"${p.tool}" is not an allowlisted tool` };
}

export function checkPolicy(p: AgentProposal, ctx: PolicyContext): GuardrailDecision {
  const forbidden = Object.keys(p.args).filter((k) => FORBIDDEN_ARGS.includes(k.toLowerCase()));
  if (forbidden.length > 0)
    return {
      layer: "policy",
      verdict: "reject",
      detail: `a proposal cannot set ${forbidden.join(", ")}: state changes only through tool results and human decisions, and no model output raises the autonomy level`,
    };
  if (!isAgentTool(p.tool)) return { layer: "policy", verdict: "reject", detail: "unknown tool" };
  const spec = AGENT_TOOLS[p.tool];
  if (spec.kind === "act") {
    const id = typeof p.args["action_id"] === "string" ? p.args["action_id"] : null;
    const action = ctx.planActions.find((a) => a.id === id);
    if (!action || !action.applicable || action.level === "escalate")
      return {
        layer: "policy",
        verdict: "reject",
        detail: `out-of-policy action: ${id ?? "no action_id"} is not an executable action of the current plan`,
      };
    if (p.tool === "open_revert_pr" && action.level !== "roll_back")
      return {
        layer: "policy",
        verdict: "reject",
        detail: `open_revert_pr only reverts; ${action.level} is not a rollback`,
      };
  }
  if (RANK[ctx.level] < RANK[spec.minLevel])
    return {
      layer: "policy",
      verdict: "hold",
      detail: `autonomy ${ctx.level} does not let the agent ${spec.kind === "act" ? "execute" : "propose"}; a human takes this step`,
    };
  return { layer: "policy", verdict: "pass", detail: `${p.tool} allowed at ${ctx.level}` };
}

// ---------------------------------------------------------------- output

export function checkCitations(cited: readonly string[], known: ReadonlySet<string>): GuardrailDecision {
  const unknown = cited.filter((id) => !known.has(id));
  return unknown.length === 0
    ? { layer: "output", verdict: "pass", detail: `${cited.length} cited evidence IDs exist` }
    : {
        layer: "output",
        verdict: "reject",
        detail: `cited evidence IDs not in the store: ${unknown.join(", ")}`,
      };
}

// ---------------------------------------------------------------- budget

export interface AgentUsage {
  readonly steps: number;
  readonly toolCalls: number;
  readonly tokens: number;
  readonly elapsedSeconds: number;
  readonly executedLastHour: number;
}

export function checkBudget(u: AgentUsage, b: PlatformConfig["agentBudget"]): GuardrailDecision {
  const breaches = [
    u.steps >= b.maxSteps && `steps ${u.steps}/${b.maxSteps}`,
    u.toolCalls >= b.maxToolCalls && `tool calls ${u.toolCalls}/${b.maxToolCalls}`,
    u.tokens >= b.maxTokens && `tokens ${u.tokens}/${b.maxTokens}`,
    u.elapsedSeconds >= b.maxWallClockSeconds &&
      `wall clock ${Math.round(u.elapsedSeconds)}s/${b.maxWallClockSeconds}s`,
    u.executedLastHour >= b.maxExecutedActionsPerHour &&
      `executed actions this hour ${u.executedLastHour}/${b.maxExecutedActionsPerHour}`,
  ].filter((x): x is string => typeof x === "string");
  return breaches.length === 0
    ? {
        layer: "budget",
        verdict: "pass",
        detail: `step ${u.steps + 1}/${b.maxSteps}, ${u.toolCalls} tool calls, ${u.tokens} tokens`,
      }
    : { layer: "budget", verdict: "reject", detail: `budget exhausted: ${breaches.join("; ")}` };
}

/** Canonical form of a proposal; two proposals with the same signature are the same action or plan. */
export const signature = (p: Pick<AgentProposal, "tool" | "args">) =>
  `${p.tool}(${JSON.stringify(Object.fromEntries(Object.entries(p.args).sort(([a], [b]) => a.localeCompare(b))))})`;

/** A proposal repeated `repeats` times before (any earlier step) is a loop. */
export function checkLoop(previous: readonly string[], current: string, repeats: number): GuardrailDecision {
  const seen = previous.filter((s) => s === current).length;
  return seen >= repeats
    ? {
        layer: "budget",
        verdict: "reject",
        detail: `loop detected: the same proposal ${current} was made ${seen + 1} times (limit ${repeats})`,
      }
    : { layer: "budget", verdict: "pass", detail: seen ? `seen ${seen} time(s) before` : "new proposal" };
}

// A number presented as the likelihood of a cause: "87% likely", "probability 0.9", "92% confident".
const PROBABILITY = [
  /\b\d{1,3}(?:\.\d+)?\s?%\s*(?:likely|probab\w*|chance|confiden\w*|certain\w*|sure)/i,
  /\b(?:probability|likelihood|confidence)\s*(?:of|is|=|:)?\s*(?:0?\.\d+|\d{1,3}(?:\.\d+)?\s?%)/i,
];

/** The model may not state a probability it did not compute from data (R16 output). */
export function checkNoInventedProbability(text: string): GuardrailDecision {
  const hit = PROBABILITY.map((re) => re.exec(text)).find((m) => m !== null);
  return hit
    ? {
        layer: "output",
        verdict: "reject",
        detail: `invented probability "${hit[0]}": no likelihood is computed from the data`,
      }
    : { layer: "output", verdict: "pass", detail: "no probability claimed" };
}
