import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readFileSync } from "node:fs";
import { AutofixConfigError, parseAutofixConfig } from "../../src/adapters/autofix/config.js";
import {
  fromIncidentLog,
  ingest,
  LokiErrorSource,
  parsePinoLine,
  parseSentryEvent,
  sanitizeInput,
} from "../../src/adapters/autofix/error-events.js";
import { GitHubChangeRequests } from "../../src/adapters/autofix/github.js";
import { LlmPatcher, validatePatchAnswer } from "../../src/adapters/autofix/llm-patcher.js";
import { A_BUGGY, NULL_READ_STACK } from "./helpers.js";

const STACK = NULL_READ_STACK;

describe("error-event ACL", () => {
  it("translates pino error lines and skips non-error lines", () => {
    const e = parsePinoLine(
      JSON.stringify({
        level: 50,
        time: 1764896400000,
        service: "svc",
        release: "abc123",
        route: "quote",
        status: 500,
        msg: "quote failed",
        input: { merchantId: "M-1", password: "hunter2" },
        err: {
          type: "TypeError",
          message: "Cannot read properties of undefined (reading 'tier')",
          stack: STACK,
        },
      }),
    )!;
    expect(e).toMatchObject({
      service: "svc",
      release: "abc123",
      errorType: "TypeError",
      status: 500,
      route: "quote",
      logMessage: "quote failed",
    });
    expect((e.input as Record<string, unknown>)["password"]).toBe("[redacted]");
    expect(e.timestamp).toBe(new Date(1764896400000).toISOString());
    expect(parsePinoLine(JSON.stringify({ level: 30, msg: "ok" }))).toBeNull();
    expect(() => parsePinoLine("not json")).toThrow(/not JSON/);
  });

  it("rebuilds a V8 stack from a Sentry event (frames oldest first) and reads its tags", () => {
    const e = parseSentryEvent({
      event_id: "abc",
      timestamp: "2026-12-05T01:00:00Z",
      release: "r9",
      environment: "prod",
      tags: [
        ["service", "payments"],
        ["http.status_code", "500"],
      ],
      transaction: "POST /quote",
      exception: {
        values: [
          {
            type: "TypeError",
            value: "x is undefined",
            stacktrace: {
              frames: [
                { abs_path: "/app/src/app.js", function: "handle", lineno: 5, colno: 1 },
                { abs_path: "/app/src/a.js", function: "quote", lineno: 2, colno: 33 },
              ],
            },
          },
        ],
      },
    });
    expect(e).toMatchObject({
      id: "abc",
      service: "payments",
      release: "r9",
      status: 500,
      route: "POST /quote",
    });
    expect(e.stack.split("\n")[1]).toBe("    at quote (/app/src/a.js:2:33)");
  });

  it("reports rejected items with a reason instead of guessing", () => {
    const r = ingest("generic", [
      { service: "s" },
      { timestamp: "2026-12-05T00:00:00Z", service: "s", stack: STACK },
      42,
    ]);
    expect(r.events).toHaveLength(1);
    expect(r.rejected.map((x) => x.index)).toEqual([0, 2]);
    expect(r.events[0]!.id).toMatch(/^ERR-[0-9a-f]{16}$/); // derived, stable
    expect(
      ingest("generic", [{ timestamp: "2026-12-05T00:00:00Z", service: "s", stack: STACK }]).events[0]!.id,
    ).toBe(r.events[0]!.id);
  });

  it("redacts secret-looking keys but keeps ordinary ones", () => {
    expect(
      sanitizeInput({ apiKey: "k", card_number: "4111", company: "Acme", nested: { token: "t", pan: "x" } }),
    ).toEqual({
      apiKey: "[redacted]",
      card_number: "[redacted]",
      company: "Acme",
      nested: { token: "[redacted]", pan: "[redacted]" },
    });
  });

  it("bridges an incident log line carrying a stack", () => {
    const line = {
      id: "LOG-1",
      timestamp: "2026-12-05T00:00:00Z",
      service: "svc",
      level: "error" as const,
      message: STACK,
      traceId: null,
    };
    expect(fromIncidentLog(line)).toMatchObject({ id: "ERR-LOG-1", errorType: "TypeError" });
    expect(fromIncidentLog({ ...line, message: "upstream_reset_before_response_started" })).toBeNull();
  });

  it("reads Loki query_range streams", async () => {
    let asked = "";
    const fake = (async (url: URL) => {
      asked = String(url);
      return new Response(
        JSON.stringify({
          data: {
            result: [
              {
                stream: { service: "svc" },
                values: [
                  [
                    "1",
                    JSON.stringify({
                      level: 50,
                      time: 1764896400000,
                      err: { type: "TypeError", message: "m", stack: STACK },
                    }),
                  ],
                  ["2", "garbage"],
                ],
              },
            ],
          },
        }),
      );
    }) as unknown as typeof fetch;
    const events = await new LokiErrorSource("http://loki:3100", '{service="svc"}', 100, 1000, fake).fetch(
      new Date(0),
      new Date(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.service).toBe("svc");
    expect(asked).toContain("/loki/api/v1/query_range");
  });
});

describe("config adapter", () => {
  const raw = () => parse(readFileSync("config/autofix.yaml", "utf8")) as Record<string, unknown>;
  it("loads the shipped config", () => {
    const s = parseAutofixConfig(raw());
    expect(s.domain.autonomy).toBe("L2");
    expect(s.domain.humanRecencySeconds).toBe(1800);
    expect(s.sandbox.repro).toContain("{input}");
  });
  it("names the offending field", () => {
    expect(() => parseAutofixConfig({ ...raw(), autonomy: "L9" })).toThrow(/autonomy: expected one of L0/);
    expect(() =>
      parseAutofixConfig({ ...raw(), policy: { ...(raw()["policy"] as object), max_files: 0 } }),
    ).toThrow(/policy\.max_files/);
    expect(() => parseAutofixConfig({ ...raw(), injection_patterns: ["(unclosed"] })).toThrow(
      AutofixConfigError,
    );
  });
});

describe("model patcher guardrails", () => {
  const files = new Map([["src/a.js", A_BUGGY]]);
  it("accepts unique search/replace edits on files it was shown", () => {
    const v = validatePatchAnswer(
      '```json\n{"title":"t","rationale":"r","edits":[{"path":"src/a.js","search":"merchant.profile.tier","replace":"merchant.profile?.tier"}]}\n```',
      files,
    );
    expect(v.patch?.edits[0]!.after).toContain("merchant.profile?.tier");
  });
  it("rejects unseen files, non-unique or missing search text, declines and non-JSON", () => {
    expect(
      validatePatchAnswer(
        '{"title":"t","rationale":"r","edits":[{"path":".github/ci.yml","search":"a","replace":"b"}]}',
        files,
      ).reason,
    ).toMatch(/not shown/);
    expect(
      validatePatchAnswer(
        '{"title":"t","rationale":"r","edits":[{"path":"src/a.js","search":"tier","replace":"x"}]}',
        files,
      ).reason,
    ).toMatch(/not unique/);
    expect(validatePatchAnswer('{"title":"","rationale":"unsure","edits":[]}', files).reason).toMatch(
      /declined/,
    );
    expect(validatePatchAnswer("I think you should", files).reason).toMatch(/not JSON/);
  });
  it("speaks the OpenAI-compatible API and survives an unavailable model", async () => {
    const ok = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"title":"t","rationale":"r","edits":[{"path":"src/a.js","search":"merchant.profile.tier","replace":"merchant.profile?.tier"}]}',
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      )) as unknown as typeof fetch;
    const patcher = new LlmPatcher(
      { provider: "local", baseUrl: "http://m/v1", model: "m", timeoutMs: 1000, maxTokens: 500 },
      ok,
    );
    const req = { files, samples: [] } as unknown as Parameters<LlmPatcher["propose"]>[0];
    const fakeReq = {
      ...req,
      signature: { errorType: "TypeError", service: "s", count: 1, frames: [] },
      localization: { primary: null, reason: "" },
      suspect: null,
    } as unknown as Parameters<LlmPatcher["propose"]>[0];
    const r = await patcher.propose(fakeReq);
    expect(r.patch?.tokens).toBe(15);
    const down = new LlmPatcher(
      { provider: "local", baseUrl: "http://m/v1", model: "m", timeoutMs: 1000, maxTokens: 500 },
      (async () => new Response("", { status: 503 })) as unknown as typeof fetch,
    );
    expect((await down.propose(fakeReq)).reason).toMatch(/model unavailable/);
  });
});

