/**
 * Claude adapter for the Reasoning port (via @anthropic-ai/sdk). Only the two vendor calls live here;
 * prompts, the untrusted-data envelope and every output check are shared in LlmReasoning.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { LlmReasoning, ReasoningOutputError, SYSTEM } from "./llm-reasoning.js";

export { ReasoningOutputError };

export interface ClaudeOptions {
  readonly model: string;
  readonly effort: "low" | "medium" | "high";
  readonly maxTokens?: number;
}

export class ClaudeReasoning extends LlmReasoning {
  protected readonly model: string;

  constructor(
    private readonly client: Anthropic,
    private readonly options: ClaudeOptions,
  ) {
    super();
    this.model = options.model;
  }

  protected async step(system: string, user: string) {
    const response = await this.client.messages.create({
      model: this.options.model,
      max_tokens: 1500,
      system,
      messages: [{ role: "user", content: user }],
    });
    const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return { text, tokens: response.usage.input_tokens + response.usage.output_tokens };
  }

  protected async structured(schema: z.ZodType, task: string, data: string) {
    const response = await this.client.messages.parse({
      model: this.options.model,
      max_tokens: this.options.maxTokens ?? 4000,
      system: SYSTEM,
      messages: [{ role: "user", content: `${task}\n\n${data}` }],
      output_config: { format: zodOutputFormat(schema), effort: this.options.effort },
    });
    if (response.stop_reason === "refusal") throw new ReasoningOutputError("model refused the request");
    return response.parsed_output;
  }
}
