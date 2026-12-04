/**
 * Pipeline stages 2–4: attribute → (human review) → plan.
 * Processing state (what the pipeline concluded) is kept apart from decision state (what a human
 * decided): a generated attribution is never a confirmed cause until a person confirms or corrects it,
 * and a plan is only built on a confirmed cause.
 */
import {
  attribute,
  planRecovery,
  transition,
  type Actor,
  type Attribution,
  type HistoryEvent,
  type HistoryEventType,
  type IncidentStatus,
  type LogReading,
  type PlatformConfig,
  type Verification,
} from "../core/index.js";
import type { AuditStore } from "../ports/audit-store.js";
import type { Clock } from "../ports/clock.js";
import type { Reasoning } from "../ports/reasoning.js";
import { IncidentNotFoundError, ScenarioNotFoundError } from "./observe.js";
import type {
  AttributionDecision,
  IdGenerator,
  IncidentRecord,
  IncidentRepository,
  ObservationRepository,
  StoredPlan,
} from "./repositories.js";

export interface DecideDeps {
  readonly observations: ObservationRepository;
  readonly incidents: IncidentRepository;
  readonly audit: AuditStore;
  readonly clock: Clock;
  readonly config: () => PlatformConfig;
  readonly ids: IdGenerator;
  readonly reasoning: Reasoning;
}

/** The pipeline acts as the system, never as a human role. */
export const PIPELINE: Actor = { id: "pipeline", role: "system" };

export type Review =
  | { readonly decision: "confirm"; readonly note?: string }
  | { readonly decision: "decline"; readonly reason: string }
  | {
      readonly decision: "correct";
      readonly objectKind: string;
      readonly objectName: string;
      readonly field: string;
      readonly previousValue: string;
      readonly currentValue: string;
      /** Commit SHA or revision id of the change event; must resolve to a stored revision. */
      readonly changeEvent: string;
      readonly ruledOut: readonly string[];
    };

export class AttributionNotConfirmedError extends Error {
  constructor(readonly incidentId: string) {
    super(`incident ${incidentId} has no confirmed attribution; a human must confirm or correct it first`);
    this.name = "AttributionNotConfirmedError";
  }
}

/** A confirm that does not apply: the incident is not waiting at ATTRIBUTED, or a human already decided. */
export class ReviewRefusedError extends Error {
  constructor(
    readonly status: IncidentStatus,
    readonly decidedBy: Actor | null,
  ) {
    super(
      decidedBy
        ? `cannot confirm: the cause was already ${status === "ATTRIBUTED" ? "confirmed" : "decided"} by ${decidedBy.id} (${decidedBy.role}); incident is ${status}`
        : `cannot confirm: incident is ${status}, not ATTRIBUTED`,
    );
    this.name = "ReviewRefusedError";
  }
}

export class RevisionNotFoundError extends Error {
  constructor(readonly reference: string) {
    super(`no stored configuration revision matches "${reference}" for that object and field`);
    this.name = "RevisionNotFoundError";
  }
}

export class DecideIncident {
  constructor(private readonly deps: DecideDeps) {}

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

  private async load(incidentId: string) {
    const incident = await this.deps.incidents.get(incidentId);
    if (!incident) throw new IncidentNotFoundError(incidentId);
    const set = await this.deps.observations.get(incident.scenarioId, incident.reading);
    if (!set) throw new ScenarioNotFoundError(incident.scenarioId);
    return { incident, set };
  }

  /** Reads the proxy logs through the Reasoning port; an unavailable model degrades, never blocks. */
  private async readLogs(set: { logs: Parameters<Reasoning["classifyLogs"]>[0] }): Promise<LogReading> {
    try {
      return await this.deps.reasoning.classifyLogs(set.logs);
    } catch (err) {
      return {
        mode: "unknown",
        citedIds: [],
        rationale: `log reasoning unavailable: ${(err as Error).message}`,
      };
    }
  }

  /** Stage 2: DETECTED → ATTRIBUTING → ATTRIBUTED | NEEDS_REVIEW. */
  async attribute(incidentId: string, actor: Actor = PIPELINE): Promise<IncidentRecord> {
    const { incident, set } = await this.load(incidentId);
    transition(incident.status, "ATTRIBUTING");
    const attribution = attribute(set, incident.assessment, await this.readLogs(set), this.deps.config());
    return this.recordAttribution(incident, attribution, actor, ["ATTRIBUTING"]);
  }

