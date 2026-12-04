/**
 * Anti-Corruption Layer for the agent's step output: raw model text → a typed proposal or a named
 * rejection. Nothing is repaired: malformed JSON or a wrong shape is reported to the output guardrail.
 */
import { z } from "zod";
import type { AgentProposal } from "../../core/index.js";
import type { AgentDecision } from "../../ports/reasoning.js";

export const ProposalSchema = z.object({
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
  rationale: z.string().min(1),
  cited_ids: z.array(z.string()).default([]),
});

export function parseProposal(raw: string, tokens: number): AgentDecision {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    return { raw, tokens, proposal: null, parseError: `malformed JSON: ${(err as Error).message}` };
  }
  const parsed = ProposalSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      raw,
      tokens,
      proposal: null,
      parseError: `schema: ${issue?.path.join(".") || "(root)"} ${issue?.message ?? "invalid"}`,
    };
  }
  const p: AgentProposal = {
    tool: parsed.data.tool,
    args: parsed.data.args,
    rationale: parsed.data.rationale,
    citedIds: parsed.data.cited_ids,
  };
  return { raw, tokens, proposal: p, parseError: null };
}

/** Rough token count for adapters without a usage report (4 characters ≈ 1 token). */
export const estimateTokens = (...texts: string[]) => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4);
