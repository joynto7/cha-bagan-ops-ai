import { describe, expect, it } from "vitest";
import { localModelEndpoint } from "../../src/adapters/reasoning/factory.js";
import { probeLocalModel } from "../../src/adapters/reasoning/local-llm.js";

const answer = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const target = { baseUrl: "http://llm.test/v1", model: "qwen3.5:4b", timeoutMs: 500 };

describe("local model health probe (R13: LLM down is labelled at once)", () => {
  it("up only when the server serves the configured model", async () => {
    const list = { data: [{ id: "qwen3.5:4b" }, { id: "llama3.1:8b" }] };
    expect(await probeLocalModel(target, answer(200, list))).toEqual({
      up: true,
      detail: "qwen3.5:4b served",
    });
    const other = await probeLocalModel(target, answer(200, { data: [{ id: "qwen3.5:9b" }] }));
    expect(other).toEqual({ up: false, detail: "model qwen3.5:4b not served (server has: qwen3.5:9b)" });
  });

  it("an unreachable server, an error status or a junk list is down", async () => {
    const refused = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect((await probeLocalModel(target, refused)).detail).toMatch(/unreachable: connect ECONNREFUSED/);
    expect(await probeLocalModel(target, answer(503, {}))).toEqual({
      up: false,
      detail: "model server answered 503",
    });
    expect((await probeLocalModel(target, answer(200, { models: [] }))).up).toBe(false);
  });

  it("probes only a configured local LLM; the env base URL wins", () => {
    const raw = {
      adapter: "llm",
      llm: {
        provider: "local",
        base_url: "http://localhost:11434/v1",
        model: "qwen3.5:4b",
        effort: "medium",
        timeout: "30s",
        circuit_breaker: { failure_threshold: 3, reset_after: "60s" },
      },
    };
    expect(localModelEndpoint(raw, {})).toEqual({
      baseUrl: "http://localhost:11434/v1",
      model: "qwen3.5:4b",
    });
    expect(localModelEndpoint(raw, { LOCAL_LLM_BASE_URL: "http://127.0.0.1:9/v1" })?.baseUrl).toBe(
      "http://127.0.0.1:9/v1",
    );
    expect(localModelEndpoint({ ...raw, adapter: "rules" }, {})).toBeNull();
    expect(localModelEndpoint({ ...raw, llm: { ...raw.llm, provider: "claude" } }, {})).toBeNull();
  });
});
