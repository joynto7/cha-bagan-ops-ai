/**
 * Deterministic agent policy for the rules adapter: read the evidence, propose the attribution, ask a
 * human to confirm it, propose a plan, act on the recommended action, then stop. It emits JSON text
 * like a model would, so the same output guardrails judge it.
 */
import type { AgentDecision, AgentStepContext } from "../../ports/reasoning.js";
import { estimateTokens, parseProposal } from "./agent-proposal.js";

const done = (ctx: AgentStepContext, tool: string) =>
  ctx.history.some((h) => h.tool === tool && h.verdict === "executed");

interface Step {
  tool: string;
  args: Record<string, unknown>;
  rationale: string;
  cited_ids?: string[];
}

function next(ctx: AgentStepContext): Step {
  const terminal = ["RESOLVED", "ESCALATED"].includes(ctx.status);
  if (terminal)
    return { tool: "finish", args: {}, rationale: `incident is ${ctx.status}; nothing left for the agent` };
  if (ctx.status === "EXECUTING" || ctx.status === "VERIFYING")
    return {
      tool: "finish",
      args: {},
      rationale: "an action is being applied and verified by the worker; stopping until it reports",
    };
  if (!done(ctx, "query_logs"))
    return {
      tool: "query_logs",
      args: {},
      rationale: "read the proxy logs to see which failure mode the mesh reports",
    };
  if (!done(ctx, "list_changes"))
    return {
      tool: "list_changes",
      args: {},
      rationale: "list recent configuration changes to find the triggering revision",
    };
  if (!ctx.plan) {
    if (!ctx.attribution)
      return {
        tool: "ask_human",
        args: { question: "No attribution exists for this incident. Can you name the cause?" },
        rationale: "nothing to propose without a cause",
      };
    if (!done(ctx, "propose_attribution"))
      return {
        tool: "propose_attribution",
        args: {},
        rationale: "state the attribution the evidence supports",
        cited_ids: [...ctx.attribution.evidence],
      };
    if (!ctx.attribution.confirmed)
      return {
        tool: "ask_human",
        args: { question: `Do you confirm this cause? ${ctx.attribution.statement}` },
        rationale: "an attribution is never a confirmed cause until a person confirms or corrects it",
      };
    return { tool: "propose_plan", args: {}, rationale: "the cause is confirmed; build the recovery plan" };
  }
  const action = ctx.plan.actions.find((a) => a.level === ctx.plan!.recommended);
  if (!action || ctx.plan.recommended === "escalate")
    return {
      tool: "ask_human",
      args: { question: "The plan recommends escalation. Who takes ownership?" },
      rationale: "no executable action fits",
    };
  if (ctx.executed.includes(action.id))
    return { tool: "finish", args: {}, rationale: `action ${action.id} was already requested` };
  const tool = action.level === "roll_back" ? "open_revert_pr" : "execute_action";
  return {
    tool,
    args: { action_id: action.id },
    rationale: `request the recommended action (${action.level}); the safety gate decides whether it runs`,
  };
}

export function rulesAgentStep(ctx: AgentStepContext): AgentDecision {
  const raw = JSON.stringify({ cited_ids: [], ...next(ctx) });
  return parseProposal(raw, estimateTokens(JSON.stringify(ctx), raw));
}
