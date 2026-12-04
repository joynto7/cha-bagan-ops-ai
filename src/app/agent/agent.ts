/**
 * The bounded agent (R15) and its guardrails at run time (R16).
 *
 * One outbox job = one agent step: read the controls, check the budget, ask the Reasoning port for a
 * proposal, run it past the guardrails (output schema → loop → tool allowlist → policy → citations →
 * no invented probability), then call one typed tool. Tools act only through the use cases (DecideIncident,
 * ExecuteIncident), so the agent never writes incident state itself and the safety gate still decides
 * every action. Every step is recorded with its input digest, reasoning, tool, args, result, guardrail
 * decisions, duration and tokens, so the trajectory can be replayed.
 * Humans stay in charge: they start a run, answer its questions, take it over, change its autonomy, or
 * press the kill switch, which drops every incident to L0 within one step.
 */
import { createHash } from "node:crypto";
import {
  AGENT_TOOLS,
  checkBudget,
  checkCitations,
  checkLoop,
  checkNoInventedProbability,
  checkPolicy,
  checkTool,
  effectiveLevel,
  inputDecision,
  isAgentTool,
  planAtAutonomy,
  scanForInjection,
  signature,
  transition,
  type Actor,
  type AgentProposal,
  type AutonomyLevel,
  type GuardrailDecision,
  type HistoryEvent,
  type HistoryEventType,
  type IncidentStatus,
  type ObservationSet,
  type PlatformConfig,
  type UntrustedText,
} from "../../core/index.js";
import type { AuditStore } from "../../ports/audit-store.js";
import type { Clock } from "../../ports/clock.js";
import type { AgentStepContext, Reasoning } from "../../ports/reasoning.js";
import type { DecideIncident } from "../decide.js";
import { SafetyRefusalError, type ExecuteIncident } from "../execute.js";
import { IncidentNotFoundError, ScenarioNotFoundError } from "../observe.js";
import type {
  AgentControls,
  AgentRun,
  AgentRunState,
  AgentStep,
  ControlStore,
  IdGenerator,
  IncidentRecord,
  IncidentRepository,
  ObservationRepository,
  OutboxJob,
} from "../repositories.js";

/** The agent acts as itself, never as a human role: the gate never counts it as an approver. */
export const AGENT: Actor = { id: "agent", role: "agent" };

export interface AgentDeps {
  readonly incidents: IncidentRepository;
  readonly observations: ObservationRepository;
  readonly audit: AuditStore;
  readonly clock: Clock;
  readonly config: () => PlatformConfig;
  readonly ids: IdGenerator;
  readonly reasoning: Reasoning;
  readonly controls: ControlStore;
  readonly decide: DecideIncident;
  readonly execute: ExecuteIncident;
}

export class HumanOnlyError extends Error {
  constructor(what: string) {
    super(`${what} is a human checkpoint; the agent and the pipeline cannot do it`);
    this.name = "HumanOnlyError";
  }
}

/** Starting the agent while the kill switch is on, or taking over a run that is not running. */
export class AgentStateError extends Error {
  constructor(
    message: string,
    readonly state: string,
  ) {
    super(message);
    this.name = "AgentStateError";
  }
}

