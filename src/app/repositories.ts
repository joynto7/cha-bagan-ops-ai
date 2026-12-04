/**
 * Application-owned persistence ports. Observations are ingested once and every recompute reads
 * them back from here (no re-ingest after a config change).
 */
import type { Assessment, IncidentStatus, ObservationSet, Severity } from "../core/index.js";
export type Reading = "part1" | "corrected";

export interface ObservationRepository {
  save(reading: Reading, set: ObservationSet): Promise<void>;
  get(scenarioId: string, reading: Reading): Promise<ObservationSet | null>;
}

export interface IncidentRecord {
  readonly id: string;
  readonly scenarioId: string;
  readonly reading: Reading;
  readonly summary: string;
  readonly status: IncidentStatus;
  readonly severity: Severity;
  readonly detectedAt: string;
  readonly assessment: Assessment;
}

export interface IncidentRepository {
  save(incident: IncidentRecord): Promise<void>;
  get(id: string): Promise<IncidentRecord | null>;
  list(): Promise<readonly IncidentRecord[]>;
  findOpen(scenarioId: string, reading: Reading): Promise<IncidentRecord | null>;
}

export interface IdGenerator {
  next(prefix: string): string;
}
