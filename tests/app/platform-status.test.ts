import { describe, expect, it } from "vitest";
import {
  PlatformStatusService,
  reasoningHealth,
  type DependencyCheck,
} from "../../src/app/platform-status.js";

const dep = (name: string, impact: DependencyCheck["impact"], up: boolean): DependencyCheck => ({
  name,
  impact,
  check: async () => ({ up, detail: up ? "ok" : "down" }),
});

describe("platform status and degraded modes", () => {
  it("is normal and ready when every dependency answers", async () => {
    const s = await new PlatformStatusService("api-1", () => [
      dep("db", "store", true),
      dep("llm", "llm", true),
    ]).status();
    expect(s).toMatchObject({ mode: "normal", ready: true, labels: [] });
  });

  it("labels each degradation and stays ready while the store is up", async () => {
    const s = await new PlatformStatusService("api-1", () => [
      dep("db", "store", true),
      dep("llm", "llm", false),
      dep("loki", "telemetry", false),
      dep("collector", "collector", false),
    ]).status();
    expect(s.mode).toBe("degraded");
    expect(s.ready).toBe(true);
    expect(s.labels.join(" | ")).toMatch(/rules adapter answers/);
    expect(s.labels.join(" | ")).toMatch(/backup path/);
    expect(s.labels.join(" | ")).toMatch(/no double-counting/);
  });

  it("is read-only and not ready when the state store / audit trail is down (fail-closed)", async () => {
    const s = await new PlatformStatusService("api-1", () => [dep("db", "store", false)]).status();
    expect(s).toMatchObject({ mode: "read-only", ready: false });
    expect(s.labels[0]).toMatch(/remediation refused/);
  });

  it("a throwing probe counts as down, never as up", async () => {
    const boom: DependencyCheck = {
      name: "tempo",
      impact: "telemetry",
      check: () => Promise.reject(new Error("ECONNREFUSED")),
    };
    const s = await new PlatformStatusService("api-1", () => [boom]).status();
    expect(s.dependencies[0]).toMatchObject({ up: false, detail: "ECONNREFUSED" });
  });

  it("draining makes the instance not ready so the balancer routes elsewhere", async () => {
    const svc = new PlatformStatusService("api-2", () => [dep("db", "store", true)]);
    svc.drain();
    const s = await svc.status();
    expect(s.ready).toBe(false);
    expect(s.labels[0]).toMatch(/draining/);
  });

  it("caches probes briefly so readiness checks do not hammer dependencies", async () => {
    let calls = 0;
    let t = 0;
    const counting: DependencyCheck = {
      name: "db",
      impact: "store",
      check: async () => (calls++, { up: true, detail: "ok" }),
    };
    const svc = new PlatformStatusService(
      "api-1",
      () => [counting],
      () => t,
      2000,
    );
    await svc.status();
    await svc.status();
    expect(calls).toBe(1);
    t = 2500;
    await svc.status();
    expect(calls).toBe(2);
  });
});

describe("reasoning dependency health (R13: labelled degraded mode when the LLM is down)", () => {
  it("a configured LLM that answers is up, whichever model (Claude or local)", () => {
    expect(reasoningHealth({ adapter: "llm:claude-opus-5-5", available: true }, "llm").up).toBe(true);
    expect(reasoningHealth({ adapter: "llm:qwen3.5:4b", available: true }, "llm").up).toBe(true);
  });

  it("an open breaker or rules standing in for the configured LLM is down, with the reason", () => {
    const open = reasoningHealth(
      { adapter: "llm:qwen3.5:4b", available: false, reason: "circuit open: 3 consecutive failures" },
      "llm",
    );
    expect(open).toEqual({ up: false, detail: "llm:qwen3.5:4b — circuit open: 3 consecutive failures" });
    const standIn = reasoningHealth(
      { adapter: "rules", available: true, reason: "ANTHROPIC_API_KEY not set; using the rules adapter" },
      "llm",
    );
    expect(standIn.up).toBe(false);
  });

  it("rules or fault configured on purpose is not a degradation", () => {
    expect(reasoningHealth({ adapter: "rules", available: true }, "rules").up).toBe(true);
    expect(reasoningHealth({ adapter: "rules", available: true, reason: "fault adapter" }, "fault").up).toBe(
      true,
    );
  });
});
