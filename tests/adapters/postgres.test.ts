import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, migrate, ping, type Db } from "../../src/adapters/postgres/db.js";
import { PgAuditStore, PgIncidents, PgObservations } from "../../src/adapters/postgres/stores.js";
import { FixtureCatalog } from "../../src/adapters/fixture/catalog.js";
import { RandomIds } from "../../src/adapters/ids.js";

// Integration tests run when Postgres is reachable (docker compose locally, a service container in CI).
const url = process.env["DATABASE_URL"] ?? "postgres://chabagan:change-me@localhost:5432/chabagan";
const probe = createDb(url);
const available = await ping(probe);
await probe.end();

describe.skipIf(!available)("Postgres stores", () => {
  let db: Db;
  const ids = new RandomIds();
  // A unique scenario key per run keeps the test independent of whatever the demo stored.
  const key = ids.next("TEST");

  beforeAll(async () => {
    db = createDb(url);
    await migrate(db);
  });
  afterAll(async () => {
    await db.query("DELETE FROM observation_sets WHERE scenario_id = $1", [key]);
    await db.end();
  });

  it("migrations are idempotent", async () => {
    expect(await migrate(db)).toEqual([]);
  });

  it("observations survive a restart (new pool reads what the old one stored)", async () => {
    const set = (await new FixtureCatalog("fixtures").load("C", "corrected"))!;
    await new PgObservations(db).save("corrected", { ...set, scenarioId: key });
    const fresh = createDb(url);
    try {
      const back = await new PgObservations(fresh).get(key, "corrected");
      expect(back?.requests).toHaveLength(set.requests.length);
      expect(back?.requests.filter((r) => r.meshRejected)).toHaveLength(9000);
    } finally {
      await fresh.end();
    }
  });

  it("history is append-only", async () => {
    const audit = new PgAuditStore(db);
    const entityId = ids.next("INC");
    await audit.append([
      {
        id: ids.next("EVT"),
        entityId,
        type: "incident_detected",
        actor: { id: "t", role: "system" },
        timestamp: new Date().toISOString(),
        note: "test",
        after: { status: "DETECTED" },
      },
    ]);
    expect((await audit.history(entityId)).map((e) => e.type)).toEqual(["incident_detected"]);
    await expect(db.query("DELETE FROM history_events WHERE entity_id = $1", [entityId])).rejects.toThrow(
      /append-only/,
    );
  });

  it("idempotency keys keep the first outcome", async () => {
    const audit = new PgAuditStore(db);
    const k = ids.next("IDEM");
    await audit.rememberIdempotent(k, { n: 1 });
    await audit.rememberIdempotent(k, { n: 2 });
    expect(await audit.recallIdempotent(k)).toEqual({ n: 1 });
  });

  it("incident projection round-trips", async () => {
    const incidents = new PgIncidents(db);
    const id = ids.next("INC");
    const record = {
      id,
      scenarioId: key,
      reading: "corrected" as const,
      summary: "s",
      status: "DETECTED" as const,
      severity: "SEV-3" as const,
      detectedAt: "2026-12-02T20:05:00.000Z",
      assessment: {} as never,
      attribution: null,
      decision: null,
      plan: null,
      execution: null,
    };
    await incidents.save(record);
    expect(await incidents.get(id)).toEqual(record);
    const decided = {
      ...record,
      status: "ATTRIBUTED" as const,
      decision: {
        decision: "confirmed" as const,
        actor: { id: "t", role: "on-call-sre" as const },
        at: record.detectedAt,
        note: "ok",
      },
    };
    await incidents.save(decided);
    expect(await incidents.get(id)).toEqual(decided);
    expect((await incidents.findOpen(key, "corrected"))?.id).toBe(id);
    await db.query("DELETE FROM incidents WHERE id = $1", [id]);
  });
});
