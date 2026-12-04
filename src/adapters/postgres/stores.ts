/** Postgres implementations of the observation, incident and audit stores. */
import type { Actor, Feedback, HistoryEvent, HistoryEventType, ObservationSet } from "../../core/index.js";
import type {
  AgentControls,
  ControlStore,
  FeedbackStore,
  IncidentRecord,
  IncidentRepository,
  ObservationRepository,
  Outbox,
  OutboxJob,
  Reading,
} from "../../app/repositories.js";
import type { Assessment, IncidentStatus, Severity } from "../../core/index.js";
import { ConcurrentChangeError } from "../../app/repositories.js";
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
  execution: IncidentRecord["execution"];
  autonomy: IncidentRecord["autonomy"];
  agent: IncidentRecord["agent"];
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
  execution: r.execution ?? null,
  autonomy: r.autonomy ?? null,
  agent: r.agent ?? null,
});

const UPSERT = `INSERT INTO incidents (id, scenario_id, reading, summary, status, severity, detected_at, assessment,
    attribution, decision, plan, execution, autonomy, agent)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
  ON CONFLICT (id) DO UPDATE SET summary = EXCLUDED.summary, status = EXCLUDED.status,
    severity = EXCLUDED.severity, assessment = EXCLUDED.assessment, attribution = EXCLUDED.attribution,
    decision = EXCLUDED.decision, plan = EXCLUDED.plan, execution = EXCLUDED.execution,
    autonomy = EXCLUDED.autonomy, agent = EXCLUDED.agent, updated_at = now()`;
const params = (i: IncidentRecord) => [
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
  JSON.stringify(i.execution),
  JSON.stringify(i.autonomy ?? null),
  JSON.stringify(i.agent ?? null),
];

export class PgIncidents implements IncidentRepository {
  constructor(private readonly db: Db) {}

  async save(i: IncidentRecord) {
    await this.db.query(UPSERT, params(i));
  }

  async saveWithJobs(i: IncidentRecord, jobs: readonly OutboxJob[], expectedStatus?: IncidentStatus) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      if (expectedStatus) {
        const { rows } = await client.query<{ status: IncidentStatus }>(
          "SELECT status FROM incidents WHERE id = $1 FOR UPDATE",
          [i.id],
        );
        const current = rows[0]?.status ?? null;
        if (current !== expectedStatus) throw new ConcurrentChangeError(i.id, expectedStatus, current);
      }
      await client.query(UPSERT, params(i));
      for (const j of jobs)
        await client.query(
          `INSERT INTO outbox (kind, incident_id, job_key) VALUES ($1, $2, $3) ON CONFLICT (kind, job_key) DO NOTHING`,
          [j.kind, j.incidentId, j.key],
        );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async openIfNone(i: IncidentRecord) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      // Serialises openers of the same scenario/reading without a schema change (old duplicates stay readable).
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `incident:${i.scenarioId}:${i.reading}`,
      ]);
      const { rows } = await client.query<IncidentRow>(
        `SELECT * FROM incidents WHERE scenario_id = $1 AND reading = $2 AND status <> 'RESOLVED'
         ORDER BY detected_at DESC LIMIT 1`,
        [i.scenarioId, i.reading],
      );
      if (!rows[0]) await client.query(UPSERT, params(i));
      await client.query("COMMIT");
      return rows[0] ? { incident: toIncident(rows[0]), opened: false } : { incident: i, opened: true };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async updateAssessment(id: string, assessment: Assessment, severity: Severity, summary: string) {
    await this.db.query(
      "UPDATE incidents SET assessment = $2, severity = $3, summary = $4, updated_at = now() WHERE id = $1",
      [id, JSON.stringify(assessment), severity, summary],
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
  has_before: boolean;
  has_after: boolean;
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
      // IS NOT NULL tells a stored JSON null (an explicit "before: nothing") from an absent column.
      `SELECT *, before IS NOT NULL AS has_before, after IS NOT NULL AS has_after
       FROM history_events WHERE entity_id = $1 ORDER BY seq`,
      [entityId],
    );
    return rows.map((r): HistoryEvent => ({
      id: r.id,
      entityId: r.entity_id,
      type: r.type,
      actor: r.actor,
      timestamp: r.ts.toISOString(),
      note: r.note,
      ...(r.has_before && { before: r.before }),
      ...(r.has_after && { after: r.after }),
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

/** Transactional outbox consumer: one job per call, claimed with FOR UPDATE SKIP LOCKED. */
export class PgOutbox implements Outbox {
  constructor(
    private readonly db: Db,
    private readonly maxAttempts = 3,
  ) {}

  async processNext(handler: (job: OutboxJob) => Promise<void>) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{
        id: string;
        kind: OutboxJob["kind"];
        incident_id: string;
        job_key: string;
        attempts: number;
      }>(
        `SELECT id, kind, incident_id, job_key, attempts FROM outbox WHERE processed_at IS NULL
         ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      const row = rows[0];
      if (!row) {
        await client.query("COMMIT");
        return false;
      }
      try {
        await handler({ kind: row.kind, incidentId: row.incident_id, key: row.job_key });
        await client.query("UPDATE outbox SET processed_at = now(), attempts = attempts + 1 WHERE id = $1", [
          row.id,
        ]);
      } catch (err) {
        const give = row.attempts + 1 >= this.maxAttempts;
        await client.query(
          `UPDATE outbox SET attempts = attempts + 1, last_error = $2${give ? ", processed_at = now()" : ""} WHERE id = $1`,
          [row.id, (err as Error).message],
        );
      }
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

/** The kill switch and its audit fields, one row (R15). */
export class PgControls implements ControlStore {
  constructor(private readonly db: Db) {}
  async get(): Promise<AgentControls> {
    const { rows } = await this.db.query<{ value: AgentControls }>(
      "SELECT value FROM agent_controls WHERE key = 'agent'",
    );
    return rows[0]?.value ?? { killSwitch: false, changedBy: null, changedAt: null, rationale: null };
  }
  async set(c: AgentControls) {
    await this.db.query(
      `INSERT INTO agent_controls (key, value) VALUES ('agent', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(c)],
    );
  }
}

export class PgFeedback implements FeedbackStore {
  constructor(private readonly db: Db) {}
  async add(f: Feedback) {
    await this.db.query("INSERT INTO analysis_feedback (id, case_id, body) VALUES ($1, $2, $3)", [
      f.id,
      f.caseId,
      JSON.stringify(f),
    ]);
  }
  async list(): Promise<Feedback[]> {
    const { rows } = await this.db.query<{ body: Feedback }>(
      "SELECT body FROM analysis_feedback ORDER BY created_at, id",
    );
    return rows.map((r) => r.body);
  }
}
