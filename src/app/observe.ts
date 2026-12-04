/**
 * Observe use case (pipeline stage 1). Replays a scenario: ingest once, assess, open an incident when
 * there is measurable impact, and record incident_detected → indicator_computed → severity_changed.
 * `recompute` re-assesses an incident from STORED observations after a config change (no re-ingest).
 */
import {
  assess,
  formatCount,
  type Actor,
  type Assessment,
  type HistoryEvent,
  type HistoryEventType,
  type ObservationSet,
  type PlatformConfig,
} from "../core/index.js";
import type { AuditStore } from "../ports/audit-store.js";
import type { Clock } from "../ports/clock.js";
import type {
  IdGenerator,
  IncidentRecord,
  IncidentRepository,
  ObservationRepository,
  Reading,
} from "./repositories.js";

export interface ScenarioSource {
  load(scenarioId: string, reading: Reading): Promise<ObservationSet | null>;
}

export interface ObserveDeps {
  readonly source: ScenarioSource;
  readonly observations: ObservationRepository;
  readonly incidents: IncidentRepository;
  readonly audit: AuditStore;
  readonly clock: Clock;
  readonly config: () => PlatformConfig;
  readonly ids: IdGenerator;
}

export interface ObserveResult {
  readonly incident: IncidentRecord | null;
  readonly assessment: Assessment;
  /** False when the observations were already stored and read back. */
  readonly ingested: boolean;
  /** True only for the replay that opened the incident; others reassess the open one. */
  readonly opened: boolean;
}

export class ScenarioNotFoundError extends Error {
  constructor(readonly scenarioId: string) {
    super(`unknown scenario "${scenarioId}"`);
    this.name = "ScenarioNotFoundError";
  }
}

export class IncidentNotFoundError extends Error {
  constructor(readonly incidentId: string) {
    super(`unknown incident "${incidentId}"`);
    this.name = "IncidentNotFoundError";
  }
}

const pct = (rate: number | null) => (rate === null ? "n/a" : `${(rate * 100).toFixed(2)}%`);

export function summarise(a: Assessment): string {
  const v = a.sli.requests.value;
  return `${a.severity.level ?? "no impact"} at ${a.sli.measuredAt}: ${pct(v.errorRate)} user-visible errors (${formatCount(v.errors)}/${formatCount(v.total)}), burn ${a.ladder.singleWindow.burnRate}x`;
}

/** The numbers an operator needs from one assessment, small enough to keep in every history event. */
export function indicatorSnapshot(a: Assessment) {
  return {
    objective: a.objective,
    sli: a.sli.requests.value.sli,
    errors: a.sli.requests.value.errors,
    total: a.sli.requests.value.total,
    metricPathAgrees: a.sli.pathsAgree,
    singleWindowBurn: a.ladder.singleWindow.burnRate,
    assumption: a.ladder.assumption,
    firingTier: a.ladder.firing?.tier ?? null,
    tiers: a.ladder.tiers.map((t) => t.decision),
    excluded: a.sli.requests.rules.map((r) => r.explanation),
  };
}

export class ObserveScenario {
  constructor(private readonly deps: ObserveDeps) {}

  private event(
    entityId: string,
    type: HistoryEventType,
    actor: Actor,
    note: string,
    change: { before?: unknown; after?: unknown } = {},
  ): HistoryEvent {
    return {
      id: this.deps.ids.next("EVT"),
      entityId,
      type,
      actor,
      timestamp: this.deps.clock.now().toISOString(),
      note,
      ...change,
    };
  }

  async replay(scenarioId: string, reading: Reading, actor: Actor): Promise<ObserveResult> {
    let set = await this.deps.observations.get(scenarioId, reading);
    const ingested = set === null;
    if (!set) {
      set = await this.deps.source.load(scenarioId, reading);
      if (!set) throw new ScenarioNotFoundError(scenarioId);
      await this.deps.observations.save(reading, set);
    }

    const open = await this.deps.incidents.findOpen(scenarioId, reading);
    if (open) {
      const updated = await this.reassess(open, set, actor);
      return { incident: updated, assessment: updated.assessment, ingested, opened: false };
    }

    const assessment = assess(set, this.deps.config());
    const level = assessment.severity.level;
    if (!level) return { incident: null, assessment, ingested, opened: false };

    const incident: IncidentRecord = {
      id: this.deps.ids.next("INC"),
      scenarioId,
      reading,
      summary: summarise(assessment),
      status: "DETECTED",
      severity: level,
      detectedAt: this.deps.clock.now().toISOString(),
      assessment,
      attribution: null,
      decision: null,
      plan: null,
      execution: null,
    };
    const claim = await this.deps.incidents.openIfNone(incident);
    if (!claim.opened) {
      // Another replay opened it between our check and now: reassess that one instead.
      const updated = await this.reassess(claim.incident, set, actor);
      return { incident: updated, assessment: updated.assessment, ingested, opened: false };
    }
    await this.deps.audit.append([
      this.event(incident.id, "incident_detected", actor, incident.summary, {
        after: { status: "DETECTED" },
      }),
      this.event(incident.id, "indicator_computed", actor, "SLI, burn ladder and blast radius computed", {
        after: indicatorSnapshot(assessment),
      }),
      this.event(incident.id, "severity_changed", actor, assessment.severity.reasons.join("; "), {
        before: null,
        after: level,
      }),
    ]);
    return { incident, assessment, ingested, opened: true };
  }

  /** Re-assess an incident from stored observations with the current config. */
  async recompute(incidentId: string, actor: Actor): Promise<IncidentRecord> {
    const incident = await this.deps.incidents.get(incidentId);
    if (!incident) throw new IncidentNotFoundError(incidentId);
    const set = await this.deps.observations.get(incident.scenarioId, incident.reading);
    if (!set) throw new ScenarioNotFoundError(incident.scenarioId);
    return this.reassess(incident, set, actor);
  }

  private async reassess(
    incident: IncidentRecord,
    set: ObservationSet,
    actor: Actor,
  ): Promise<IncidentRecord> {
    const assessment = assess(set, this.deps.config());
    // An open incident keeps a severity even if impact drops below SEV-3; resolution is a later stage.
    const level = assessment.severity.level ?? incident.severity;
    const updated: IncidentRecord = {
      ...incident,
      assessment,
      severity: level,
      summary: summarise(assessment),
    };
    const events = [
      this.event(incident.id, "indicator_computed", actor, "recomputed from stored observations", {
        before: indicatorSnapshot(incident.assessment),
        after: indicatorSnapshot(assessment),
      }),
    ];
    if (level !== incident.severity) {
      events.push(
        this.event(incident.id, "severity_changed", actor, assessment.severity.reasons.join("; "), {
          before: incident.severity,
          after: level,
        }),
      );
    }
    await this.deps.incidents.updateAssessment(updated.id, assessment, level, updated.summary);
    await this.deps.audit.append(events);
    return updated;
  }
}
