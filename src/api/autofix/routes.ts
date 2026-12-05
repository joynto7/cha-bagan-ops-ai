/**
 * AutoFix HTTP API (driving adapter) on node:http — no framework, so it runs beside the Fastify API
 * without touching it. Validation order follows the main API (§12): body shape → identifier resolution
 * → authorisation → state preconditions. Errors use `{ error, message, detail }`.
 *
 *   GET  /autofix                      operator console (HTML)
 *   GET  /autofix/health               liveness
 *   GET  /autofix/config               effective, non-secret settings
 *   POST /autofix/events               { format: generic|pino|sentry, events: [...] }  (webhook ingest)
 *   POST /autofix/poll                 { minutes?: number }  pull from the configured error source
 *   GET  /autofix/signatures           grouped errors + triage
 *   POST /autofix/runs                 { fingerprint }  analyse (idempotent per fingerprint@revision)
 *   GET  /autofix/runs                 list;  GET /autofix/runs/:id  one run with its history
 *   POST /autofix/runs/:id/approve     { note }   merge the change request (approver roles only)
 *   POST /autofix/runs/:id/reject      { reason }
 *   POST /autofix/runs/:id/propose     { note }   promote a suggestion to a change request
 *   POST /autofix/runs/:id/monitor     check the post-fix window now
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { ingest, type EventFormat } from "../../adapters/autofix/error-events.js";
import {
  AutofixForbiddenError,
  AutofixNotFoundError,
  AutofixStateError,
  type AutofixService,
} from "../../app/autofix/autofix-service.js";
import { InvalidAutofixTransitionError, type Actor } from "../../core/autofix/index.js";
import type { ActorRole } from "../../core/index.js";
import type { AutofixSettings } from "../../adapters/autofix/config.js";
import type { ErrorSource } from "../../ports/autofix.js";
import { CONSOLE_HTML } from "./console.js";

/** Mirrors DEMO_ROLES in src/contracts (no real auth; agent/system are never accepted from a client). */
export const AUTOFIX_ROLES = [
  "on-call-sre",
  "platform-engineer",
  "service-owner",
  "engineering-manager",
] as const;
export const ROLE_HEADER = "x-demo-role";
const MAX_BODY = 1024 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface AutofixApiDeps {
  readonly service: AutofixService;
  readonly source: ErrorSource;
  readonly settings: () => AutofixSettings;
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
  const text = type === "application/json" ? JSON.stringify(body) : String(body);
  res.writeHead(status, {
    "content-type": `${type}; charset=utf-8`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "payload_too_large", `body exceeds ${MAX_BODY} bytes`);
    chunks.push(c as Buffer);
  }
  if (size === 0) return {};
  let v: unknown;
  try {
    v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_request", "body is not valid JSON");
  }
  if (v === null || typeof v !== "object" || Array.isArray(v))
    throw new HttpError(400, "invalid_request", "body must be a JSON object");
  return v as Record<string, unknown>;
}

export function actorOf(req: IncomingMessage): Actor {
  const raw = req.headers[ROLE_HEADER];
  const role = (Array.isArray(raw) ? raw[0] : raw) ?? "on-call-sre";
  if (role === "agent" || role === "system")
    throw new HttpError(403, "forbidden_role", `${role} cannot be claimed by a client`, {
      header: ROLE_HEADER,
    });
  if (!(AUTOFIX_ROLES as readonly string[]).includes(role))
    throw new HttpError(
      400,
      "invalid_request",
      `${ROLE_HEADER}: expected one of ${AUTOFIX_ROLES.join(", ")}`,
      { field: ROLE_HEADER },
    );
  return { id: `demo-${role}`, role: role as ActorRole };
}

const optString = (body: Record<string, unknown>, key: string, max = 2000): string => {
  const v = body[key];
  if (v === undefined || v === null) return "";
  if (typeof v !== "string")
    throw new HttpError(400, "invalid_request", `${key}: expected a string`, { field: key });
  if (v.length > max)
    throw new HttpError(400, "invalid_request", `${key}: at most ${max} characters`, { field: key });
  return v;
};

function mapError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof AutofixNotFoundError) return new HttpError(404, "not_found", err.message);
  if (err instanceof AutofixForbiddenError) return new HttpError(403, "forbidden", err.message);
  if (err instanceof AutofixStateError || err instanceof InvalidAutofixTransitionError)
    return new HttpError(409, "invalid_state", err.message);
  return new HttpError(500, "internal_error", "unexpected error", {
    reason: (err as Error)?.message ?? String(err),
  });
}

