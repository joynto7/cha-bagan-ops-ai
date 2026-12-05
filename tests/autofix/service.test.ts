import { describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { InMemoryAutofixStore } from "../../src/adapters/autofix/stores.js";
import { FixedClock } from "../../src/adapters/clock.js";
import {
  AutofixService,
  AutofixForbiddenError,
  AutofixStateError,
} from "../../src/app/autofix/autofix-service.js";
import { autofixHandler } from "../../src/api/autofix/routes.js";
import { InMemoryErrorSource } from "../../src/adapters/autofix/error-events.js";
import type { AutofixConfig } from "../../src/core/autofix/index.js";
import type { PatchGenerator } from "../../src/ports/autofix.js";
import {
  A_BEFORE,
  A_BUGGY,
  APP,
  cfg,
  event,
  FakeChangeRequests,
  FakeRepo,
  FakeSandbox,
  NULL_READ_STACK,
  settings,
} from "./helpers.js";

/** repro fails while the unguarded read is present; the suite fails when a file says BREAKS_TESTS. */
const judge = (files: Record<string, string>, label: string) => {
  if (label.startsWith("repro")) return files["src/a.js"]!.includes("merchant.profile.tier") ? 1 : 0;
  if (label.startsWith("tests")) return Object.values(files).some((t) => t.includes("BREAKS_TESTS")) ? 1 : 0;
  return 0;
};

function world(
  opts: {
    config?: Partial<AutofixConfig>;
    judge?: typeof judge;
    patcher?: PatchGenerator;
    suspect?: boolean;
  } = {},
) {
  const repo = new FakeRepo(
    { R1: { "src/a.js": A_BEFORE, "src/app.js": APP }, R2: { "src/a.js": A_BUGGY, "src/app.js": APP } },
    opts.suspect === false
      ? null
      : {
          revision: "R2",
          parentRevision: "R1",
          author: "dev <d@x>",
          committedAt: new Date("2026-12-05T00:00:00Z").toISOString(),
          message: "feat",
          files: [{ path: "src/a.js", before: A_BEFORE, after: A_BUGGY }],
        },
  );
  const sandbox = new FakeSandbox(repo, opts.judge ?? judge);
  const crs = new FakeChangeRequests();
  const store = new InMemoryAutofixStore();
  const clock = new FixedClock(new Date("2026-12-05T03:00:00Z")); // after every seeded event;
  let i = 0;
  const domain = cfg(opts.config);
  const service = new AutofixService({
    store,
    repo,
    sandbox,
    changeRequests: crs,
    patcher: opts.patcher ?? null,
    clock,
    ids: { next: (p: string) => `${p}-${++i}` },
    settings: () => ({
      domain,
      commands: { test: "npm test", build: null, repro: "node replay.js {input}", timeoutMs: 1000 },
      branchPrefix: "autofix/",
    }),
  });
  return { repo, sandbox, crs, store, clock, service };
}

async function seeded(
  w: ReturnType<typeof world>,
  n = 4,
  p: Parameters<typeof event>[0] = { stack: NULL_READ_STACK },
) {
  await w.service.ingest(Array.from({ length: n }, () => event(p)));
  const [view] = await w.service.signatures();
  return view!;
}

const owner = { id: "o", role: "service-owner" as const };

describe("AutofixService", () => {
  it("proves the fix, opens one change request, and is idempotent per fingerprint@revision", async () => {
    const w = world();
    const view = await seeded(w);
    const { run } = await w.service.analyze(view.signature.fingerprint);
    expect(run.status).toBe("AWAITING_APPROVAL");
    expect(run.candidates.find((c) => c.candidate.id === run.chosenCandidateId)!.candidate.strategy).toBe(
      "optional_chaining_guard",
    );
    expect(run.baseline?.reproduced).toBe(true);
    expect(w.crs.opened).toHaveLength(1);
    expect(w.crs.opened[0]!.body).toContain("```diff");
    const again = await w.service.analyze(view.signature.fingerprint);
    expect(again.replayed).toBe(true);
    expect(w.crs.opened).toHaveLength(1);
    expect(run.history.map((h) => h.type)).toEqual(expect_types());
  });

  it("only approver roles can merge; merge starts monitoring; quiet window resolves", async () => {
    const w = world();
    const { run } = await w.service.analyze((await seeded(w)).signature.fingerprint);
    await expectReject(
      w.service.approve(run.id, { id: "s", role: "on-call-sre" }, ""),
      AutofixForbiddenError,
    );
    await expectReject(w.service.approve(run.id, { id: "a", role: "agent" }, ""), AutofixForbiddenError);
    const merged = await w.service.approve(run.id, owner, "lgtm");
    expect(merged.status).toBe("MONITORING");
    expect(w.crs.merged).toEqual(["CR-1"]);
    await expectReject(w.service.approve(run.id, owner, ""), AutofixStateError);
    w.clock.advance(60_000);
    expect((await w.service.monitor(run.id)).status).toBe("MONITORING"); // window not over yet
    w.clock.advance(cfg().monitor.windowSeconds * 1000);
    expect((await w.service.monitor(run.id)).status).toBe("RESOLVED");
  });

  it("a signature that keeps firing after the fix is compensated with a revert", async () => {
    const w = world();
    const { run } = await w.service.analyze((await seeded(w)).signature.fingerprint);
    await w.service.approve(run.id, owner, "");
    w.clock.advance(1000);
    await w.service.ingest([event({ stack: NULL_READ_STACK, timestamp: w.clock.now().toISOString() })]);
    const r = await w.service.monitor(run.id);
    expect(r.status).toBe("REVERTED");
    expect(w.crs.reverted).toEqual(["CR-1"]);
  });

  it("L3 merges an allow-listed proven fix without waiting; a reject is recorded", async () => {
    const l3 = world({ config: { autonomy: "L3", l3Allowlist: ["optional_chaining_guard"] } });
    const { run } = await l3.service.analyze((await seeded(l3)).signature.fingerprint);
    expect(run.status).toBe("MONITORING");
    const l2 = world();
    const { run: r2 } = await l2.service.analyze((await seeded(l2)).signature.fingerprint);
    expect((await l2.service.reject(r2.id, owner, "prefer a schema default")).status).toBe("REJECTED");
  });

  it("a regression in the suite rejects the candidate and falls through to the next one", async () => {
    // The optional-chaining patch "breaks the tests"; the revert does not.
    const w = world({
      judge: (files, label) =>
        label.startsWith("tests") && files["src/a.js"]!.includes("profile?.tier") ? 1 : judge(files, label),
    });
    const { run } = await w.service.analyze((await seeded(w)).signature.fingerprint);
    const chosen = run.candidates.find((c) => c.candidate.id === run.chosenCandidateId)!;
    expect(chosen.candidate.strategy).toBe("revert_suspect_change");
    expect(
      run.candidates.find((c) => c.candidate.strategy === "optional_chaining_guard")!.verification!
        .noRegression,
    ).toBe(false);
  });

  it("does not open a change request when the defect does not reproduce", async () => {
    const w = world({ judge: (_f, label) => (label.startsWith("repro") ? 0 : 0) });
    const { run } = await w.service.analyze((await seeded(w)).signature.fingerprint);
    expect(run).toMatchObject({ status: "SUGGESTED", decision: { code: "not_reproduced" } });
    expect(w.crs.opened).toHaveLength(0);
    // A human may still promote the suggestion, on their own authority.
    expect((await w.service.propose(run.id, owner, "reviewed by hand")).status).toBe("AWAITING_APPROVAL");
  });

  it("hands non-code errors over without touching the sandbox", async () => {
    const w = world();
    const view = await seeded(w, 3, {
      stack: "Error: connect ECONNREFUSED 10.0.0.1:5432\n    at q (/app/src/a.js:2:3)",
    });
    const { run } = await w.service.analyze(view.signature.fingerprint);
    expect(run.status).toBe("HANDED_OFF");
    expect(w.sandbox.runs).toHaveLength(0);
  });

  it("asks the model only when no rule candidate is proven, and caps it to human approval", async () => {
    let asked = 0;
    const patcher: PatchGenerator = {
      name: "fake-model",
      async propose(req) {
        asked++;
        const before = req.files.get("src/a.js")!;
        return {
          patch: {
            title: "model fix",
            rationale: "r",
            tokens: 42,
            edits: [
              {
                path: "src/a.js",
                before,
                after: before.replace("merchant.profile.tier", "(merchant.profile ?? {}).tier"),
              },
            ],
          },
          reason: "ok",
        };
      },
    };
    // Rules find nothing (no suspect, and the strategies are blinded by an unknown message shape).
    const w = world({ patcher, suspect: false, config: { autonomy: "L3" } });
    const view = await seeded(w, 3, {
      stack: NULL_READ_STACK.replace(
        "Cannot read properties of undefined (reading 'tier')",
        "profile missing",
      ),
    });
    const { run } = await w.service.analyze(view.signature.fingerprint);
    expect(asked).toBe(1);
    expect(run.usage.modelTokens).toBe(42);
    expect(run).toMatchObject({
      status: "AWAITING_APPROVAL",
      decision: { outcome: "open_change_request", approvalRequired: true },
    });
  });

  it("respects the sandbox budget", async () => {
    const w = world({ config: { budget: { ...cfg().budget, maxSandboxRuns: 2 } } });
    const { run } = await w.service.analyze((await seeded(w)).signature.fingerprint);
    expect(run.status).not.toBe("AWAITING_APPROVAL");
    expect(w.sandbox.runs.length).toBeLessThanOrEqual(2);
  });

  it("does not compete with a human already working on the file", async () => {
    const w = world();
    w.repo.activity = [
      {
        kind: "branch",
        ref: "fix/tier",
        author: "alice <a@x>",
        at: "2026-12-05T02:55:00Z",
        paths: ["src/a.js"],
      },
    ];
    const { run } = await w.service.analyze((await seeded(w)).signature.fingerprint);
    expect(run).toMatchObject({ status: "SUGGESTED", decision: { code: "human_working_on_it" } });
    expect(w.crs.opened).toHaveLength(0);
  });
});

describe("AutoFix HTTP API", () => {
  async function serve() {
    const w = world();
    const server: Server = createServer(
      autofixHandler({ service: w.service, source: new InMemoryErrorSource(), settings }),
    );
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown, role?: string) => {
      const res = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json", ...(role ? { "x-demo-role": role } : {}) },
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> };
    };
    return { w, call, close: () => new Promise((r) => server.close(r)) };
  }

  it("follows the validation order and error body shape", async () => {
    const { call, close } = await serve();
    try {
      expect((await call("POST", "/autofix/events", "{bad")).status).toBe(400);
      expect((await call("POST", "/autofix/events", { format: "xml", events: [1] })).body).toMatchObject({
        error: "invalid_request",
        detail: { field: "format" },
      });
      expect((await call("POST", "/autofix/runs", { fingerprint: "nope" })).status).toBe(400);
      expect(
        (await call("POST", "/autofix/runs", { fingerprint: "0123456789abcdef" }, "system")).status,
      ).toBe(403);
      expect((await call("POST", "/autofix/runs", { fingerprint: "0123456789abcdef" })).status).toBe(404);
      expect((await call("POST", "/autofix/runs/AF-404/approve", {}, "service-owner")).body).toMatchObject({
        error: "not_found",
      });
      const ing = await call("POST", "/autofix/events", {
        format: "generic",
        events: [1, ...Array.from({ length: 3 }, () => ({ ...event({ stack: NULL_READ_STACK }) }))],
      });
      expect(ing).toMatchObject({ status: 202, body: { accepted: 3, added: 3, rejected: [{ index: 0 }] } });
      const sigs = (await call("GET", "/autofix/signatures")).body["signatures"] as {
        signature: { fingerprint: string };
      }[];
      const created = await call(
        "POST",
        "/autofix/runs",
        { fingerprint: sigs[0]!.signature.fingerprint },
        "on-call-sre",
      );
      expect(created.status).toBe(201);
      const id = (created.body["run"] as { id: string }).id;
      expect((await call("POST", `/autofix/runs/${id}/approve`, {}, "on-call-sre")).status).toBe(403);
      expect((await call("POST", `/autofix/runs/${id}/monitor`, {})).status).toBe(409);
      expect(
        (await call("POST", `/autofix/runs/${id}/approve`, { note: "ok" }, "service-owner")).body,
      ).toMatchObject({ status: "MONITORING" });
      expect((await call("GET", "/autofix/health")).body).toEqual({ status: "ok" });
    } finally {
      await close();
    }
  });
});

function expect_types() {
  return [
    "errors_grouped",
    "triaged",
    "localized",
    "candidates_proposed",
    "policy_checked",
    "baseline_run",
    "baseline_run",
    "candidate_verified",
    "gate_decided",
    "change_request_opened",
  ];
}

async function expectReject(p: Promise<unknown>, type: new (...a: never[]) => Error) {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err instanceof type).toBe(true);
}