  private async recordAttribution(
    incident: IncidentRecord,
    attribution: Attribution,
    actor: Actor,
    path: readonly IncidentStatus[],
    decision: AttributionDecision | null = null,
  ): Promise<IncidentRecord> {
    const attributed = attribution.outcome === "attributed";
    const status = transition(incident.status, ...path, attributed ? "ATTRIBUTED" : "NEEDS_REVIEW");
    const updated: IncidentRecord = { ...incident, status, attribution, decision, plan: null };
    const after = {
      status,
      outcome: attribution.outcome,
      wording: attribution.wording,
      cause: attribution.cause,
      evidence: attribution.evidence.map((e) => `${e.kind}:${e.id}`),
      ruledOut: attribution.ruledOut.map((r) => r.alternative),
      missingEvidence: attribution.missingEvidence,
    };
    const note =
      attributed && !decision
        ? `${attribution.statement} Awaiting human confirmation.`
        : attribution.statement;
    await this.deps.incidents.save(updated);
    await this.deps.audit.append([
      this.event(incident.id, attributed ? "cause_attributed" : "cause_declined", actor, note, {
        before: { status: incident.status },
        after,
      }),
    ]);
    return updated;
  }

  /** Human review of the attribution: confirm it, decline it, or supply the cause (correct). */
  async review(incidentId: string, actor: Actor, review: Review): Promise<IncidentRecord> {
    const { incident, set } = await this.load(incidentId);
    const at = this.deps.clock.now().toISOString();

    if (review.decision === "confirm") {
      // Only a pipeline attribution waiting at ATTRIBUTED, not yet decided by a human, can be confirmed;
      // a second confirm must not overwrite who confirmed it.
      if (incident.status !== "ATTRIBUTED" || !incident.attribution || incident.decision)
        throw new ReviewRefusedError(incident.status, incident.decision?.actor ?? null);
      const note = review.note ?? `confirmed by ${actor.role}`;
      const decision: AttributionDecision = { decision: "confirmed", actor, at, note };
      const updated = { ...incident, decision };
      await this.deps.incidents.save(updated);
      await this.deps.audit.append([
        this.event(incident.id, "cause_attributed", actor, `${note}: ${incident.attribution.statement}`, {
          before: { decision: null },
          after: { decision: "confirmed" },
        }),
      ]);
      return updated;
    }

    if (review.decision === "decline") {
      const status = transition(incident.status, "NEEDS_REVIEW");
      const decision: AttributionDecision = { decision: "declined", actor, at, note: review.reason };
      const updated = { ...incident, status, decision, plan: null };
      await this.deps.incidents.save(updated);
      await this.deps.audit.append([
        this.event(incident.id, "cause_declined", actor, `declined by ${actor.role}: ${review.reason}`, {
          before: { status: incident.status },
          after: { status },
        }),
      ]);
      return updated;
    }

    // correct: a reviewer supplies the cause; it must name a stored revision (no substituted identifier).
    // §12 order: resolve the identifier first, then check the state precondition.
    const revision = set.revisions.find(
      (r) =>
        (r.commitSha === review.changeEvent || r.id === review.changeEvent) &&
        r.objectKind === review.objectKind &&
        r.objectName === review.objectName &&
        r.field === review.field &&
        // The values must be the ones that revision recorded, or a roll_back could target a value never deployed.
        r.previousValue === review.previousValue &&
        r.currentValue === review.currentValue,
    );
    if (!revision) throw new RevisionNotFoundError(review.changeEvent);
    transition(incident.status, "ATTRIBUTING");
    const base = incident.attribution;
    const attribution: Attribution = {
      outcome: "attributed",
      wording: "caused by",
      failureMode: base?.failureMode ?? "unknown",
      mechanism: base?.mechanism ?? null,
      flags: base?.flags ?? [],
      destinations: base?.destinations ?? [],
      cause: {
        objectKind: review.objectKind,
        objectName: review.objectName,
        field: review.field,
        previousValue: review.previousValue,
        currentValue: review.currentValue,
        change: {
          revisionId: revision.id,
          source: revision.source,
          repository: revision.repository,
          path: revision.path,
          commitSha: revision.commitSha,
          author: revision.author,
          merger: revision.merger,
          committedAt: revision.committedAt,
          mergedAt: revision.mergedAt,
          syncedAt: revision.syncedAt,
          message: revision.message,
          isEmergency: revision.isEmergency,
        },
      },
      related: [],
      distinguishingMetric: base?.distinguishingMetric ?? null,
      leadingIndicator: base?.leadingIndicator ?? null,
      evidence: [
        ...(base?.evidence ?? []).filter((e) => e.kind !== "revision"),
        { kind: "revision", id: revision.id, role: "supporting", summary: "supplied by reviewer" },
      ],
      ruledOut: review.ruledOut.map((alternative) => ({
        alternative,
        reason: `ruled out by ${actor.role}`,
        evidence: [],
      })),
      missingEvidence: [],
      statement: `caused by ${review.objectKind}/${review.objectName} ${review.field} ${review.previousValue} → ${review.currentValue} (${revision.commitSha ?? revision.id}), supplied by ${actor.role}.`,
    };
    const decision: AttributionDecision = { decision: "corrected", actor, at, note: attribution.statement };
    return this.recordAttribution(incident, attribution, actor, ["ATTRIBUTING"], decision);
  }

