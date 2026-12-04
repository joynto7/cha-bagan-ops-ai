/**
 * Fault adapter (scenario R): replays scripted model outputs from `fixtures/agentic/llm-faults.json`
 * for the agent's steps in the selected simulated environments, so the guardrails can be shown to reject
 * malformed JSON, invented evidence IDs, out-of-policy actions and a repeated plan. Everything else, and
 * every step after the script runs out, is answered by the wrapped adapter.
 * Select it with `SIM_LLM_FAULTS="corrected/R"` (comma-separated), like SIM_SAGA_FAULTS for the saga.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ConfigRevision, LogLine, ServiceInfo, TraceSpan } from "../../core/index.js";
import type { AgentStepContext, Reasoning, ReasoningStatus } from "../../ports/reasoning.js";
import { estimateTokens, parseProposal } from "./agent-proposal.js";

const FaultFile = z.object({
  scenarios: z.record(z.string(), z.array(z.object({ fault: z.string(), raw: z.string() }))),
});
export type FaultScript = z.infer<typeof FaultFile>["scenarios"];

export function loadFaultScript(fixturesDir: string): FaultScript {
  const path = join(fixturesDir, "agentic", "llm-faults.json");
  return FaultFile.parse(JSON.parse(readFileSync(path, "utf8"))).scenarios;
}

export const parseFaultEnvironments = (value: string | undefined): readonly string[] =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export class FaultReasoning implements Reasoning {
  constructor(
    private readonly inner: Reasoning,
    private readonly script: FaultScript,
    private readonly environments: readonly string[],
  ) {}

  async status(): Promise<ReasoningStatus> {
    const s = await this.inner.status();
    return { ...s, adapter: `fault(${this.environments.join(",")})+${s.adapter}` };
  }

  async decideStep(ctx: AgentStepContext) {
    const scenario = ctx.environment.split("/").at(-1) ?? "";
    const faults = this.environments.includes(ctx.environment) ? (this.script[scenario] ?? []) : [];
    const fault = faults[ctx.step - 1];
    if (!fault) return this.inner.decideStep(ctx);
    return parseProposal(fault.raw, estimateTokens(JSON.stringify(ctx), fault.raw));
  }

  classifyLogs(lines: readonly LogLine[]) {
    return this.inner.classifyLogs(lines);
  }
  judgeChangeIntent(revision: ConfigRevision) {
    return this.inner.judgeChangeIntent(revision);
  }
  correlateOwner(spans: readonly TraceSpan[], services: readonly ServiceInfo[]) {
    return this.inner.correlateOwner(spans, services);
  }
  narrate(facts: Readonly<Record<string, unknown>>) {
    return this.inner.narrate(facts);
  }
}
