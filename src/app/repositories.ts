/**
 * Application-owned persistence ports. Observations are ingested once and every recompute reads
 * them back from here (no re-ingest after a config change).
 */
import type {
  Actor,
  Assessment,
  Attribution,
  IncidentStatus,
  ObservationSet,
  PlannedAction,
  RecoveryPlan,
  Severity,
} from "../core/index.js";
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
  /** What the pipeline concluded (processing state). */
  readonly attribution: Attribution | null;
  /** What a human decided about it (decision state), kept apart from processing (§9). */
  readonly decision: AttributionDecision | null;
  readonly plan: StoredPlan | null;
}

export interface AttributionDecision {
  readonly decision: "confirmed" | "declined" | "corrected";
  readonly actor: Actor;
  readonly at: string;
  readonly note: string;
}

export interface StoredPlan extends Omit<RecoveryPlan, "actions"> {
  readonly id: string;
  readonly createdAt: string;
  readonly actions: readonly (PlannedAction & { readonly id: string })[];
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
