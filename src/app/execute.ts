/**
 * Remediate and verify (R5, R6, R11, R12).
 *
 * API side — `requestAction` follows the §12 order: identifiers → idempotency → authorisation →
 * safety gate / approval → state. An accepted action moves the incident to EXECUTING and writes an
 * outbox job in the same transaction; nothing is applied in the request.
 * Worker side — `runJob` applies the action through the Remediation port (GitOps saga), then verifies:
 * cause removed and symptom resolved are recorded separately; a failed verification re-plans without
 * repeating the action, and after `verification.max_attempts` failures the incident escalates.
 * Closure is a human act and needs a recorded recovery; it records the error budget consumed.
 */
import {
  budgetConsumed,
  checkSafety,
  sloFor,
  transition,
  verifyRecovery,
  type Actor,
  type Approval,
  type Channel,
  type GateDecision,
  type HistoryEvent,
  type HistoryEventType,
  type PlatformConfig,
  InvalidTransitionError,
} from "../core/index.js";
import type { AuditStore } from "../ports/audit-store.js";
import type { Clock } from "../ports/clock.js";
import type { Remediation, RemediationOutcome } from "../ports/remediation.js";
import { PIPELINE, type DecideIncident } from "./decide.js";
import { IncidentNotFoundError } from "./observe.js";
import {
  ConcurrentChangeError,
  type ActionRecord,
  type ClosureRecord,
  type ExecutionState,
  type IdGenerator,
  type IncidentRecord,
  type IncidentRepository,
  type OutboxJob,
  type VerificationRecord,
} from "./repositories.js";

export interface ExecuteDeps {
  readonly incidents: IncidentRepository;
  readonly audit: AuditStore;
  readonly clock: Clock;
  readonly config: () => PlatformConfig;
  readonly ids: IdGenerator;
  readonly decide: DecideIncident;
  /** Only the worker applies actions; the API process may leave this out. */
  readonly remediation?: Remediation;
}

export interface ActionRequest {
  readonly planId: string;
  readonly actionId: string;
  readonly idempotencyKey: string;
  /** The caller approves this exact action and its arguments (L2). */
  readonly approve: boolean;
  readonly note?: string;
  readonly channel?: Channel;
  /** The approver's edit of the action's value; stored on the action as a correction. */
  readonly edit?: { readonly desiredValue: string; readonly reason: string };
}

export class EditRequiresApprovalError extends Error {
  constructor() {
    super("an edited action must be approved by the person who edits it (approve: true)");
    this.name = "EditRequiresApprovalError";
  }
}

export class PlanActionNotFoundError extends Error {
  constructor(
    readonly planId: string,
    readonly actionId: string,
  ) {
    super(`plan ${planId} has no action ${actionId}`);
    this.name = "PlanActionNotFoundError";
  }
}

export class ForbiddenError extends Error {
  constructor(
    message: string,
    readonly required: readonly string[],
  ) {
    super(message);
    this.name = "ForbiddenError";
  }
}

/** One of the gate's refusals; the code says which remedy applies (§12: never one opaque conflict). */
export class SafetyRefusalError extends Error {
  constructor(
    readonly decision: GateDecision,
    readonly status: string,
  ) {
    super(decision.detail);
    this.name = "SafetyRefusalError";
  }
}

export class VerificationRequiredError extends Error {
  constructor(readonly status: string) {
    super("closure needs a recorded verification that the indicator recovered");
    this.name = "VerificationRequiredError";
  }
}

export class IdempotencyKeyReusedError extends Error {
  constructor(
    readonly key: string,
    readonly incidentId: string,
  ) {
    super(`idempotency key ${key} already belongs to incident ${incidentId}`);
    this.name = "IdempotencyKeyReusedError";
  }
}

export interface ActionResult {
  readonly replayed: boolean;
  readonly action: ActionRecord;
  readonly incident: IncidentRecord;
}

const EMPTY: ExecutionState = { actions: [], verifications: [], closure: null };
const human = (a: Actor) => a.role !== "agent" && a.role !== "system";

