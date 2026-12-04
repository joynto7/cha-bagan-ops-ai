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
  /** Execute one planned action; `approve` records the caller's approval of that exact action. */
  executeAction(
    incidentId: string,
    request: {
      readonly planId: string;
      readonly actionId: string;
      readonly idempotencyKey: string;
      readonly approve: boolean;
      readonly note?: string;
    },
    actor: Actor,
  ): Promise<unknown>;
  close(incidentId: string, actor: Actor, note: string): Promise<unknown>;
}
