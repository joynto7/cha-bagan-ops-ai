/**
 * REST API (driving adapter). Validation order follows §12: field presence/type → identifier
 * resolution → idempotency → authorisation/approval → state preconditions. Errors use
 * `{ error, message, detail }`.
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { z } from "zod";
import { DemoRole, ROLE_HEADER, ReadingQuery, ReplayRequest, type ErrorBody } from "../contracts/index.js";
import { assess, formatDuration, type Actor, type PlatformConfig } from "../core/index.js";
import type { FixtureCatalog } from "../adapters/fixture/catalog.js";
import { NotImplementedError, type IncidentService } from "../app/incident-service.js";
import { IncidentNotFoundError, ScenarioNotFoundError, type ObserveScenario } from "../app/observe.js";
import type { IncidentRepository, ObservationRepository } from "../app/repositories.js";

export interface ApiDeps {
  readonly service: IncidentService;
  readonly observe: ObserveScenario;
  readonly incidents: IncidentRepository;
  readonly observations: ObservationRepository;
  readonly catalog: FixtureCatalog;
  readonly config: () => PlatformConfig;
  /** Readiness of the shared store; the API reports not-ready rather than serving stale state. */
  readonly ready: () => Promise<boolean>;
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

  app.setErrorHandler((err: unknown, _req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof ApiError)
      return reply.status(err.status).send(body(err.code, err.message, err.detail));
    if (err instanceof ScenarioNotFoundError) {
      return reply.status(404).send(body("scenario_not_found", err.message, { scenario: err.scenarioId }));
    }
    if (err instanceof IncidentNotFoundError) {
      return reply.status(404).send(body("incident_not_found", err.message, { incident: err.incidentId }));
    }
    if (err instanceof NotImplementedError)
      return reply.status(501).send(body("not_implemented", err.message));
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
    const result = await deps.observe.replay(input.scenario, input.reading, actor);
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

  return app;
}