export class ExecuteIncident {
  constructor(private readonly deps: ExecuteDeps) {}

  private event(
    entityId: string,
    type: HistoryEventType,
    actor: Actor,
    note: string,
    extra: { before?: unknown; after?: unknown } = {},
  ): HistoryEvent {
    return {
      id: this.deps.ids.next("EVT"),
      entityId,
      type,
      actor,
      timestamp: this.deps.clock.now().toISOString(),
      note,
      ...extra,
    };
  }

  private async load(id: string) {
    const incident = await this.deps.incidents.get(id);
    if (!incident) throw new IncidentNotFoundError(id);
    return incident;
  }

  async requestAction(incidentId: string, req: ActionRequest, actor: Actor): Promise<ActionResult> {
    // 1. identifiers (the incident; the plan action is resolved after a replay check, because a
    //    replayed key must still answer after a re-plan replaced the plan it was issued against)
    const incident = await this.load(incidentId);
    const exec = incident.execution ?? EMPTY;

    // 2. idempotency: a replay returns the original outcome even if the incident has moved on.
    const original = exec.actions.find((a) => a.idempotencyKey === req.idempotencyKey);
    if (original) {
      await this.deps.audit.append([
        this.event(
          incident.id,
          "action_replayed",
          actor,
          `duplicate submission of ${req.idempotencyKey} suppressed`,
          {
            after: { action: original.id, status: original.status },
          },
        ),
      ]);
      return { replayed: true, action: original, incident };
    }
    const owner = (await this.deps.audit.recallIdempotent(`action:${req.idempotencyKey}`)) as {
      incidentId: string;
    } | null;
    if (owner && owner.incidentId !== incident.id)
      throw new IdempotencyKeyReusedError(req.idempotencyKey, owner.incidentId);
    const original_ =
      incident.plan?.id === req.planId ? incident.plan.actions.find((a) => a.id === req.actionId) : undefined;
    if (!original_) throw new PlanActionNotFoundError(req.planId, req.actionId);
    if (req.edit && !req.approve) throw new EditRequiresApprovalError();
    // An edit changes only the value the action sets; the gate then judges the edited action.
    const planned = req.edit ? { ...original_, desiredValue: req.edit.desiredValue } : original_;

    // 3. authorisation: only a named human holding the approver role approves.
    //    (an action that cannot run at all is answered by the gate with not_applicable instead)
    const executable = planned.applicable && planned.level !== "escalate";
    const allowed = [planned.approverRole ?? "on-call-sre", "engineering-manager"];
    if (executable && req.approve && (!human(actor) || !allowed.includes(actor.role)))
      throw new ForbiddenError(
        `${actor.role} cannot approve ${planned.level}; it needs ${allowed.join(" or ")}`,
        allowed,
      );

    // 4. safety gate and approval
    const config = this.deps.config();
    const channel: Channel = req.channel ?? (planned.level === "roll_back" ? "git" : "direct");
    const at = this.deps.clock.now().toISOString();
    const approval: Approval | null = req.approve ? { actor, at, note: req.note ?? "approved" } : null;
    const gate =
      planned.level === "escalate"
        ? ({
            allowed: false,
            code: "not_applicable",
            detail: "escalate is not an executable action; the plan hands the incident to a human",
            approverRole: null,
            trail: [],
          } satisfies GateDecision)
        : checkSafety({
            action: planned,
            channel,
            approval,
            autonomy: incident.autonomy?.level ?? config.autonomy.defaultLevel,
            l3Allowlist: config.autonomy.l3Allowlist,
          });
    if (!gate.allowed) {
      await this.deps.audit.append([
        this.event(incident.id, "action_refused", actor, `${gate.code}: ${gate.detail}`, {
          after: { level: planned.level, code: gate.code, status: incident.status, trail: gate.trail },
        }),
      ]);
      throw new SafetyRefusalError(gate, incident.status);
    }

    // 5. state
    const status = transition(incident.status, "EXECUTING");
    const action: ActionRecord = {
      id: this.deps.ids.next("EXE"),
      planId: req.planId,
      actionId: req.actionId,
      level: planned.level,
      target: planned.target,
      field: planned.field,
      desiredValue: planned.desiredValue,
      idempotencyKey: req.idempotencyKey,
      channel,
      idempotencyClass: planned.idempotencyClass,
      requestedBy: actor,
      requestedAt: at,
      approval,
      gate,
      status: "queued",
      outcome: null,
      ...(req.edit && {
        edit: {
          field: planned.field,
          from: original_.desiredValue,
          to: req.edit.desiredValue,
          reason: req.edit.reason,
          by: actor,
          at,
        },
      }),
    };
    const updated: IncidentRecord = {
      ...incident,
      status,
      execution: { ...exec, actions: [...exec.actions, action] },
    };
    try {
      // Locked against the status we read: of concurrent requests only the first one moves the incident.
      await this.deps.incidents.saveWithJobs(
        updated,
        [{ kind: "execute", incidentId: incident.id, key: req.idempotencyKey }],
        incident.status,
      );
    } catch (err) {
      if (!(err instanceof ConcurrentChangeError)) throw err;
      const now = await this.load(incident.id);
      if (now.execution?.actions.some((a) => a.idempotencyKey === req.idempotencyKey))
        return this.requestAction(incidentId, req, actor); // same key won the race: answer as a replay
      await this.deps.audit.append([
        this.event(incident.id, "action_refused", actor, `concurrent change: ${err.message}`, {
          after: { level: planned.level, status: now.status },
        }),
      ]);
      throw new InvalidTransitionError(now.status, "EXECUTING");
    }
    if (action.edit)
      await this.deps.audit.append([
        this.event(
          incident.id,
          "plan_proposed",
          actor,
          `plan edited by ${actor.id} (${actor.role}) before approval: ${action.level} ${action.field ?? ""} ${action.edit.from ?? "-"} → ${action.edit.to}; ${action.edit.reason}`,
          {
            before: { desiredValue: action.edit.from },
            after: { desiredValue: action.edit.to, action: action.id, correction: true },
          },
        ),
      ]);
    await this.deps.audit.rememberIdempotent(`action:${req.idempotencyKey}`, { incidentId: incident.id });
    return { replayed: false, action, incident: updated };
  }