export function autofixHandler(deps: AutofixApiDeps) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const method = req.method ?? "GET";
      if (method === "GET" && (path === "/autofix" || path === "/"))
        return send(res, 200, CONSOLE_HTML, "text/html");
      if (method === "GET" && path === "/autofix/health") return send(res, 200, { status: "ok" });
      if (method === "GET" && path === "/autofix/config") {
        const s = deps.settings();
        return send(res, 200, {
          enabled: s.domain.enabled,
          autonomy: s.domain.autonomy,
          l3Allowlist: s.domain.l3Allowlist,
          approverRoles: s.domain.approverRoles,
          minEvents: s.domain.minEvents,
          policy: s.domain.policy,
          sandbox: {
            test: s.sandbox.test,
            build: s.sandbox.build,
            repro: s.sandbox.repro,
            isolated: s.sandbox.wrapper !== null,
          },
          changeRequests: s.changeRequests.adapter,
          errorSource: { adapter: s.errorSource.adapter, name: deps.source.name },
          patcher: s.patcher.enabled ? `${s.patcher.provider}:${s.patcher.model}` : "off",
          agent: s.agent.enabled ? `${s.agent.provider}:${s.agent.model}` : "off",
        });
      }
      if (method === "GET" && path === "/autofix/signatures")
        return send(res, 200, { signatures: await deps.service.signatures() });
      if (method === "GET" && path === "/autofix/runs") {
        const runs = await deps.service.list();
        return send(res, 200, {
          runs: runs.map((r) => ({
            id: r.id,
            status: r.status,
            service: r.service,
            errorType: r.signature.errorType,
            count: r.signature.count,
            outcome: r.decision?.outcome ?? null,
            code: r.decision?.code ?? null,
            updatedAt: r.updatedAt,
          })),
        });
      }
      const runMatch = /^\/autofix\/runs\/([\w-]{1,64})(?:\/(approve|reject|propose|monitor))?$/.exec(path);
      if (method === "GET" && runMatch && !runMatch[2])
        return send(res, 200, await deps.service.get(runMatch[1]!));

      if (method !== "POST")
        throw new HttpError(404, "not_found", `${method} ${path} is not an AutoFix route`);
      const body = await readJson(req); // 1. shape
      const actor = actorOf(req);
      if (path === "/autofix/events") {
        const format = body["format"] ?? "generic";
        if (format !== "generic" && format !== "pino" && format !== "sentry")
          throw new HttpError(400, "invalid_request", "format: expected generic | pino | sentry", {
            field: "format",
          });
        const items = body["events"];
        if (!Array.isArray(items) || items.length === 0 || items.length > 1000)
          throw new HttpError(400, "invalid_request", "events: expected 1..1000 items", { field: "events" });
        const r = ingest(format as EventFormat, items);
        const { added } = await deps.service.ingest(r.events);
        return send(res, 202, { accepted: r.events.length, added, skipped: r.skipped, rejected: r.rejected });
      }
      if (path === "/autofix/poll") {
        const minutes = body["minutes"] ?? 60;
        if (typeof minutes !== "number" || minutes <= 0 || minutes > 7 * 24 * 60)
          throw new HttpError(400, "invalid_request", "minutes: expected 0 < minutes ≤ 10080", {
            field: "minutes",
          });
        const now = new Date();
        return send(
          res,
          200,
          await deps.service.poll(
            deps.source,
            new Date(now.getTime() - minutes * 60_000),
            new Date(now.getTime() + 60_000),
          ),
        );
      }
      if (path === "/autofix/runs") {
        const fp = body["fingerprint"];
        if (typeof fp !== "string" || !/^[0-9a-f]{16}$/.test(fp))
          throw new HttpError(400, "invalid_request", "fingerprint: expected 16 hex characters", {
            field: "fingerprint",
          });
        const { run, replayed } = await deps.service.analyze(fp, actor);
        return send(res, replayed ? 200 : 201, { replayed, run });
      }
      if (runMatch && runMatch[2]) {
        const id = runMatch[1]!;
        await deps.service.get(id); // 2. identifier resolution before authorisation and state
        if (runMatch[2] === "approve")
          return send(res, 200, await deps.service.approve(id, actor, optString(body, "note")));
        if (runMatch[2] === "reject")
          return send(res, 200, await deps.service.reject(id, actor, optString(body, "reason")));
        if (runMatch[2] === "propose")
          return send(res, 200, await deps.service.propose(id, actor, optString(body, "note")));
        return send(res, 200, await deps.service.monitor(id, actor));
      }
      throw new HttpError(404, "not_found", `POST ${path} is not an AutoFix route`);
    } catch (err) {
      const e = mapError(err);
      send(res, e.status, { error: e.code, message: e.message, detail: e.detail });
    }
  };
}
