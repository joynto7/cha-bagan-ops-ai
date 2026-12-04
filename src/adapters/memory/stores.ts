/** In-memory stores for unit tests and for running without Postgres. Same contracts as Postgres. */
import type { HistoryEvent, ObservationSet } from "../../core/index.js";
import type {
  IncidentRecord,
  IncidentRepository,
  ObservationRepository,
  Reading,
} from "../../app/repositories.js";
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

export class InMemoryIncidents implements IncidentRepository {
  private readonly rows = new Map<string, IncidentRecord>();
  async save(incident: IncidentRecord) {
    this.rows.set(incident.id, incident);
  }
  async get(id: string) {
    return this.rows.get(id) ?? null;
  }
  async list() {
    return [...this.rows.values()].sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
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
