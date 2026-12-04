/**
 * IncidentCommand (driving port) implemented over the use cases. Execution, verification and
 * closure arrive in CP3; until then those commands refuse with a clear NotImplemented error.
 */
import type { Actor, HistoryEvent } from "../core/index.js";
import type { AuditStore } from "../ports/audit-store.js";
import type { IncidentCommand, IncidentSummary } from "../ports/incident-command.js";
import { PIPELINE, type DecideIncident, type Review } from "./decide.js";
import type { ObserveResult, ObserveScenario } from "./observe.js";
import type { IncidentRecord, IncidentRepository, Reading } from "./repositories.js";

export class NotImplementedError extends Error {
  constructor(command: string, checkpoint: string) {
    super(`${command} is delivered in ${checkpoint}`);
    this.name = "NotImplementedError";
  }
}

const toSummary = (i: IncidentRecord): IncidentSummary => ({
  id: i.id,
  summary: i.summary,
  status: i.status,
  severity: i.severity,
});

export class IncidentService implements IncidentCommand {
  constructor(
    private readonly observe: ObserveScenario,
    private readonly incidents: IncidentRepository,
    private readonly audit: AuditStore,
    private readonly decide: DecideIncident,
    private readonly reading: Reading = "corrected",
  ) {}

  /** Pipes & Filters: observe, then attribute a newly detected incident (stops at human review). */
  async replay(scenarioId: string, reading: Reading, actor: Actor): Promise<ObserveResult> {
    const result = await this.observe.replay(scenarioId, reading, actor);
    if (result.incident?.status !== "DETECTED") return result;
    const incident = await this.decide.attribute(result.incident.id, PIPELINE);
    return { ...result, incident };
  }

  async replayScenario(scenarioId: string, actor: Actor): Promise<IncidentSummary | null> {
    const { incident } = await this.replay(scenarioId, this.reading, actor);
    return incident ? toSummary(incident) : null;
  }

  reviewAttribution(incidentId: string, actor: Actor, review: Review): Promise<IncidentRecord> {
    return this.decide.review(incidentId, actor, review);
  }

  proposePlan(incidentId: string, actor: Actor): Promise<IncidentRecord> {
    return this.decide.plan(incidentId, actor);
  }

  async listIncidents(): Promise<readonly IncidentSummary[]> {
    return (await this.incidents.list()).map(toSummary);
  }

  async getHistory(incidentId: string): Promise<readonly HistoryEvent[]> {
    return this.audit.history(incidentId);
  }

  async confirmAttribution(
    incidentId: string,
    actor: Actor,
    correction?: Readonly<Record<string, string>>,
  ): Promise<void> {
    if (!correction) {
      await this.decide.review(incidentId, actor, { decision: "confirm" });
      return;
    }
    const need = (k: string) => correction[k] ?? "";
    await this.decide.review(incidentId, actor, {
      decision: "correct",
      objectKind: need("object_kind"),
      objectName: need("object_name"),
      field: need("field"),
      previousValue: need("previous_value"),
      currentValue: need("current_value"),
      changeEvent: need("change_event"),
      ruledOut: need("ruled_out").split(";").filter(Boolean),
    });
  }
  async approve(): Promise<void> {
    throw new NotImplementedError("approve", "CP3");
  }
  async executeAction(): Promise<unknown> {
    throw new NotImplementedError("executeAction", "CP3");
  }
  async recordVerification(): Promise<void> {
    throw new NotImplementedError("recordVerification", "CP3");
  }
  async close(): Promise<void> {
    throw new NotImplementedError("close", "CP3");
  }
}
