/** In-memory stores for unit tests and for running without Postgres. Same contracts as Postgres. */
import type { Feedback, HistoryEvent, ObservationSet } from "../../core/index.js";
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

export class InMemoryObservations implements ObservationRepository {
  private readonly sets = new Map<string, ObservationSet>();
  async save(reading: Reading, set: ObservationSet) {
    this.sets.set(`${reading}/${set.scenarioId}`, set);
  }
  async get(scenarioId: string, reading: Reading) {
    return this.sets.get(`${reading}/${scenarioId}`) ?? null;
  }
}

export class InMemoryIncidents implements IncidentRepository, Outbox {
  private readonly rows = new Map<string, IncidentRecord>();
  private readonly jobs: OutboxJob[] = [];
  async saveWithJobs(incident: IncidentRecord, jobs: readonly OutboxJob[], expectedStatus?: IncidentStatus) {
    const current = this.rows.get(incident.id)?.status ?? null;
    if (expectedStatus && current !== expectedStatus)
      throw new ConcurrentChangeError(incident.id, expectedStatus, current);
    this.rows.set(incident.id, incident);
    for (const j of jobs) if (!this.jobs.some((q) => q.kind === j.kind && q.key === j.key)) this.jobs.push(j);
  }
  async updateAssessment(id: string, assessment: Assessment, severity: Severity, summary: string) {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, assessment, severity, summary });
  }
  async processNext(handler: (job: OutboxJob) => Promise<void>) {
    const job = this.jobs.shift();
    if (!job) return false;
    await handler(job);
    return true;
  }
  async save(incident: IncidentRecord) {
    this.rows.set(incident.id, incident);
  }
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
  async list() {
    return [...this.rows.values()].sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  }
  async openIfNone(incident: IncidentRecord) {
    // No await between the check and the insert, so it is atomic on the event loop.
    const open = [...this.rows.values()].find(
      (i) =>
        i.scenarioId === incident.scenarioId && i.reading === incident.reading && i.status !== "RESOLVED",
    );
    if (open) return { incident: open, opened: false };
    this.rows.set(incident.id, incident);
    return { incident, opened: true };
  }
  async findOpen(scenarioId: string, reading: Reading) {
    return (
      [...this.rows.values()].find(
        (i) => i.scenarioId === scenarioId && i.reading === reading && i.status !== "RESOLVED",
      ) ?? null
    );
  }
}

export class InMemoryAuditStore implements AuditStore {
  private readonly events: HistoryEvent[] = [];
  private readonly keys = new Map<string, unknown>();
  async append(events: readonly HistoryEvent[]) {
    this.events.push(...events);
  }
  async history(entityId: string) {
    return this.events.filter((e) => e.entityId === entityId);
  }
  async recallIdempotent(key: string) {
    return this.keys.has(key) ? this.keys.get(key) : null;
  }
  async rememberIdempotent(key: string, outcome: unknown) {
    if (!this.keys.has(key)) this.keys.set(key, outcome);
  }
}

export class InMemoryControls implements ControlStore {
  private value: AgentControls = { killSwitch: false, changedBy: null, changedAt: null, rationale: null };
  async get() {
    return this.value;
  }
  async set(c: AgentControls) {
    this.value = c;
  }
}

export class InMemoryFeedback implements FeedbackStore {
  private readonly rows: Feedback[] = [];
  async add(f: Feedback) {
    this.rows.push(f);
  }
  async list() {
    return [...this.rows];
  }
}
