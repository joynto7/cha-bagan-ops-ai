/**
 * IncidentCommand (driving port) implemented over the use cases. Stages after Observe arrive in
 * CP2/CP3; until then their commands refuse with a clear NotImplemented error.
 */
import type { Actor, HistoryEvent } from "../core/index.js";
import type { AuditStore } from "../ports/audit-store.js";
import type { IncidentCommand, IncidentSummary } from "../ports/incident-command.js";
import type { ObserveScenario } from "./observe.js";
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
    private readonly reading: Reading = "corrected",
  ) {}

  async replayScenario(scenarioId: string, actor: Actor): Promise<IncidentSummary | null> {
    const { incident } = await this.observe.replay(scenarioId, this.reading, actor);
    return incident ? toSummary(incident) : null;
  }

  async listIncidents(): Promise<readonly IncidentSummary[]> {
    return (await this.incidents.list()).map(toSummary);
  }

  async getHistory(incidentId: string): Promise<readonly HistoryEvent[]> {
    return this.audit.history(incidentId);
  }

  async confirmAttribution(): Promise<void> {
    throw new NotImplementedError("confirmAttribution", "CP2");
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