  /** Worker: one outbox job. Safe to run twice — a processed action or verification is skipped. */
  async runJob(job: OutboxJob): Promise<void> {
    if (job.kind === "execute") await this.apply(job);
    else if (job.kind === "verify") await this.verify(job);
  }

  private remediation() {
    if (!this.deps.remediation) throw new Error("no Remediation adapter: run actions in the worker");
    return this.deps.remediation;
  }

  private async apply(job: OutboxJob) {
    const incident = await this.load(job.incidentId);
    const exec = incident.execution ?? EMPTY;
    const action = exec.actions.find((a) => a.idempotencyKey === job.key);
    if (!action || action.status !== "queued") return;
    let outcome: RemediationOutcome;
    try {
      outcome = await this.remediation().execute({
        idempotencyKey: action.idempotencyKey,
        incidentId: incident.id,
        environment: `${incident.reading}/${incident.scenarioId}`,
        action: action.level,
        target: action.target ?? incident.assessment.scenarioId,
        ...(action.field !== null && { field: action.field }),
        ...(action.desiredValue !== null && { desiredValue: action.desiredValue }),
        idempotencyClass: action.idempotencyClass,
        channel: action.channel,
        approval: action.approval,
        dryRun: false,
      });
    } catch (err) {
      // A remediation that throws (unknown environment, adapter down) must not strand the incident.
      outcome = {
        idempotencyKey: action.idempotencyKey,
        applied: false,
        replayed: false,
        detail: `remediation error: ${(err as Error).message}`,
        steps: [],
      };
    }
    const done: ActionRecord = { ...action, status: outcome.applied ? "applied" : "failed", outcome };
    const actions = exec.actions.map((a) => (a.idempotencyKey === job.key ? done : a));
    const steps = outcome.steps.map((s) => `${s.name}:${s.status}`).join(" → ");
    const approvedBy = action.approval
      ? ` approved by ${action.approval.actor.id} (${action.approval.actor.role})`
      : "";
    const events = [
      this.event(
        incident.id,
        "action_executed",
        PIPELINE,
        `${action.level}${approvedBy}: ${outcome.detail}`,
        {
          before: outcome.before ?? null,
          after: {
            ...(outcome.after as object | undefined),
            applied: outcome.applied,
            steps,
            action: action.id,
          },
        },
      ),
    ];
    if (outcome.applied) {
      const status = transition(incident.status, "VERIFYING");
      await this.deps.incidents.saveWithJobs({ ...incident, status, execution: { ...exec, actions } }, [
        { kind: "verify", incidentId: incident.id, key: job.key },
      ]);
    } else {
      const status = transition(incident.status, "ESCALATED");
      events.push(this.escalation(incident, `remediation failed — ${outcome.detail}`, steps));
      await this.deps.incidents.save({ ...incident, status, execution: { ...exec, actions } });
    }
    await this.deps.audit.append(events);
  }

