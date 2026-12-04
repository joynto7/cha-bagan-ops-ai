/**
 * REST API (driving adapter). Validation order follows §12: field presence/type → identifier
 * resolution → idempotency → authorisation/approval → state preconditions. Errors use
 * `{ error, message, detail }`.
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { z } from "zod";
import {
  AttributionReview,
  DemoRole,
  ROLE_HEADER,
  ReadingQuery,
  ReplayRequest,
  RevisionsQuery,
  type ErrorBody,
  ActionRequest,
  AutonomyRequest,
  ClosureRequest,
  KillSwitchRequest,
  TakeoverRequest,
  BudgetingMethodParam,
  EvidenceQueryParams,
  ExportParams,
  FeedbackRequest,
} from "../contracts/index.js";
import {
  InvalidTransitionError,
  assess,
  formatDuration,
  type Actor,
  type PlatformConfig,
} from "../core/index.js";
import type { FixtureCatalog } from "../adapters/fixture/catalog.js";
import {
  AttributionNotConfirmedError,
  ReviewRefusedError,
  RevisionNotFoundError,
  type Review,
} from "../app/decide.js";
import { AgentStateError, HumanOnlyError, type AgentService } from "../app/agent/agent.js";
import {
  EditRequiresApprovalError,
  ForbiddenError,
  IdempotencyKeyReusedError,
  PlanActionNotFoundError,
  SafetyRefusalError,
  VerificationRequiredError,
} from "../app/execute.js";
import type { IncidentService } from "../app/incident-service.js";
import {
  CandidateNotFoundError,
  CaseNotFoundError,
  FeedbackForbiddenError,
  FeedbackNotApplicableError,
  type AdvancedService,
} from "../app/advanced.js";
import { QuerySyntaxError } from "../adapters/query/case-query.js";
import { IncidentNotFoundError, ScenarioNotFoundError, type ObserveScenario } from "../app/observe.js";
import type { IncidentRepository, ObservationRepository } from "../app/repositories.js";
import { registerPlatformHooks, registerPlatformRoutes, type PlatformDeps } from "./platform.js";

export interface ApiDeps {
  readonly service: IncidentService;
  readonly observe: ObserveScenario;
  readonly incidents: IncidentRepository;
  readonly observations: ObservationRepository;
  readonly catalog: FixtureCatalog;
  readonly config: () => PlatformConfig;
  /** Readiness of the shared store; the API reports not-ready rather than serving stale state. */
  readonly ready: () => Promise<boolean>;
  /** The bounded agent's human checkpoints (start, take over, autonomy, kill switch); steps run in the worker. */
  readonly agent?: AgentService;
  /** CP5: advanced analysis, evidence queries, feedback, calibration, PIR, SLO evaluation and export. */
  readonly advanced?: AdvancedService;
  /** CP6: self-telemetry, dependency status, alerts, live telemetry (absent in unit tests). */
  readonly platform?: PlatformDeps;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const body = (error: string, message: string, detail: Record<string, unknown> = {}): ErrorBody => ({
  error,
  message,
  detail,
});

function parse<T extends z.ZodType>(schema: T, value: unknown, where: string): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    throw new ApiError(400, "invalid_request", `${where}: ${issue.message}`, {
      field: issue.path.join(".") || where,
    });
  }
  return result.data;
}

function actorOf(request: FastifyRequest): Actor {
  const header = request.headers[ROLE_HEADER];
  const role = parse(
    DemoRole.default("on-call-sre"),
    Array.isArray(header) ? header[0] : header,
    ROLE_HEADER,
  );
  return { id: `demo-${role}`, role };
}