  /** Stage 4: ATTRIBUTED (confirmed) → PLANNING → AWAITING_APPROVAL | ESCALATED (or PLANNING if auto-eligible). */
  async plan(
    incidentId: string,
    actor: Actor,
    previous: Verification | null = null,
  ): Promise<IncidentRecord> {
    const { incident, set } = await this.load(incidentId);
    transition(incident.status, "PLANNING");
    const confirmed =
      incident.decision?.decision === "confirmed" || incident.decision?.decision === "corrected";
    if (!incident.attribution || !confirmed) throw new AttributionNotConfirmedError(incidentId);

    const config = this.deps.config();
    // The plan is shaped for this incident's autonomy level (an operator's choice, else the default).
    const level = incident.autonomy?.level ?? config.autonomy.defaultLevel;
    const raw = planRecovery(incident.attribution, incident.assessment, set, config, previous, level);
    const plan: StoredPlan = {
      ...raw,
      id: this.deps.ids.next("PLAN"),
      createdAt: this.deps.clock.now().toISOString(),
      actions: raw.actions.map((a) => ({ ...a, id: this.deps.ids.next("ACT") })),
    };
    const recommended = plan.actions.find((a) => a.level === plan.recommended)!;
    const next: IncidentStatus =
      plan.recommended === "escalate"
        ? "ESCALATED"
        : recommended.requiresApproval
          ? "AWAITING_APPROVAL"
          : "PLANNING";
    const status =
      next === "PLANNING"
        ? transition(incident.status, "PLANNING")
        : transition(incident.status, "PLANNING", next);

    const events = [
      this.event(plan.id, "plan_proposed", actor, plan.summary, {
        before: { status: incident.status },
        after: {
          incidentId: incident.id,
          status: "PLANNING",
          recommended: plan.recommended,
          ...(previous && { after_verification: previous.outcome }),
          levels: plan.actions.map((a) => `${a.level}:${a.applicable ? "fits" : "n/a"}`),
        },
      }),
    ];
    if (next === "AWAITING_APPROVAL")
      events.push(
        this.event(
          recommended.id,
          "approval_requested",
          actor,
          recommended.holds.map((h) => h.detail).join("; "),
          {
            after: {
              incidentId: incident.id,
              planId: plan.id,
              level: recommended.level,
              approverRole: recommended.approverRole,
              holds: recommended.holds,
            },
          },
        ),
      );
    if (next === "ESCALATED")
      events.push(
        this.event(incident.id, "incident_escalated", actor, plan.summary, {
          before: { status: "PLANNING" },
          after: { status },
        }),
      );

    const updated: IncidentRecord = { ...incident, status, plan };
    await this.deps.incidents.save(updated);
    // Plan and action events are mirrored on the incident so its history is complete on its own.
    await this.deps.audit.append(
      events.flatMap((e) =>
        e.entityId === incident.id
          ? [e]
          : [e, { ...e, id: this.deps.ids.next("EVT"), entityId: incident.id }],
      ),
    );
    return updated;
  }
}