  private escalation(incident: IncidentRecord, reason: string, steps?: string): HistoryEvent {
    return this.event(incident.id, "incident_escalated", PIPELINE, `${reason}; a human owns the outcome`, {
      before: { status: incident.status },
      after: {
        status: "ESCALATED",
        evidence: incident.attribution?.evidence.map((e) => e.id) ?? [],
        cause: incident.attribution?.statement ?? null,
        ...(steps && { saga: steps }),
      },
    });
  }

  private async verify(job: OutboxJob) {
    const incident = await this.load(job.incidentId);
    const exec = incident.execution ?? EMPTY;
    const action = exec.actions.find((a) => a.idempotencyKey === job.key);
    if (incident.status !== "VERIFYING" || !action || !incident.attribution) return;
    if (exec.verifications.some((v) => v.actionKey === job.key)) return;
    const config = this.deps.config();
    let window: Awaited<ReturnType<Remediation["observeAfter"]>>;
    try {
      window = await this.remediation().observeAfter(
        `${incident.reading}/${incident.scenarioId}`,
        action.target ?? "",
        action.field,
        config.verification.holdPeriodSeconds,
        config.verification.bucketSeconds,
      );
    } catch (err) {
      await this.deps.incidents.save({ ...incident, status: transition(incident.status, "ESCALATED") });
      await this.deps.audit.append([
        this.escalation(incident, `verification could not observe the target: ${(err as Error).message}`),
      ]);
      return;
    }
    const v = verifyRecovery(incident.attribution, window, incident.assessment.objective, config);
    const record: VerificationRecord = {
      ...v,
      id: this.deps.ids.next("VER"),
      actionKey: job.key,
      at: this.deps.clock.now().toISOString(),
      window: { start: window.buckets[0]?.start ?? "", end: window.buckets.at(-1)?.end ?? "" },
    };
    const verifications = [...exec.verifications, record];
    const withRecord: IncidentRecord = { ...incident, execution: { ...exec, verifications } };
    const snapshot = {
      outcome: v.outcome,
      cause_removed: v.causeRemoved.value,
      symptom_resolved: v.symptomResolved.value,
      held: `${v.symptomResolved.heldSeconds}s of ${v.symptomResolved.requiredSeconds}s`,
    };

    if (v.outcome === "recovered") {
      await this.deps.incidents.save(withRecord);
      await this.deps.audit.append([
        this.event(incident.id, "recovery_verified", PIPELINE, v.statement, { after: snapshot }),
      ]);
      return;
    }
    const failures = verifications.filter((x) => x.outcome !== "recovered").length;
    if (failures >= config.verification.maxAttempts) {
      await this.deps.incidents.save({ ...withRecord, status: transition(incident.status, "ESCALATED") });
      await this.deps.audit.append([
        this.event(incident.id, "indicator_computed", PIPELINE, `verification: ${v.statement}`, {
          after: snapshot,
        }),
        this.escalation(
          incident,
          `${failures} verifications without recovery (limit ${config.verification.maxAttempts}): ${v.statement}`,
        ),
      ]);
      return;
    }
    // Not recovered: record why, then re-plan from VERIFYING with this verification in hand (no loop).
    await this.deps.incidents.save(withRecord);
    await this.deps.audit.append([
      this.event(incident.id, "indicator_computed", PIPELINE, `verification: ${v.statement}`, {
        before: { status: "VERIFYING" },
        after: { ...snapshot, next: "PLANNING" },
      }),
    ]);
    try {
      await this.deps.decide.plan(incident.id, PIPELINE, v);
    } catch (err) {
      // Re-planning failed: hand over rather than leave the incident in VERIFYING with no way forward.
      await this.deps.incidents.save({ ...withRecord, status: transition(incident.status, "ESCALATED") });
      await this.deps.audit.append([
        this.escalation(incident, `re-planning after ${v.outcome} failed: ${(err as Error).message}`),
      ]);
    }
  }

