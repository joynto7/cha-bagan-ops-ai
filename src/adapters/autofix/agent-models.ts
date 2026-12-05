/**
 * Models behind the remediation agent (AgentModel port). Only the vendor call lives here; the agent loop
 * owns prompts, budgets and every check on the answer.
 *
 *   ClaudeAgentModel — Claude via @anthropic-ai/sdk. Assistant turns are sent back as the SDK returned them
 *                      (append-only), so thinking blocks stay valid. Server-side refusal fallback is on.
 *   LocalAgentModel  — any OpenAI-compatible /chat/completions server (Ollama, vLLM, llama.cpp, LM Studio).
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentModel, AgentReply, AgentTurn } from "../../ports/autofix.js";

export interface ClaudeAgentOptions {
  readonly model: string;
  readonly effort: "low" | "medium" | "high" | "xhigh" | "max";
  readonly maxTokens: number;
  readonly timeoutMs: number;
}

export class ClaudeAgentModel implements AgentModel {
  readonly name: string;
  constructor(
    private readonly client: Anthropic,
    private readonly o: ClaudeAgentOptions,
  ) {
    this.name = `claude:${o.model}`;
  }

  async complete(system: string, turns: readonly AgentTurn[]): Promise<AgentReply> {
    const response = await this.client.beta.messages.create(
      {
        model: this.o.model,
        max_tokens: this.o.maxTokens,
        system,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: this.o.effort },
        messages: turns.map((t) => ({
          role: t.role,
          content:
            t.role === "assistant" && Array.isArray(t.raw)
              ? (t.raw as Anthropic.Beta.BetaContentBlockParam[])
              : t.content,
        })),
      },
      { timeout: this.o.timeoutMs },
    );
    if (response.stop_reason === "refusal")
      throw new Error(`model declined (${response.stop_details?.category ?? "unspecified"})`);
    const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return {
      text,
      tokens: response.usage.input_tokens + response.usage.output_tokens,
      raw: response.content,
    };
  }
}

export interface LocalAgentOptions {
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly maxTokens: number;
  readonly apiKey?: string;
  /** Let a reasoning model think before answering (slower on small local models). */
  readonly think?: boolean;
}

export class LocalAgentModel implements AgentModel {
  readonly name: string;
  constructor(
    private readonly o: LocalAgentOptions,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.name = `local:${o.model}`;
  }

  async complete(system: string, turns: readonly AgentTurn[]): Promise<AgentReply> {
    const res = await this.fetchImpl(`${this.o.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.o.model,
        temperature: 0,
        stream: false,
        max_tokens: this.o.maxTokens,
        response_format: { type: "json_object" },
        ...(this.o.think ? {} : { reasoning_effort: "none" }),
        messages: [
          { role: "system", content: system },
          ...turns.map((t) => ({ role: t.role, content: t.content })),
        ],
      }),
      signal: AbortSignal.timeout(this.o.timeoutMs),
    });
    if (!res.ok) throw new Error(`local model HTTP ${res.status}`);
    const body = (await res.json()) as {
      choices?: { message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    return {
      text: body.choices?.[0]?.message?.content ?? "",
      tokens: (body.usage?.prompt_tokens ?? 0) + (body.usage?.completion_tokens ?? 0),
    };
  }
}