describe("GitHub change requests", () => {
  it("creates a branch, commits contents and opens a PR", async () => {
    const calls: string[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url.replace("https://api.github.com/repos/acme/pay", "")}`);
      if (init.method === "GET") return new Response(JSON.stringify({ sha: "blob1" }));
      if (url.endsWith("/pulls"))
        return new Response(JSON.stringify({ number: 7, html_url: "https://github.com/acme/pay/pull/7" }));
      if (url.includes("/contents/")) return new Response(JSON.stringify({ commit: { sha: "c1" } }));
      return new Response("{}");
    }) as unknown as typeof fetch;
    const gh = new GitHubChangeRequests({ repository: "acme/pay", token: "t", targetBranch: "main" }, fake);
    const ref = await gh.open({
      runId: "AF-1",
      baseRevision: "base",
      branch: "autofix/x",
      title: "fix",
      body: "b",
      edits: [{ path: "src/a.js", before: "a", after: "b" }],
    });
    expect(ref).toEqual({
      id: "7",
      url: "https://github.com/acme/pay/pull/7",
      branch: "autofix/x",
      headRevision: "c1",
    });
    expect(calls).toEqual([
      "POST /git/refs",
      "GET /contents/src/a.js?ref=autofix%2Fx",
      "PUT /contents/src/a.js",
      "POST /pulls",
    ]);
    expect(() => new GitHubChangeRequests({ repository: "bad", token: "t", targetBranch: "main" })).toThrow(
      /owner\/name/,
    );
  });
});
