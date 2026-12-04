/**
 * §19 chaos test: kill the worker and the LLM adapter mid-incident — no action lost or duplicated.
 * Runs on Postgres (the production outbox, FOR UPDATE SKIP LOCKED) in a throwaway database so it never
 * touches demo data; skipped when Postgres is not reachable (CI runs it against its service container).
 * The Collector outage is drilled against the live stack (`npm run chaos -- collector-outage`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/adapters/config/yaml-config.js";
import { FixedClock } from "../../src/adapters/clock.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { RandomIds } from "../../src/adapters/ids.js";
import { createDb, migrate, ping, type Db } from "../../src/adapters/postgres/db.js";
import { PgAuditStore, PgIncidents, PgObservations, PgOutbox } from "../../src/adapters/postgres/stores.js";
import { FallbackReasoning } from "../../src/adapters/reasoning/fallback.js";
import { RulesReasoning } from "../../src/adapters/reasoning/rules.js";
import { createRemediation } from "../../src/adapters/remediation/index.js";
import { DecideIncident } from "../../src/app/decide.js";
import { ExecuteIncident, drainOutbox } from "../../src/app/execute.js";
import { ObserveScenario } from "../../src/app/observe.js";
import type { IncidentRecord } from "../../src/app/repositories.js";
import type { Reasoning, ReasoningStatus } from "../../src/ports/reasoning.js";
import type { Remediation } from "../../src/ports/remediation.js";

const url = process.env["DATABASE_URL"] ?? "postgres://chabagan:change-me@localhost:5432/chabagan";
const probe = createDb(url);
const available = await ping(probe);
await probe.end();

const sre = { id: "sre-demo", role: "on-call-sre" as const };
const engineer = { id: "pe-demo", role: "platform-engineer" as const };

/** An LLM adapter that answers like the rules until it is killed; then every call is refused. */
class KillableLlm extends RulesReasoning {
  killed = false;
  calls = { ok: 0, refused: 0 };
  override async status(): Promise<ReasoningStatus> {
    return { adapter: "llm:chaos-model", available: true };
  }
  override async classifyLogs(lines: Parameters<Reasoning["classifyLogs"]>[0]) {
    if (this.killed) {
      this.calls.refused++;
      throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
    }
    this.calls.ok++;
    return super.classifyLogs(lines);
  }
}

describe.skipIf(!available)("chaos: worker and LLM adapter killed mid-incident (§19)", () => {
  const name = `chabagan_chaos_${process.pid}_${Date.now()}`;
  const dbUrl = (() => {
    const u = new URL(url);
    u.pathname = `/${name}`;
    return u.toString();
  })();
  let admin: Db;
  let db: Db;

  beforeAll(async () => {
    admin = createDb(url);
    await admin.query(`CREATE DATABASE ${name}`);
    db = createDb(dbUrl);
    // DROP ... WITH (FORCE) below may terminate a connection that is still closing; that is expected.
    db.on("error", () => {});
    await migrate(db);
  });
  afterAll(async () => {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("the action is applied exactly once and analysis continues on the rules", async () => {
    const config = loadConfig("config/platform.yaml");
    const catalog = new FixtureCatalog("fixtures");
    const clock = new FixedClock(new Date("2026-12-02T20:05:00Z"));
    const incidents = new PgIncidents(db);
    const deps = {
      source: { load: (id: string, r: "part1" | "corrected") => catalog.load(id, r) },
      observations: new PgObservations(db),
      incidents,
      audit: new PgAuditStore(db),
      clock,
      config: () => config,
      ids: new RandomIds(),
    };
    const llm = new KillableLlm();
    const reasoning = new FallbackReasoning(llm, new RulesReasoning(), {
      failureThreshold: 3,
      resetAfterMs: 60_000,
    });
    // The cluster / Git outlive the worker: one remediation adapter across the restart, counting effects.
    const cluster = createRemediation("fixtures", clock, config.safety.selfHealRevertSeconds);
    const effects: string[] = [];
    const remediation: Remediation = Object.assign(Object.create(cluster) as Remediation, {
      execute: async (c: Parameters<Remediation["execute"]>[0]) => {
        const out = await cluster.execute(c);
        if (!out.replayed && out.applied) effects.push(c.idempotencyKey);
        return out;
      },
    });
    const observe = new ObserveScenario(deps);
    const decide = new DecideIncident({ ...deps, reasoning });
    const execute = new ExecuteIncident({ ...deps, decide, remediation });

    // 1. Incident A with the LLM answering.
    const { incident } = await observe.replay("A", "corrected", sre);
    let rec: IncidentRecord = await decide.attribute(incident!.id);
    expect(llm.calls.ok).toBeGreaterThan(0);
    rec = await decide.review(rec.id, sre, { decision: "confirm" });
    rec = await decide.plan(rec.id, sre);
    const action = rec.plan!.actions.find((a) => a.level === "roll_back")!;
    await execute.requestAction(
      rec.id,
      { planId: rec.plan!.id, actionId: action.id, idempotencyKey: "chaos-1", approve: true, note: "revert" },
      engineer,
    );

    // 2. Kill the LLM adapter mid-incident.
    llm.killed = true;

    // 3. Kill the worker after the remediation side effect but before it persisted the result.
    let killed = false;
    const die = async () => {
      killed = true;
      throw new Error("worker killed (SIGKILL) before persisting");
    };
    const dying = Object.assign(Object.create(incidents) as PgIncidents, { save: die, saveWithJobs: die });
    const worker1 = new ExecuteIncident({ ...deps, incidents: dying, decide, remediation });
    await new PgOutbox(db).processNext((job) => worker1.runJob(job));
    expect(killed).toBe(true);
    expect(effects).toEqual(["chaos-1"]);

    // 4. A restarted worker (new pool) drains the same outbox.
    const restarted = createDb(dbUrl);
    restarted.on("error", () => {});
    try {
      await drainOutbox(new PgOutbox(restarted), execute);
    } finally {
      await restarted.end();
    }

    // No action lost: executed, verified, nothing left pending in the outbox.
    const after = (await incidents.get(rec.id))!;
    expect(after.status).toBe("VERIFYING");
    expect(after.execution!.actions.filter((a) => a.idempotencyKey === "chaos-1")).toHaveLength(1);
    expect(after.execution!.verifications).toHaveLength(1);
    const pending = await db.query("SELECT count(*)::int AS n FROM outbox WHERE processed_at IS NULL");
    expect(pending.rows[0].n).toBe(0);
    // None duplicated: one effect on the cluster, one executed event in the history.
    expect(effects).toEqual(["chaos-1"]);
    const history = await deps.audit.history(rec.id);
    expect(history.filter((e) => e.type === "action_executed")).toHaveLength(1);

    // 5. With the LLM dead, new incidents are still analysed (labelled rules fallback) and the breaker opens.
    for (const id of ["C", "D", "F"]) {
      const { incident: next } = await observe.replay(id, "corrected", sre);
      const done = await decide.attribute(next!.id);
      expect(["ATTRIBUTED", "NEEDS_REVIEW"]).toContain(done.status);
    }
    expect(llm.calls.refused).toBe(3);
    const status = await reasoning.status();
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/circuit open/);
  }, 30_000); // Postgres round trips under the full suite can pass the 5 s default
});