  /** Closure (human). Needs a recorded recovery; records the budget the incident consumed. */
  async close(incidentId: string, actor: Actor, note: string): Promise<IncidentRecord> {
    const incident = await this.load(incidentId);
    if (!human(actor))
      throw new ForbiddenError("closing an incident is a human act", [
        "on-call-sre",
        "platform-engineer",
        "engineering-manager",
      ]);
    const exec = incident.execution ?? EMPTY;
    const recovered = exec.verifications.findLast((v) => v.outcome === "recovered");
    if (incident.status === "RESOLVED") transition(incident.status, "RESOLVED"); // throws invalid_transition
    if (!recovered || incident.status !== "VERIFYING") {
      await this.deps.audit.append([
        this.event(
          incident.id,
          "action_refused",
          actor,
          "closure refused: no recorded verification of recovery",
          {
            after: { status: incident.status, verifications: exec.verifications.length },
          },
        ),
      ]);
      throw new VerificationRequiredError(incident.status);
    }
    const config = this.deps.config();
    const post = exec.verifications.flatMap((v) => v.symptomResolved.buckets);
    const sum = (f: (b: (typeof post)[number]) => number) => post.reduce((n, b) => n + f(b), 0);
    const budget = budgetConsumed({
      failed: incident.assessment.sli.requests.value.errors + sum((b) => b.failed),
      total: incident.assessment.sli.requests.value.total + sum((b) => b.total),
      observedSeconds:
        incident.assessment.window.observedSeconds +
        sum((b) => (Date.parse(b.end) - Date.parse(b.start)) / 1000),
      objective: incident.assessment.objective,
      windowDays: sloFor(config, config.edge.measuredAt).windowDays,
    });
    const closure: ClosureRecord = { actor, at: this.deps.clock.now().toISOString(), note, budget };
    const status = transition(incident.status, "RESOLVED");
    const updated: IncidentRecord = { ...incident, status, execution: { ...exec, closure } };
    await this.deps.incidents.save(updated);
    await this.deps.audit.append([
      this.event(incident.id, "incident_resolved", actor, `${note} — ${budget.statement}`, {
        before: { status: incident.status },
        after: { status, verification: recovered.id, budget },
      }),
    ]);
    return updated;
  }
}

/** Drains the outbox; `npm run worker` calls this in a loop, tests call it directly. */
export async function drainOutbox(
  outbox: { processNext(h: (job: OutboxJob) => Promise<void>): Promise<boolean> },
  execute: ExecuteIncident,
  max = 50,
  agent?: { runStep(job: OutboxJob): Promise<void> },
): Promise<number> {
  let n = 0;
  const run = (job: OutboxJob) => {
    if (job.kind !== "agent") return execute.runJob(job);
    if (!agent) throw new Error("agent job without an agent runner");
    return agent.runStep(job);
  };
  while (n < max && (await outbox.processNext(run))) n++;
  return n;
}
