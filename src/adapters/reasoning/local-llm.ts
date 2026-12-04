/**
 * Local open-weight model (default: Qwen 3.5 4B served by Ollama) behind the Reasoning port, spoken to
 * through the OpenAI-compatible `/chat/completions` endpoint with plain `fetch` — the same adapter works
 * with Ollama, llama.cpp server, vLLM or LM Studio. Answers are constrained with the zod schema as a
 * JSON schema (`response_format`), then validated by LlmReasoning like every other model.
 * A small model breaks JSON more often, so an answer that does not parse is asked for once more (a fresh
 * request, never an edit of the bad text); a second failure throws and the circuit breaker falls back.
 * Thinking is off by default (`reasoning_effort: "none"`): measured live on Qwen 3.5 4B, a one-line
 * classification took 135 s with thinking and 1 s without, and only the latter fit the request timeout.
 */
import { z } from "zod";
import { LlmReasoning, ReasoningOutputError, SYSTEM, unwrapJson } from "./llm-reasoning.js";

export interface LocalLlmOptions {
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly apiKey?: string;
  /** Extra attempts when the answer is not valid JSON for the schema. */
  readonly retries?: number;
  readonly maxTokens?: number;
  /** Let the model think before answering (much slower on a small local model). Default off. */
  readonly think?: boolean;
}

type Fetch = typeof fetch;

const Completion = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).partial().nullish(),
});

const ModelList = z.object({ data: z.array(z.object({ id: z.string() })) });

/**
 * Token-free health probe (R13): is the model server up, and does it serve the configured model? A
 * missing model would otherwise only show once three answers had failed and the breaker opened.
 */
export async function probeLocalModel(
  o: {
    readonly baseUrl: string;
    readonly model: string;
    readonly timeoutMs: number;
    readonly apiKey?: string;
  },
  fetchImpl: Fetch = fetch,
): Promise<{ up: boolean; detail: string }> {
  try {
    const res = await fetchImpl(`${o.baseUrl.replace(/\/$/, "")}/models`, {
      headers: o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {},
      signal: AbortSignal.timeout(o.timeoutMs),
    });
    if (!res.ok) return { up: false, detail: `model server answered ${res.status}` };
    const list = ModelList.safeParse(await res.json());
    if (!list.success) return { up: false, detail: "model server sent an unreadable model list" };
    const ids = list.data.data.map((m) => m.id);
    return ids.includes(o.model)
      ? { up: true, detail: `${o.model} served` }
      : { up: false, detail: `model ${o.model} not served (server has: ${ids.join(", ") || "none"})` };
  } catch (err) {
    return { up: false, detail: `model server unreachable: ${(err as Error).message}` };
  }
}

export class LocalLlmReasoning extends LlmReasoning {
  protected readonly model: string;

  constructor(
    private readonly options: LocalLlmOptions,
    private readonly fetchImpl: Fetch = fetch,
  ) {
    super();
    this.model = options.model;
  }

  private async chat(body: Record<string, unknown>) {
    const url = `${this.options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.options.model,
        temperature: 0,
        stream: false,
        ...(this.options.think ? {} : { reasoning_effort: "none" }),
        ...body,
      }),
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });
    if (!res.ok) throw new Error(`local LLM HTTP ${res.status}`);
    const parsed = Completion.safeParse(await res.json());
    if (!parsed.success) throw new ReasoningOutputError("local LLM returned an unexpected response shape");
    const { choices, usage } = parsed.data;
    return {
      text: choices[0]!.message.content ?? "",
      tokens: (usage?.prompt_tokens ?? 0) + (usage?.completion_tokens ?? 0),
    };
  }

  protected async step(system: string, user: string) {
    return this.chat({
      max_tokens: 1500,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    });
  }

  protected async structured(schema: z.ZodType, task: string, data: string) {
    const request = {
      max_tokens: this.options.maxTokens ?? 2000,
      response_format: {
        type: "json_schema",
        json_schema: { name: "answer", strict: true, schema: z.toJSONSchema(schema) },
      },
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: `${task}\n\n${data}` },
      ],
    };
    let last: unknown;
    for (let attempt = 0; attempt <= (this.options.retries ?? 1); attempt++) {
      const { text } = await this.chat(request);
      try {
        const json: unknown = JSON.parse(unwrapJson(text));
        if (schema.safeParse(json).success) return json;
        last = json;
      } catch {
        last = text;
      }
    }
    // Hand the last answer to LlmReasoning's validation so the rejection names what was wrong.
    if (typeof last === "string") throw new ReasoningOutputError("output failed validation: not JSON");
    return last;
  }
}
