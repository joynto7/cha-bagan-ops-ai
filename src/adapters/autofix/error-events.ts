/**
 * Error-event Anti-Corruption Layer. Vendor formats are validated and translated HERE only:
 *   generic  — our own JSON shape (webhook / API)
 *   pino     — Node structured logs (`{"level":50,"err":{type,message,stack},...}`), also bunyan-like
 *   sentry   — Sentry/GlitchTip event or webhook payload (exception.values[].stacktrace.frames)
 *   incident — a LogLine of the existing incident pipeline whose message carries a stack
 * Anything that does not validate is rejected with a reason, never repaired or guessed.
 * Sources: JSON-lines file (log shipper output), Loki (query_range), in-memory.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { ErrorEvent } from "../../core/autofix/index.js";
import type { LogLine } from "../../core/index.js";
import type { ErrorSource } from "../../ports/autofix.js";

export type EventFormat = "generic" | "pino" | "sentry";

export class EventValidationError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Caps untrusted text so one giant log line cannot exhaust memory or a model's context. */
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…[truncated]` : s);

function isoTime(v: unknown): string | null {
  const n = num(v);
  if (n !== null) return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  const s = str(v);
  if (s && !Number.isNaN(Date.parse(s))) return new Date(s).toISOString();
  return null;
}

/** Stable id for an event without one: the same log line ingested twice is the same event. */
function derivedId(parts: readonly unknown[]): string {
  return `ERR-${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16)}`;
}

const SECRET_KEYS =
  /^(pan|cvv|cvc|otp|pin|ssn|nid)$|pass(word|wd)|secret|token|authorization|cookie|api[-_]?key|card[-_]?(number|no)/i;

/** Drops secret-looking fields from the replay input; inputs are data for the replay harness only. */
export function sanitizeInput(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth]";
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizeInput(v, depth + 1));
  if (isObj(value))
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 100)
        .map(([k, v]) => [k, SECRET_KEYS.test(k) ? "[redacted]" : sanitizeInput(v, depth + 1)]),
    );
  if (typeof value === "string") return cap(value, 2000);
  return value;
}

function build(e: {
  id: string | null;
  timestamp: string | null;
  service: string | null;
  release: string | null;
  environment: string | null;
  errorType: string | null;
  message: string | null;
  stack: string | null;
  route: string | null;
  status: number | null;
  traceId: string | null;
  input: unknown;
  logMessage: string | null;
}): ErrorEvent {
  if (!e.timestamp) throw new EventValidationError("timestamp missing or not a date");
  if (!e.service) throw new EventValidationError("service missing");
  if (!e.stack && !e.message) throw new EventValidationError("neither a stack nor a message");
  const stack = cap(e.stack ?? `${e.errorType ?? "Error"}: ${e.message}`, 20_000);
  const errorType = cap(e.errorType ?? /^([\w$.]+?(?:Error|Exception))\b/.exec(stack)?.[1] ?? "Error", 120);
  const message = cap(e.message ?? stack.split("\n")[0]!.replace(/^[\w$.]+:\s?/, ""), 2000);
  return {
    id: e.id ?? derivedId([e.timestamp, e.service, e.traceId, stack.slice(0, 500), e.route]),
    timestamp: e.timestamp,
    service: cap(e.service, 120),
    release: e.release ? cap(e.release, 120) : null,
    environment: e.environment ?? "production",
    errorType,
    message,
    stack,
    route: e.route ? cap(e.route, 300) : null,
    status: e.status !== null && e.status >= 100 && e.status < 600 ? Math.trunc(e.status) : null,
    traceId: e.traceId ? cap(e.traceId, 64) : null,
    input: e.input === undefined ? null : sanitizeInput(e.input),
    logMessage: e.logMessage ? cap(e.logMessage, 2000) : null,
  };
}

export function parseGenericEvent(v: unknown): ErrorEvent {
  if (!isObj(v)) throw new EventValidationError("event must be an object");
  return build({
    id: str(v["id"]),
    timestamp: isoTime(v["timestamp"]),
    service: str(v["service"]),
    release: str(v["release"]),
    environment: str(v["environment"]),
    errorType: str(v["errorType"]),
    message: str(v["message"]),
    stack: str(v["stack"]),
    route: str(v["route"]),
    status: num(v["status"]),
    traceId: str(v["traceId"]),
    input: v["input"],
    logMessage: str(v["logMessage"]),
  });
}

/** pino / bunyan: numeric level ≥ 50 (error, fatal) or level "error"/"fatal". */
export function parsePinoLine(line: string | Obj): ErrorEvent | null {
  let v: unknown = line;
  if (typeof line === "string") {
    try {
      v = JSON.parse(line);
    } catch {
      throw new EventValidationError("log line is not JSON");
    }
  }
  if (!isObj(v)) throw new EventValidationError("log line must be a JSON object");
  const level = v["level"];
  const isError = (typeof level === "number" && level >= 50) || level === "error" || level === "fatal";
  const err = isObj(v["err"]) ? v["err"] : isObj(v["error"]) ? v["error"] : null;
  if (!isError || !err) return null; // not an error record: skipped, not rejected
  const req = isObj(v["req"]) ? v["req"] : null;
  return build({
    id: str(v["id"]) ?? str(v["eventId"]),
    timestamp: isoTime(v["time"] ?? v["timestamp"]),
    service: str(v["service"]) ?? str(v["name"]),
    release: str(v["release"]) ?? str(v["version"]) ?? str(v["git_sha"]),
    environment: str(v["env"]) ?? str(v["environment"]),
    errorType: str(err["type"]) ?? str(err["name"]),
    message: str(err["message"]),
    stack: str(err["stack"]),
    route: str(v["route"]) ?? (req ? str(req["url"]) : null),
    status:
      num(v["status"]) ?? num(v["statusCode"]) ?? (isObj(v["res"]) ? num(v["res"]["statusCode"]) : null),
    traceId: str(v["traceId"]) ?? str(v["trace_id"]),
    input: v["input"] ?? (req ? req["body"] : null),
    logMessage: str(v["msg"]),
  });
}

/** Sentry event (or the `data.event` of a Sentry webhook). Frames are rebuilt into a V8/Python stack. */
export function parseSentryEvent(payload: unknown): ErrorEvent {
  const root =
    isObj(payload) && isObj(payload["data"]) && isObj(payload["data"]["event"])
      ? payload["data"]["event"]
      : payload;
  if (!isObj(root)) throw new EventValidationError("sentry payload must be an object");
  const values =
    isObj(root["exception"]) && Array.isArray(root["exception"]["values"]) ? root["exception"]["values"] : [];
  const ex = values.filter(isObj).pop(); // Sentry lists the outermost exception last
  if (!ex) throw new EventValidationError("sentry event has no exception");
  const frames =
    isObj(ex["stacktrace"]) && Array.isArray(ex["stacktrace"]["frames"])
      ? ex["stacktrace"]["frames"].filter(isObj)
      : [];
  const python = str(root["platform"]) === "python";
  const type = str(ex["type"]) ?? "Error";
  const value = str(ex["value"]) ?? "";
  // Sentry frames are oldest first.
  const lines = frames
    .slice()
    .reverse()
    .map((f) => {
      const file = str(f["abs_path"]) ?? str(f["filename"]) ?? "<unknown>";
      const fn = str(f["function"]);
      const ln = num(f["lineno"]);
      const col = num(f["colno"]);
      return python
        ? `  File "${file}", line ${ln ?? 0}, in ${fn ?? "<module>"}`
        : `    at ${fn ? `${fn} (` : ""}${file}:${ln ?? 0}:${col ?? 0}${fn ? ")" : ""}`;
    });
  const stack = python
    ? ["Traceback (most recent call last):", ...lines.reverse(), `${type}: ${value}`].join("\n")
    : [`${type}: ${value}`, ...lines].join("\n");
  const tags: Obj = Array.isArray(root["tags"])
    ? Object.fromEntries((root["tags"] as unknown[]).filter(Array.isArray).map((t) => [String(t[0]), t[1]]))
    : isObj(root["tags"])
      ? root["tags"]
      : {};
  const request = isObj(root["request"]) ? root["request"] : null;
  const contexts = isObj(root["contexts"]) ? root["contexts"] : {};
  const trace = isObj(contexts["trace"]) ? contexts["trace"] : {};
  return build({
    id: str(root["event_id"]),
    timestamp: isoTime(root["timestamp"] ?? root["datetime"]),
    service: str(tags["service"]) ?? str(root["server_name"]) ?? str(root["project"]),
    release: str(root["release"]),
    environment: str(root["environment"]),
    errorType: type,
    message: value,
    stack,
    route: str(root["transaction"]) ?? (request ? str(request["url"]) : null),
    status:
      num(tags["http.status_code"]) ??
      (typeof tags["http.status_code"] === "string" ? Number(tags["http.status_code"]) : null),
    traceId: str(trace["trace_id"]),
    input: request ? request["data"] : null,
    logMessage: isObj(root["logentry"]) ? str(root["logentry"]["formatted"]) : null,
  });
}

export function parseEvent(format: EventFormat, v: unknown): ErrorEvent | null {
  if (format === "pino") return parsePinoLine(isObj(v) ? v : String(v));
  if (format === "sentry") return parseSentryEvent(v);
  return parseGenericEvent(v);
}

/**
 * Bridge from the incident pipeline: a LogLine whose message carries a stack trace becomes an error
 * event, so an incident attributed to an application error can be handed to AutoFix.
 */
export function fromIncidentLog(line: LogLine, release: string | null = null): ErrorEvent | null {
  if (line.level !== "error" || !/\n\s+(at |File ")/.test(line.message)) return null;
  return build({
    id: `ERR-${line.id}`,
    timestamp: line.timestamp,
    service: line.service,
    release,
    environment: null,
    errorType: null,
    message: null,
    stack: line.message,
    route: null,
    status: null,
    traceId: line.traceId,
    input: null,
    logMessage: null,
  });
}

export interface IngestResult {
  readonly events: ErrorEvent[];
  readonly skipped: number;
  readonly rejected: { readonly index: number; readonly reason: string }[];
}

export function ingest(format: EventFormat, items: readonly unknown[]): IngestResult {
  const events: ErrorEvent[] = [];
  const rejected: { index: number; reason: string }[] = [];
  let skipped = 0;
  items.forEach((item, index) => {
    try {
      const e = parseEvent(format, item);
      if (e) events.push(e);
      else skipped++;
    } catch (err) {
      rejected.push({ index, reason: (err as Error).message });
    }
  });
  return { events, skipped, rejected };
}

// ---------------------------------------------------------------------------------------------------

export class InMemoryErrorSource implements ErrorSource {
  readonly name = "memory";
  private readonly events: ErrorEvent[] = [];
  push(...events: ErrorEvent[]) {
    this.events.push(...events);
  }
  async fetch(since: Date, until: Date) {
    return this.events.filter((e) => {
      const t = Date.parse(e.timestamp);
      return t >= since.getTime() && t < until.getTime();
    });
  }
}

/** A JSON-lines file written by a log shipper (Vector, Fluent Bit, promtail's file output, `kubectl logs`). */
export class JsonlErrorSource implements ErrorSource {
  readonly name: string;
  constructor(
    private readonly path: string,
    private readonly format: EventFormat,
    private readonly maxEvents = 5000,
  ) {
    this.name = `jsonl:${path}`;
  }
  async fetch(since: Date, until: Date) {
    if (!existsSync(this.path)) return [];
    const lines = readFileSync(this.path, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0);
    const out: ErrorEvent[] = [];
    for (const line of lines) {
      let e: ErrorEvent | null;
      try {
        e = this.format === "pino" ? parsePinoLine(line) : parseEvent(this.format, JSON.parse(line));
      } catch {
        continue; // malformed lines are skipped; ingest() reports them when called through the API
      }
      if (!e) continue;
      const t = Date.parse(e.timestamp);
      if (t >= since.getTime() && t < until.getTime()) out.push(e);
      if (out.length >= this.maxEvents) break;
    }
    return out;
  }
}

/** Loki `query_range` over structured (pino) error logs. Bounded by `limit` per call. */
export class LokiErrorSource implements ErrorSource {
  readonly name: string;
  constructor(
    private readonly baseUrl: string,
    private readonly query: string,
    private readonly limit: number,
    private readonly timeoutMs = 5000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.name = `loki:${baseUrl}`;
  }
  async fetch(since: Date, until: Date) {
    const url = new URL("/loki/api/v1/query_range", this.baseUrl);
    url.searchParams.set("query", this.query);
    url.searchParams.set("start", `${since.getTime()}000000`);
    url.searchParams.set("end", `${until.getTime()}000000`);
    url.searchParams.set("limit", String(this.limit));
    url.searchParams.set("direction", "forward");
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`loki answered ${res.status}`);
    const body = (await res.json()) as unknown;
    const result =
      isObj(body) && isObj(body["data"]) && Array.isArray(body["data"]["result"])
        ? body["data"]["result"]
        : [];
    const out: ErrorEvent[] = [];
    for (const stream of result.filter(isObj)) {
      const labels = isObj(stream["stream"]) ? stream["stream"] : {};
      for (const value of Array.isArray(stream["values"]) ? stream["values"] : []) {
        if (!Array.isArray(value) || typeof value[1] !== "string") continue;
        try {
          const parsed = JSON.parse(value[1]) as unknown;
          if (!isObj(parsed)) continue;
          const e = parsePinoLine({ service: labels["service"], ...parsed });
          if (e) out.push(e);
        } catch {
          continue;
        }
      }
    }
    return out;
  }
}
