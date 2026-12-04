/**
 * Chooses the Reasoning adapter from `config/platform.yaml` (`reasoning.adapter`) — swapping is a
 * configuration change only. `llm` wraps the model chosen by `reasoning.llm.provider` — a local
 * open-weight model (Qwen 3.5 4B via Ollama) or Claude — in a circuit breaker that falls back to the rules.
 */
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { parseDuration } from "../../core/duration.js";
import type { Reasoning, ReasoningStatus } from "../../ports/reasoning.js";
import { ClaudeReasoning } from "./claude.js";
import { FallbackReasoning } from "./fallback.js";
import { FaultReasoning, loadFaultScript } from "./fault.js";
import { LocalLlmReasoning } from "./local-llm.js";
import { RulesReasoning } from "./rules.js";

const ReasoningConfig = z.object({
  adapter: z.enum(["rules", "llm", "fault"]),
  llm: z.object({
    provider: z.enum(["local", "claude"]).default("claude"),
    base_url: z.string().url().optional(),
    think: z.boolean().default(false),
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
  // `fault` alone answers with the rules; the scripted faults are layered on by withFaults (SIM_LLM_FAULTS).
  if (c.adapter === "fault")
    return new Degraded("fault adapter: rules plus scripted faults from SIM_LLM_FAULTS");
  const timeoutMs = parseDuration(c.llm.timeout) * 1000;
  let model: Reasoning;
  if (c.llm.provider === "local") {
    const baseUrl = env["LOCAL_LLM_BASE_URL"] || c.llm.base_url;
    if (!baseUrl) return new Degraded("reasoning.llm.base_url not set; using the rules adapter");
    const apiKey = env["LOCAL_LLM_API_KEY"];
    model = new LocalLlmReasoning({
      baseUrl,
      model: c.llm.model,
      timeoutMs,
      think: c.llm.think,
      ...(apiKey ? { apiKey } : {}),
    });
  } else {
    if (!env["ANTHROPIC_API_KEY"]) return new Degraded("ANTHROPIC_API_KEY not set; using the rules adapter");
    const client = new Anthropic({ timeout: timeoutMs, maxRetries: 1 });
    model = new ClaudeReasoning(client, { model: c.llm.model, effort: c.llm.effort });
  }
  return new FallbackReasoning(model, new RulesReasoning(), {
    failureThreshold: c.llm.circuit_breaker.failure_threshold,
    resetAfterMs: parseDuration(c.llm.circuit_breaker.reset_after) * 1000,
  });
}

/** The local model endpoint to health-probe, when the LLM adapter with the local provider is configured. */
export function localModelEndpoint(
  raw: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { baseUrl: string; model: string; apiKey?: string } | null {
  const c = ReasoningConfig.safeParse(raw);
  if (!c.success || c.data.adapter !== "llm" || c.data.llm.provider !== "local") return null;
  const baseUrl = env["LOCAL_LLM_BASE_URL"] || c.data.llm.base_url;
  if (!baseUrl) return null;
  const apiKey = env["LOCAL_LLM_API_KEY"];
  return { baseUrl, model: c.data.llm.model, ...(apiKey ? { apiKey } : {}) };
}

/** Wraps the configured adapter with the scripted agent faults for the listed environments, if any. */
export function withFaults(
  reasoning: Reasoning,
  fixturesDir: string,
  environments: readonly string[],
): Reasoning {
  if (environments.length === 0) return reasoning;
  return new FaultReasoning(reasoning, loadFaultScript(fixturesDir), environments);
}
