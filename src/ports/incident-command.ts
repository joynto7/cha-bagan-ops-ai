/** Driving port used by the REST API and the UI. Implemented by application use cases (src/app). */
import type { Actor, HistoryEvent, IncidentStatus, Severity } from "../core/index.js";

export interface IncidentSummary {
  readonly id: string;
  readonly summary: string;
  readonly status: IncidentStatus;
  readonly severity: Severity;
}

export interface IncidentCommand {
  replayScenario(scenarioId: string, actor: Actor): Promise<IncidentSummary | null>;
  listIncidents(): Promise<readonly IncidentSummary[]>;
  getHistory(incidentId: string): Promise<readonly HistoryEvent[]>;
  confirmAttribution(
    incidentId: string,
    actor: Actor,
    correction?: Readonly<Record<string, string>>,
  ): Promise<void>;
  approve(incidentId: string, planId: string, actor: Actor, rationale: string): Promise<void>;
  executeAction(incidentId: string, actionId: string, idempotencyKey: string, actor: Actor): Promise<unknown>;
  recordVerification(incidentId: string, actor: Actor): Promise<void>;
  close(incidentId: string, actor: Actor, note: string): Promise<void>;
}