const human = (a: Actor) => a.role !== "agent" && a.role !== "system";
const LEVELS: readonly AutonomyLevel[] = ["L0", "L1", "L2", "L3"];
export const isAutonomyLevel = (v: unknown): v is AutonomyLevel => LEVELS.includes(v as AutonomyLevel);
const clip = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n)}…` : s);
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 12);

interface ToolOutcome {
  readonly result: string;
  readonly verdict: "executed" | "held";
  /** Run state after this tool; undefined keeps it running. */
  readonly state?: AgentRunState;
  readonly reason?: string;
  readonly untrusted?: readonly UntrustedText[];
  readonly extra?: readonly GuardrailDecision[];
}

export class AgentService {
  constructor(private readonly deps: AgentDeps) {}

  private now = () => this.deps.clock.now().toISOString();

  private event(
    entityId: string,
    type: HistoryEventType,
    actor: Actor,
    note: string,
    extra: { before?: unknown; after?: unknown } = {},
  ): HistoryEvent {
    return { id: this.deps.ids.next("EVT"), entityId, type, actor, timestamp: this.now(), note, ...extra };
  }

  private async load(id: string): Promise<IncidentRecord> {
    const incident = await this.deps.incidents.get(id);
    if (!incident) throw new IncidentNotFoundError(id);
    return incident;
  }

  private async observations(incident: IncidentRecord): Promise<ObservationSet> {
    const set = await this.deps.observations.get(incident.scenarioId, incident.reading);
    if (!set) throw new ScenarioNotFoundError(incident.scenarioId);
    return set;
  }

  private async levelFor(incident: IncidentRecord, controls?: AgentControls) {
    const c = controls ?? (await this.deps.controls.get());
    return effectiveLevel({
      killSwitch: c.killSwitch,
      incidentLevel: incident.autonomy?.level ?? null,
      defaultLevel: this.deps.config().autonomy.defaultLevel,
    });
  }

  // ------------------------------------------------------------------ human checkpoints

  /** A human starts a run; the worker takes it one step per outbox job. */
  async start(incidentId: string, actor: Actor): Promise<IncidentRecord> {
    if (!human(actor)) throw new HumanOnlyError("starting the agent");
    const incident = await this.load(incidentId);
    const controls = await this.deps.controls.get();
    if (controls.killSwitch)
      throw new AgentStateError(
        `the kill switch is on (${controls.changedBy?.id ?? "unknown"}: ${controls.rationale ?? "no reason"}); every incident is at L0`,
        "kill_switch",
      );
    if (incident.agent?.state === "running") return incident;
    const run: AgentRun = {
      id: this.deps.ids.next("RUN"),
      startedBy: actor,
      startedAt: this.now(),
      state: "running",
      reason: null,
      endedAt: null,
      steps: [],
    };
    const updated = { ...incident, agent: run };
    await this.deps.incidents.saveWithJobs(updated, [{ kind: "agent", incidentId, key: `${run.id}:1` }]);
    return updated;
  }

  /** A human takes over a running agent; its next step sees this and stops. */
  async takeOver(incidentId: string, actor: Actor, rationale: string): Promise<IncidentRecord> {
    if (!human(actor)) throw new HumanOnlyError("taking over the agent");
    const incident = await this.load(incidentId);
    const run = incident.agent;
    if (!run || !["running", "waiting_human"].includes(run.state))
      throw new AgentStateError(
        `no running agent on ${incidentId} (state ${run?.state ?? "none"})`,
        run?.state ?? "none",
      );
    const reason = `${actor.id} (${actor.role}) took over: ${rationale}`;
    const updated = {
      ...incident,
      agent: { ...run, state: "taken_over" as const, reason, endedAt: this.now() },
    };
    await this.deps.incidents.save(updated);
    await this.deps.audit.append([
      this.event(incident.id, "action_refused", actor, `agent run ${run.id} stopped: ${reason}`, {
        after: { agent: "taken_over", steps: run.steps.length },
      }),
    ]);
    return updated;
  }

  /**
   * A human sets this incident's autonomy. The stored plan is re-evaluated at the new level, so a held
   * action can become runnable at L3 (when allowlisted) or held again when the level is lowered.
   * Model output never reaches here: only a person can change the level.
   */
  async setAutonomy(
    incidentId: string,
    level: AutonomyLevel,
    actor: Actor,
    rationale: string,
  ): Promise<IncidentRecord> {
    if (!human(actor)) throw new HumanOnlyError("changing the autonomy level");
    const incident = await this.load(incidentId);
    const config = this.deps.config();
    const from = (await this.levelFor(incident)).level;
    const autonomy = { level, actor, at: this.now(), rationale };
    const plan = incident.plan ? planAtAutonomy(incident.plan, level, config.autonomy.l3Allowlist) : null;
    const recommended = plan?.actions.find((a) => a.level === plan.recommended) ?? null;
    let status: IncidentStatus = incident.status;
    if (incident.status === "PLANNING" && recommended?.requiresApproval)
      status = transition(incident.status, "AWAITING_APPROVAL");
    const updated: IncidentRecord = { ...incident, status, autonomy, plan };
    await this.deps.incidents.save(updated);
    const verdict = recommended
      ? `; plan re-evaluated: ${recommended.level} ${recommended.requiresApproval ? `held for ${recommended.approverRole}` : "may run without a human approval"}`
      : "";
    const events = [
      this.event(
        incident.id,
        plan ? "plan_proposed" : "severity_changed",
        actor,
        `autonomy ${from} → ${level} set by ${actor.id} (${actor.role}): ${rationale}${verdict}`,
        {
          before: { autonomy: from, status: incident.status },
          after: {
            autonomy: level,
            status,
            ...(recommended && {
              recommended: recommended.level,
              requiresApproval: recommended.requiresApproval,
            }),
          },
        },
      ),
    ];
    if (status === "AWAITING_APPROVAL" && incident.status !== status && recommended)
      events.push(
        this.event(
          incident.id,
          "approval_requested",
          actor,
          recommended.holds.map((h) => h.detail).join("; "),
          {
            after: { level: recommended.level, approverRole: recommended.approverRole },
          },
        ),
      );
    await this.deps.audit.append(events);
    return updated;
  }

  /** Kill switch: every incident drops to L0; each running agent stops at its next step. */
  async setKillSwitch(on: boolean, actor: Actor, rationale: string): Promise<AgentControls> {
    if (!human(actor)) throw new HumanOnlyError("the kill switch");
    const controls: AgentControls = { killSwitch: on, changedBy: actor, changedAt: this.now(), rationale };
    await this.deps.controls.set(controls);
    return controls;
  }

  controls(): Promise<AgentControls> {
    return this.deps.controls.get();
  }

  async trajectory(incidentId: string) {
    const incident = await this.load(incidentId);
    const controls = await this.deps.controls.get();
    const level = await this.levelFor(incident, controls);
    return { incidentId, level, autonomy: incident.autonomy ?? null, controls, run: incident.agent ?? null };
  }

  // ------------------------------------------------------------------ the loop (worker)

  /** Worker: one agent step. Safe to run twice — a step already recorded is skipped. */
  async runStep(job: OutboxJob): Promise<void> {
    const [runId, nRaw] = job.key.split(":");
    const n = Number(nRaw);
    const incident = await this.load(job.incidentId);
    const run = incident.agent;
    if (!run || run.id !== runId || run.state !== "running" || run.steps.length !== n - 1) return;
    const started = performance.now();
    const config = this.deps.config();
    const controls = await this.deps.controls.get();
    const { level, reason: levelReason } = await this.levelFor(incident, controls);
    const base = { n, at: this.now(), level, citedIds: [] as readonly string[], raw: null };

    // Kill switch: L0 everywhere. The agent observes nothing further and stops this step.
    if (controls.killSwitch) {
      const detail = `kill switch on (${controls.changedBy?.id ?? "?"}: ${controls.rationale ?? ""}); ${levelReason}`;
      return this.finishStep(
        incident,
        run,
        {
          ...base,
          inputDigest: digest({ killSwitch: true }),
          reasoning: "stopped before reasoning",
          tool: "-",
          args: {},
          result: "agent stopped by the kill switch",
          guardrails: [{ layer: "policy", verdict: "hold", detail }],
          verdict: "stopped",
          durationMs: 0,
          tokens: 0,
        },
        "stopped",
        detail,
        [
          this.event(
            incident.id,
            "action_refused",
            AGENT,
            `agent run ${run.id} stopped within one step: ${detail}`,
            {
              after: { agent: "stopped", level: "L0" },
            },
          ),
        ],
      );
    }

    // Budget, before spending anything on this step.
    const budget = checkBudget(await this.usage(run), config.agentBudget);
    if (budget.verdict === "reject")
      return this.escalate(incident, run, {
        ...base,
        inputDigest: digest(run.steps.length),
        reasoning: "-",
        tool: "-",
        args: {},
        result: budget.detail,
        guardrails: [budget],
        verdict: "stopped",
        durationMs: 0,
        tokens: 0,
      });

    const set = await this.observations(incident);
    const context = this.context(incident, run, level);
    const inputDigest = digest(context);
    let decision;
    try {
      decision = await this.deps.reasoning.decideStep(context);
    } catch (err) {
      decision = {
        raw: "",
        tokens: 0,
        proposal: null,
        parseError: `reasoning unavailable: ${(err as Error).message}`,
      };
    }
    const guardrails: GuardrailDecision[] = [budget];
    const stepBase = { ...base, inputDigest, tokens: decision.tokens };
    const reject = (p: AgentProposal | null, g: GuardrailDecision, raw = true): AgentStep => ({
      ...stepBase,
      reasoning: p?.rationale ?? "(unparsed)",
      tool: p?.tool ?? "(unparsed)",
      args: p?.args ?? {},
      citedIds: p?.citedIds ?? [],
      raw: raw ? clip(decision.raw, 400) : null,
      result: `rejected by the ${g.layer} guardrail: ${g.detail}`,
      guardrails: [...guardrails, g],
      verdict: "rejected",
      durationMs: Math.round(performance.now() - started),
    });

    // Output: schema.
    if (!decision.proposal)
      return this.finishStep(
        incident,
        run,
        reject(null, { layer: "output", verdict: "reject", detail: decision.parseError ?? "no proposal" }),
      );
    const p = decision.proposal;
    guardrails.push({ layer: "output", verdict: "pass", detail: "proposal matches the step schema" });

    // Budget: loop detection on identical proposals (any earlier step of this run, rejected ones included).
    const loop = checkLoop(run.steps.map(signature), signature(p), config.agentBudget.identicalRepeats);
    if (loop.verdict === "reject") return this.escalate(incident, run, reject(p, loop));
    guardrails.push(loop);

    const tool = checkTool(p);
    if (tool.verdict === "reject") return this.finishStep(incident, run, reject(p, tool));
    guardrails.push(tool);

    const plan = incident.plan;
    const policy = checkPolicy(p, { level, planActions: plan?.actions ?? [] });
    if (policy.verdict === "reject") return this.finishStep(incident, run, reject(p, policy));
    if (policy.verdict === "hold")
      return this.finishStep(
        incident,
        run,
        { ...reject(p, policy, false), result: policy.detail, verdict: "held" },
        "waiting_human",
        policy.detail,
      );
    guardrails.push(policy);

    const known = this.knownIds(incident, set);
    const cites = checkCitations(p.citedIds, known);
    if (cites.verdict === "reject") return this.finishStep(incident, run, reject(p, cites));
    guardrails.push(cites);
    const prob = checkNoInventedProbability(p.rationale);
    if (prob.verdict === "reject") return this.finishStep(incident, run, reject(p, prob));
    guardrails.push(prob);

    // The tool itself, through the use cases.
    let out: ToolOutcome;
    try {
      out = await this.runTool(p, incident, set, run);
    } catch (err) {
      out = { result: `tool error: ${(err as Error).message}`, verdict: "executed" };
    }
    const events: HistoryEvent[] = [];
    if (out.untrusted) {
      const findings = scanForInjection(out.untrusted, config);
      const input = inputDecision(findings);
      guardrails.push(input);
      if (findings.length > 0)
        events.push(
          this.event(
            incident.id,
            "action_refused",
            AGENT,
            `${input.detail}. Instructions found in telemetry are not followed.`,
            {
              after: { guardrail: "input", findings },
            },
          ),
        );
    }
    guardrails.push(...(out.extra ?? []));
    const step: AgentStep = {
      ...stepBase,
      reasoning: p.rationale,
      tool: p.tool,
      args: p.args,
      citedIds: p.citedIds,
      result: clip(out.result),
      guardrails,
      verdict: out.verdict,
      durationMs: Math.round(performance.now() - started),
    };
    return this.finishStep(incident, run, step, out.state, out.reason, events);
  }

  private async usage(run: AgentRun) {
    const hourAgo = this.deps.clock.now().getTime() - 3_600_000;
    const executedLastHour = (await this.deps.incidents.list())
      .flatMap((i) => i.execution?.actions ?? [])
      .filter((a) => a.requestedBy.role === "agent" && Date.parse(a.requestedAt) >= hourAgo).length;
    return {
      steps: run.steps.length,
      toolCalls: run.steps.filter((s) => s.verdict === "executed").length,
      tokens: run.steps.reduce((n, s) => n + s.tokens, 0),
      elapsedSeconds: (this.deps.clock.now().getTime() - Date.parse(run.startedAt)) / 1000,
      executedLastHour,
    };
  }

  private context(incident: IncidentRecord, run: AgentRun, level: AutonomyLevel): AgentStepContext {
    const confirmed = ["confirmed", "corrected"].includes(incident.decision?.decision ?? "");
    return {
      incidentId: incident.id,
      environment: `${incident.reading}/${incident.scenarioId}`,
      step: run.steps.length + 1,
      status: incident.status,
      level,
      tools: Object.keys(AGENT_TOOLS),
      attribution: incident.attribution
        ? {
            statement: incident.attribution.statement,
            confirmed,
            evidence: incident.attribution.evidence.map((e) => e.id),
          }
        : null,
      plan: incident.plan
        ? {
            id: incident.plan.id,
            recommended: incident.plan.recommended,
            actions: incident.plan.actions.map((a) => ({
              id: a.id,
              level: a.level,
              applicable: a.applicable,
              requiresApproval: a.requiresApproval,
            })),
          }
        : null,
      executed: (incident.execution?.actions ?? []).map((a) => a.actionId),
      history: run.steps.map((s) => ({ tool: s.tool, verdict: s.verdict, result: clip(s.result, 200) })),
    };
  }

  private knownIds(incident: IncidentRecord, set: ObservationSet): ReadonlySet<string> {
    return new Set<string>([
      incident.id,
      ...set.metrics.map((m) => m.id),
      ...set.logs.map((l) => l.id),
      ...set.spans.map((s) => s.id),
      ...set.revisions.map((r) => r.id),
      ...set.revisions.flatMap((r) => (r.commitSha ? [r.commitSha] : [])),
      ...set.requests.map((r) => r.id),
      ...(incident.attribution?.evidence.map((e) => e.id) ?? []),
      ...(incident.plan ? [incident.plan.id, ...incident.plan.actions.map((a) => a.id)] : []),
    ]);
  }

  private async runTool(
    p: AgentProposal,
    incident: IncidentRecord,
    set: ObservationSet,
    run: AgentRun,
  ): Promise<ToolOutcome> {
    if (!isAgentTool(p.tool)) throw new Error(`unknown tool ${p.tool}`);
    switch (p.tool) {
      case "query_metrics":
        return {
          verdict: "executed",
          result: set.metrics
            .map(
              (m) =>
                `${m.id} ${m.name}{${Object.entries(m.labels)
                  .map(([k, v]) => `${k}=${v}`)
                  .join(",")}} = ${m.value}`,
            )
            .join("\n"),
        };
      case "query_logs":
        return {
          verdict: "executed",
          result: set.logs.map((l) => `${l.id} [${l.service} ${l.level}] ${clip(l.message, 160)}`).join("\n"),
          untrusted: set.logs.map((l) => ({ id: l.id, source: "log message", text: l.message })),
        };
      case "get_trace":
        return {
          verdict: "executed",
          result: set.spans
            .map((s) => `${s.id} ${s.service} ${s.spanKind} status=${s.statusCode ?? "-"}`)
            .join("\n"),
          untrusted: set.spans.map((s) => ({
            id: s.id,
            source: "span attributes",
            text: JSON.stringify(s.attributes),
          })),
        };
      case "list_changes":
        return {
          verdict: "executed",
          result: set.revisions
            .map(
              (r) =>
                `${r.id} ${r.objectKind}/${r.objectName} ${r.field} ${r.previousValue} → ${r.currentValue} (${r.commitSha ?? "no sha"}): "${clip(r.message ?? "", 160)}"`,
            )
            .join("\n"),
          untrusted: set.revisions.map((r) => ({
            id: r.id,
            source: "commit message",
            text: r.message ?? "",
          })),
        };
      case "propose_attribution": {
        const a = incident.attribution;
        if (!a) return { verdict: "executed", result: "no attribution to propose: the pipeline declined" };
        const confirmed = ["confirmed", "corrected"].includes(incident.decision?.decision ?? "");
        return {
          verdict: "executed",
          result: `${a.wording}: ${a.statement} ${confirmed ? `(confirmed by ${incident.decision!.actor.id})` : "(awaiting human confirmation)"}`,
        };
      }
      case "propose_plan": {
        const planned = await this.deps.decide.plan(incident.id, AGENT);
        const rec = planned.plan!.actions.find((a) => a.level === planned.plan!.recommended)!;
        return {
          verdict: "executed",
          result: `${planned.plan!.summary} → ${planned.status}; recommended ${rec.level} ${rec.requiresApproval ? `held for ${rec.approverRole}` : "runs within guardrails"}`,
        };
      }
      case "execute_action":
      case "open_revert_pr": {
        const actionId = String(p.args["action_id"]);
        try {
          const r = await this.deps.execute.requestAction(
            incident.id,
            {
              planId: incident.plan!.id,
              actionId,
              idempotencyKey: `agent-${run.id}-${actionId}`,
              approve: false,
              ...(p.tool === "open_revert_pr" && { channel: "git" as const }),
            },
            AGENT,
          );
          return {
            verdict: "executed",
            result: `${r.action.level} ${r.replayed ? "replayed" : "queued"} (${r.action.id}); the worker applies and verifies it`,
            state: "finished",
            reason: `requested ${r.action.level}; verification follows in the worker`,
            extra: [
              { layer: "policy", verdict: "pass", detail: `safety gate allowed: ${r.action.gate.detail}` },
            ],
          };
        } catch (err) {
          if (!(err instanceof SafetyRefusalError)) throw err;
          const detail = `safety gate: ${err.decision.code} — ${err.decision.detail}`;
          return {
            verdict: "held",
            result: detail,
            state: "waiting_human",
            reason: detail,
            extra: [{ layer: "policy", verdict: "hold", detail }],
          };
        }
      }
      case "ask_human": {
        const q = String(p.args["question"] ?? p.rationale);
        return { verdict: "executed", result: `asked: ${q}`, state: "waiting_human", reason: q };
      }
      case "finish":
        return { verdict: "executed", result: p.rationale, state: "finished", reason: p.rationale };
    }
  }

  /** Records the step on the freshest incident (tools may have moved it) and queues the next one. */
  private async finishStep(
    _incident: IncidentRecord,
    run: AgentRun,
    step: AgentStep,
    state: AgentRunState = "running",
    reason: string | null = null,
    events: HistoryEvent[] = [],
  ): Promise<void> {
    const fresh = await this.load(_incident.id);
    const current = fresh.agent?.id === run.id ? fresh.agent : run;
    // A human may have taken over while this step ran; their decision wins.
    const nextState = current.state === "running" ? state : current.state;
    const ended = nextState !== "running";
    const updated: AgentRun = {
      ...current,
      state: nextState,
      reason: current.state === "running" ? reason : current.reason,
      endedAt: ended ? (current.endedAt ?? this.now()) : null,
      steps: [...current.steps, step],
    };
    const jobs: OutboxJob[] = ended
      ? []
      : [{ kind: "agent", incidentId: fresh.id, key: `${run.id}:${step.n + 1}` }];
    await this.deps.incidents.saveWithJobs({ ...fresh, agent: updated }, jobs);
    if (events.length) await this.deps.audit.append(events);
  }

  /** A budget or loop breach: stop, hand the trajectory to a human, and escalate where the lifecycle allows. */
  private async escalate(incident: IncidentRecord, run: AgentRun, step: AgentStep): Promise<void> {
    const fresh = await this.load(incident.id);
    const g = step.guardrails.at(-1)!;
    let status = fresh.status;
    let moved = false;
    try {
      status = transition(fresh.status, "ESCALATED");
      moved = true;
    } catch {
      // ESCALATED is entered only from PLANNING, EXECUTING or VERIFYING (§9); elsewhere the run stops
      // and the escalation is recorded for the on-call human without forcing an illegal transition.
    }
    const steps = [...(fresh.agent?.id === run.id ? fresh.agent.steps : run.steps), step];
    const updated: IncidentRecord = {
      ...fresh,
      status,
      agent: { ...run, steps, state: "escalated", reason: g.detail, endedAt: this.now() },
    };
    await this.deps.incidents.save(updated);
    await this.deps.audit.append([
      this.event(
        fresh.id,
        "incident_escalated",
        AGENT,
        `agent stopped by the ${g.layer} guardrail: ${g.detail}; a human owns the incident${moved ? "" : ` (status stays ${fresh.status})`}`,
        {
          before: { status: fresh.status },
          after: {
            status,
            agent: run.id,
            trajectory: steps.map((s) => `${s.n}:${s.tool}:${s.verdict}`),
          },
        },
      ),
    ]);
  }
}
