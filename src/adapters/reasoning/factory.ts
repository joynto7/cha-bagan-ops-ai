/**
 * Chooses the Reasoning adapter from `config/platform.yaml` (`reasoning.adapter`) — swapping is a
 * configuration change only. `llm` wraps Claude in a circuit breaker that falls back to the rules.
 */
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { parseDuration } from "../../core/duration.js";
import type { Reasoning, ReasoningStatus } from "../../ports/reasoning.js";
import { ClaudeReasoning } from "./claude.js";
import { FallbackReasoning } from "./fallback.js";
import { RulesReasoning } from "./rules.js";

const ReasoningConfig = z.object({
  adapter: z.enum(["rules", "llm", "fault"]),
  llm: z.object({
    model: z.string().min(1),
    effort: z.enum(["low", "medium", "high"]),
    timeout: z.string(),
    circuit_breaker: z.object({ failure_threshold: z.number().int().positive(), reset_after: z.string() }),
  }),
});

/** Rules answering while another adapter was requested: status says why. */
class Degraded extends RulesReasoning {
  constructor(private readonly reason: string) {
    super();
  }
  override async status(): Promise<ReasoningStatus> {
    return { adapter: "rules", available: true, reason: this.reason };
  }
}

export function createReasoning(
  raw: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Reasoning {
  const c = ReasoningConfig.parse(raw);
  if (c.adapter === "rules") return new RulesReasoning();
  if (c.adapter === "fault") return new Degraded("fault adapter arrives with the CP4 guardrail suite");
  if (!env["ANTHROPIC_API_KEY"]) return new Degraded("ANTHROPIC_API_KEY not set; using the rules adapter");
  const client = new Anthropic({ timeout: parseDuration(c.llm.timeout) * 1000, maxRetries: 1 });
  return new FallbackReasoning(
    new ClaudeReasoning(client, { model: c.llm.model, effort: c.llm.effort }),
    new RulesReasoning(),
    {
      failureThreshold: c.llm.circuit_breaker.failure_threshold,
      resetAfterMs: parseDuration(c.llm.circuit_breaker.reset_after) * 1000,
    },
  );
}
