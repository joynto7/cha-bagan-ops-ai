/** Postgres implementations of the observation, incident and audit stores. */
import type { Actor, HistoryEvent, HistoryEventType, ObservationSet } from "../../core/index.js";
import type {
  IncidentRecord,
  IncidentRepository,
  ObservationRepository,
  Reading,
} from "../../app/repositories.js";
import type { AuditStore } from "../../ports/audit-store.js";
import type { Db } from "./db.js";

export class PgObservations implements ObservationRepository {
  constructor(private readonly db: Db) {}

  async save(reading: Reading, set: ObservationSet) {
    await this.db.query(
      `INSERT INTO observation_sets (scenario_id, reading, payload) VALUES ($1, $2, $3)
       ON CONFLICT (scenario_id, reading) DO NOTHING`,
      [set.scenarioId, reading, JSON.stringify(set)],
    );
  }

  async get(scenarioId: string, reading: Reading) {
    const { rows } = await this.db.query<{ payload: ObservationSet }>(
      "SELECT payload FROM observation_sets WHERE scenario_id = $1 AND reading = $2",
      [scenarioId, reading],
    );
    return rows[0]?.payload ?? null;
  }
}

interface IncidentRow {
  id: string;
  scenario_id: string;
  reading: Reading;
  summary: string;
  status: IncidentRecord["status"];
  severity: IncidentRecord["severity"];
  detected_at: Date;
  assessment: IncidentRecord["assessment"];
  attribution: IncidentRecord["attribution"];
  decision: IncidentRecord["decision"];
  plan: IncidentRecord["plan"];
}

const toIncident = (r: IncidentRow): IncidentRecord => ({
  id: r.id,
  scenarioId: r.scenario_id,
  reading: r.reading,
  summary: r.summary,
  status: r.status,
  severity: r.severity,
  detectedAt: r.detected_at.toISOString(),
  assessment: r.assessment,
  attribution: r.attribution ?? null,
  decision: r.decision ?? null,
  plan: r.plan ?? null,
});

export class PgIncidents implements IncidentRepository {
  constructor(private readonly db: Db) {}

  async save(i: IncidentRecord) {
    await this.db.query(
      `INSERT INTO incidents (id, scenario_id, reading, summary, status, severity, detected_at, assessment,
         attribution, decision, plan)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (id) DO UPDATE SET summary = EXCLUDED.summary, status = EXCLUDED.status,
         severity = EXCLUDED.severity, assessment = EXCLUDED.assessment, attribution = EXCLUDED.attribution,
         decision = EXCLUDED.decision, plan = EXCLUDED.plan, updated_at = now()`,
      [
        i.id,
        i.scenarioId,
        i.reading,
        i.summary,
        i.status,
        i.severity,
        i.detectedAt,
        JSON.stringify(i.assessment),
        JSON.stringify(i.attribution),
        JSON.stringify(i.decision),
        JSON.stringify(i.plan),
      ],
    );
  }

  async get(id: string) {
    const { rows } = await this.db.query<IncidentRow>("SELECT * FROM incidents WHERE id = $1", [id]);
    return rows[0] ? toIncident(rows[0]) : null;
  }

  async list() {
    const { rows } = await this.db.query<IncidentRow>("SELECT * FROM incidents ORDER BY detected_at DESC");
    return rows.map(toIncident);
  }

  async findOpen(scenarioId: string, reading: Reading) {
    const { rows } = await this.db.query<IncidentRow>(
      `SELECT * FROM incidents WHERE scenario_id = $1 AND reading = $2 AND status <> 'RESOLVED'
       ORDER BY detected_at DESC LIMIT 1`,
      [scenarioId, reading],
    );
    return rows[0] ? toIncident(rows[0]) : null;
  }
}

interface EventRow {
  id: string;
  entity_id: string;
  type: HistoryEventType;
  actor: Actor;
  ts: Date;
  note: string;
  before: unknown;
  after: unknown;
}

export class PgAuditStore implements AuditStore {
  constructor(private readonly db: Db) {}

  async append(events: readonly HistoryEvent[]) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      for (const e of events) {
        await client.query(
          `INSERT INTO history_events (id, entity_id, type, actor, ts, note, before, after)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            e.id,
            e.entityId,
            e.type,
            JSON.stringify(e.actor),
            e.timestamp,
            e.note,
            e.before === undefined ? null : JSON.stringify(e.before),
            e.after === undefined ? null : JSON.stringify(e.after),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async history(entityId: string) {
    const { rows } = await this.db.query<EventRow>(
      "SELECT * FROM history_events WHERE entity_id = $1 ORDER BY seq",
      [entityId],
    );
    return rows.map((r): HistoryEvent => ({
      id: r.id,
      entityId: r.entity_id,
      type: r.type,
      actor: r.actor,
      timestamp: r.ts.toISOString(),
      note: r.note,
      ...(r.before !== null && { before: r.before }),
      ...(r.after !== null && { after: r.after }),
    }));
  }

  async recallIdempotent(key: string) {
    const { rows } = await this.db.query<{ outcome: unknown }>(
      "SELECT outcome FROM idempotency_keys WHERE key = $1",
      [key],
    );
    return rows[0]?.outcome ?? null;
  }

  async rememberIdempotent(key: string, outcome: unknown) {
    await this.db.query(
      "INSERT INTO idempotency_keys (key, outcome) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING",
      [key, JSON.stringify(outcome)],
    );
  }
}