export function buildApi(deps: ApiDeps): FastifyInstance {
  const app = Fastify({ logger: false });
  const platformCtx = deps.platform && {
    platform: deps.platform,
    config: deps.config,
    incidents: deps.incidents,
    observations: deps.observations,
  };
  if (platformCtx) registerPlatformHooks(app, platformCtx);

  app.setErrorHandler((err: unknown, _req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof ApiError)
      return reply.status(err.status).send(body(err.code, err.message, err.detail));
    if (err instanceof ScenarioNotFoundError) {
      return reply.status(404).send(body("scenario_not_found", err.message, { scenario: err.scenarioId }));
    }
    if (err instanceof IncidentNotFoundError) {
      return reply.status(404).send(body("incident_not_found", err.message, { incident: err.incidentId }));
    }
    if (err instanceof RevisionNotFoundError) {
      return reply.status(404).send(body("revision_not_found", err.message, { change_event: err.reference }));
    }
    if (err instanceof InvalidTransitionError) {
      return reply
        .status(409)
        .send(body("invalid_transition", err.message, { current_status: err.from, requested: err.to }));
    }
    if (err instanceof ReviewRefusedError)
      return reply.status(409).send(
        body("invalid_transition", err.message, {
          current_status: err.status,
          requested: "confirm",
          ...(err.decidedBy && { decided_by: err.decidedBy }),
        }),
      );
    if (err instanceof AttributionNotConfirmedError) {
      return reply.status(409).send(
        body("attribution_not_confirmed", err.message, {
          incident: err.incidentId,
          remedy: "POST /incidents/{id}/attribution with decision confirm or correct",
        }),
      );
    }
    if (err instanceof PlanActionNotFoundError)
      return reply
        .status(404)
        .send(body("plan_action_not_found", err.message, { plan: err.planId, action: err.actionId }));
    if (err instanceof IdempotencyKeyReusedError)
      return reply
        .status(422)
        .send(body("idempotency_key_reused", err.message, { key: err.key, incident: err.incidentId }));
    if (err instanceof ForbiddenError)
      return reply.status(403).send(body("forbidden", err.message, { required_role: err.required }));
    if (err instanceof SafetyRefusalError) {
      const d = err.decision;
      return reply.status(409).send(
        body(d.code ?? "refused", err.message, {
          current_status: err.status,
          approver_role: d.approverRole,
          gate: d.trail,
        }),
      );
    }
    if (err instanceof CaseNotFoundError)
      return reply.status(404).send(body("case_not_found", err.message, { case: err.caseId }));
    if (err instanceof CandidateNotFoundError)
      return reply
        .status(404)
        .send(body("change_not_found", err.message, { case: err.caseId, change_id: err.changeId }));
    if (err instanceof FeedbackNotApplicableError)
      return reply
        .status(409)
        .send(body("invalid_transition", err.message, { verdict: err.verdict, current_status: err.outcome }));
    if (err instanceof FeedbackForbiddenError)
      return reply.status(403).send(body("forbidden", err.message, { required_role: "a named human" }));
    if (err instanceof QuerySyntaxError)
      return reply
        .status(400)
        .send(body("invalid_query", err.message, { language: err.language, q: err.query }));
    if (err instanceof HumanOnlyError)
      return reply.status(403).send(body("forbidden", err.message, { required_role: "a named human" }));
    if (err instanceof AgentStateError)
      return reply.status(409).send(body("agent_unavailable", err.message, { state: err.state }));
    if (err instanceof EditRequiresApprovalError)
      return reply.status(400).send(body("invalid_request", err.message, { field: "approve" }));
    if (err instanceof VerificationRequiredError)
      return reply.status(409).send(
        body("verification_required", err.message, {
          current_status: err.status,
          remedy: "execute an action and wait for recovery_verified before closing",
        }),
      );
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send(body("invalid_request", e.message ?? "bad request"));
    }
    return reply.status(500).send(body("internal_error", "unexpected server error"));
  });
  app.setNotFoundHandler((req, reply) =>
    reply.status(404).send(body("route_not_found", `${req.method} ${req.url}`)),
  );

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/ready", async (_req, reply) => {
    if (deps.platform) {
      // Readiness reflects dependency state: not ready when the store is down or the instance drains.
      const st = await deps.platform.status.status();
      if (!st.ready) return reply.status(503).send(body("not_ready", st.labels.join("; "), { ...st }));
      return { status: "ready", instance: st.instance, mode: st.mode, labels: st.labels };
    }
    const store = await deps.ready();
    if (!store)
      return reply.status(503).send(body("not_ready", "shared store unreachable", { store: "down" }));
    return { status: "ready", store: "up" };
  });

  app.get("/services", async () => {
    const c = deps.config();
    return {
      measuredAt: c.edge.measuredAt,
      services: [
        ...c.edge.path.map((name) => ({ name, onEdgePath: true })),
        ...c.edge.offEdge.map((name) => ({ name, onEdgePath: false })),
      ],
    };
  });

  app.get("/slo", async () => {
    const c = deps.config();
    return {
      measuredAt: c.edge.measuredAt,
      defaults: c.slo.defaults,
      services: c.slo.services,
      burnLadder: {
        assumption: c.burnLadder.missingLongWindowAssumption,
        tiers: c.burnLadder.tiers.map((t) => ({
          tier: t.tier,
          burnRate: t.burnRate,
          longWindow: formatDuration(t.longWindowSeconds),
          shortWindow: formatDuration(t.shortWindowSeconds),
          action: t.action,
        })),
      },
      exclusions: c.exclusions.map((e) => ({ id: e.id, enabled: e.enabled, description: e.description })),
    };
  });

  app.get("/scenarios", async (req) => {
    const { reading } = parse(ReadingQuery, req.query, "query");
    return { reading, scenarios: await deps.catalog.list(reading) };
  });

  app.post("/scenarios/replay", async (req, reply) => {
    const input = parse(ReplayRequest, req.body ?? {}, "body");
    const actor = actorOf(req);
    const result = await deps.service.replay(input.scenario, input.reading, actor);
    return reply.status(result.incident ? 201 : 200).send(result);
  });

  app.get<{ Params: { scenario: string } }>("/observations/:scenario", async (req) => {
    const { reading } = parse(ReadingQuery, req.query, "query");
    const set = await deps.observations.get(req.params.scenario, reading);
    if (!set) {
      throw new ApiError(404, "observations_not_found", "scenario not ingested yet; replay it first", {
        scenario: req.params.scenario,
        reading,
      });
    }
    return assess(set, deps.config());
  });

  app.get("/incidents", async () => ({ incidents: await deps.service.listIncidents() }));

  app.get<{ Params: { id: string } }>("/incidents/:id", async (req) => {
    const incident = await deps.incidents.get(req.params.id);
    if (!incident) throw new IncidentNotFoundError(req.params.id);
    return incident;
  });

  app.get<{ Params: { id: string } }>("/incidents/:id/history", async (req) => {
    if (!(await deps.incidents.get(req.params.id))) throw new IncidentNotFoundError(req.params.id);
    return { events: await deps.service.getHistory(req.params.id) };
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/recompute", async (req) => {
    const actor = actorOf(req);
    return deps.observe.recompute(req.params.id, actor);
  });

  /** Evidence link target: the raw metric series, log line, span or revision behind a claim. */
  app.get<{ Params: { scenario: string; id: string } }>("/evidence/:scenario/:id", async (req) => {
    const { reading } = parse(ReadingQuery, req.query, "query");
    const set = await deps.observations.get(req.params.scenario, reading);
    if (!set)
      throw new ApiError(404, "observations_not_found", "scenario not ingested yet", {
        scenario: req.params.scenario,
      });
    const { id } = req.params;
    const found =
      (set.metrics.find((m) => m.id === id) && {
        kind: "metric",
        record: set.metrics.find((m) => m.id === id),
      }) ||
      (set.logs.find((l) => l.id === id) && { kind: "log", record: set.logs.find((l) => l.id === id) }) ||
      (set.spans.find((s) => s.id === id) && { kind: "span", record: set.spans.find((s) => s.id === id) }) ||
      (set.revisions.find((r) => r.id === id) && {
        kind: "revision",
        record: set.revisions.find((r) => r.id === id),
      });
    if (!found)
      throw new ApiError(404, "evidence_not_found", `no record ${id} in scenario ${req.params.scenario}`, {
        id,
      });
    return found;
  });

  app.get("/revisions", async (req) => {
    const q = parse(RevisionsQuery, req.query, "query");
    const set = await deps.observations.get(q.scenario, q.reading);
    if (!set)
      throw new ApiError(404, "observations_not_found", "scenario not ingested yet", {
        scenario: q.scenario,
      });
    return {
      revisions: set.revisions.filter(
        (r) => (!q.repository || r.repository === q.repository) && (!q.path || r.path.startsWith(q.path)),
      ),
    };
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/attribution", async (req) => {
    const input = parse(AttributionReview, req.body ?? {}, "body");
    const actor = actorOf(req);
    const review: Review =
      input.decision === "correct"
        ? {
            decision: "correct",
            objectKind: input.object_kind,
            objectName: input.object_name,
            field: input.field,
            previousValue: input.previous_value,
            currentValue: input.current_value,
            changeEvent: input.change_event,
            ruledOut: input.ruled_out,
          }
        : input.decision === "decline"
          ? { decision: "decline", reason: input.reason }
          : { decision: "confirm", ...(input.note !== undefined && { note: input.note }) };
    return deps.service.reviewAttribution(req.params.id, actor, review);
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/plans", async (req, reply) => {
    const actor = actorOf(req);
    return reply.status(201).send(await deps.service.proposePlan(req.params.id, actor));
  });

  /** Accepted actions are queued (outbox) and applied by the worker: 202, then poll the incident. */
  app.post<{ Params: { id: string } }>("/incidents/:id/actions", async (req, reply) => {
    const input = parse(ActionRequest, req.body ?? {}, "body");
    const actor = actorOf(req);
    const result = await deps.service.executeAction(
      req.params.id,
      {
        planId: input.plan_id,
        actionId: input.action_id,
        idempotencyKey: input.idempotency_key,
        approve: input.approve,
        ...(input.note !== undefined && { note: input.note }),
        ...(input.channel !== undefined && { channel: input.channel }),
        ...(input.edit && { edit: { desiredValue: input.edit.desired_value, reason: input.edit.reason } }),
      },
      actor,
    );
    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/closure", async (req) => {
    const input = parse(ClosureRequest, req.body ?? {}, "body");
    return deps.service.close(req.params.id, actorOf(req), input.note);
  });

  const agent = () => {
    if (!deps.agent) throw new ApiError(503, "agent_unavailable", "the agent is not wired in this process");
    return deps.agent;
  };

  /** Start the bounded agent on an incident; the worker runs it one step per outbox job. */
  app.post<{ Params: { id: string } }>("/incidents/:id/agent", async (req, reply) => {
    const incident = await agent().start(req.params.id, actorOf(req));
    return reply.status(202).send({ run: incident.agent });
  });

  /** The agent's trajectory: every step with its reasoning, tool, args, result and guardrail decisions. */
  app.get<{ Params: { id: string } }>("/incidents/:id/trajectory", async (req) =>
    agent().trajectory(req.params.id),
  );

  app.post<{ Params: { id: string } }>("/incidents/:id/agent/takeover", async (req) => {
    const input = parse(TakeoverRequest, req.body ?? {}, "body");
    const incident = await agent().takeOver(req.params.id, actorOf(req), input.rationale);
    return { run: incident.agent };
  });

  app.post<{ Params: { id: string } }>("/incidents/:id/autonomy", async (req) => {
    const input = parse(AutonomyRequest, req.body ?? {}, "body");
    return agent().setAutonomy(req.params.id, input.level, actorOf(req), input.rationale);
  });

  app.get("/agent/controls", async () => agent().controls());

  app.post("/agent/kill-switch", async (req) => {
    const input = parse(KillSwitchRequest, req.body ?? {}, "body");
    return agent().setKillSwitch(input.on, actorOf(req), input.rationale);
  });

  // ---------------------------------------------------------------- CP5 (R8, R9, R10, R14)
  const advanced = () => {
    if (!deps.advanced) throw new ApiError(503, "advanced_unavailable", "advanced analysis is not wired");
    return deps.advanced;
  };

  app.get("/advanced", async () => ({ cases: await advanced().list() }));

  /** Classification (flags × reporter), ranked candidates, correlation, storm grouping, route SLOs. */
  app.get<{ Params: { id: string } }>("/advanced/:id/analysis", async (req) =>
    advanced().analysis(req.params.id),
  );

  /** Runs the exact evidence query the analysis cited (the evidence link target). */
  app.get<{ Params: { id: string } }>("/advanced/:id/query", async (req) => {
    const p = parse(EvidenceQueryParams, req.query, "query");
    return advanced().query(req.params.id, p.lang, p.q);
  });

  app.post<{ Params: { id: string } }>("/advanced/:id/feedback", async (req, reply) => {
    const input = parse(FeedbackRequest, req.body ?? {}, "body");
    const f = await advanced().recordFeedback(
      req.params.id,
      { verdict: input.verdict, note: input.note, ...(input.change_id && { changeId: input.change_id }) },
      actorOf(req),
    );
    return reply.status(201).send({ feedback: f });
  });

  app.get<{ Params: { id: string } }>("/advanced/:id/pir", async (req, reply) =>
    reply.type("text/markdown; charset=utf-8").send(await advanced().pir(req.params.id)),
  );

  app.get("/calibration", async () => advanced().calibration());

  app.get("/observe/slo", async (req) => {
    const p = parse(BudgetingMethodParam, req.query, "query");
    return advanced().observe(p.method);
  });

  app.get("/observe/slo/export", async (req, reply) => {
    const p = parse(ExportParams, req.query, "query");
    return reply.type("text/yaml; charset=utf-8").send(await advanced().export(p.format, p.method));
  });

  if (platformCtx) registerPlatformRoutes(app, platformCtx);
  return app;
}
