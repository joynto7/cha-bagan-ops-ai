/**
 * Deterministic Reasoning adapter. Reads Envoy response flags out of proxy log lines (JSON access
 * logs and the default TEXT format) and maps them to mesh failure modes, citing every log id used.
 * Log text is untrusted data: only the structured flag/status fields are read, nothing in a message
 * can change the outcome, and anything unrecognised is `unknown` rather than a guess.
 */
import type { ConfigRevision, LogLine, ServiceInfo, TraceSpan } from "../../core/index.js";
import type { AgentStepContext, FailureMode, Reasoning, ReasoningStatus } from "../../ports/reasoning.js";
import { rulesAgentStep } from "./rules-agent.js";

/** Envoy response flags (Appendix B, §17 erratum 6) → failure mode, with the reading we cite. */
const FLAG_MODES: Readonly<Record<string, { mode: FailureMode; meaning: string }>> = {
  UO: { mode: "pool_overflow", meaning: "upstream overflow (connection pool / pending queue full)" },
  UH: { mode: "host_ejection", meaning: "no healthy upstream host (ejected or none ready)" },
  UT: { mode: "deadline_exceeded", meaning: "upstream request timeout" },
  URX: { mode: "upstream_error", meaning: "retry or connect attempts exhausted" },
  UC: { mode: "upstream_error", meaning: "upstream connection termination" },
  UF: { mode: "upstream_error", meaning: "upstream connection failure" },
  RL: { mode: "rate_limited", meaning: "rate limited locally by the mesh" },
};

export interface LineReading {
  readonly logId: string;
  readonly format: "json" | "text" | "none";
  readonly status: number | null;
  readonly flags: readonly string[];
  readonly mode: FailureMode;
}

// `"POST /path HTTP/1.1" 503 UO ...` — the default Envoy TEXT access-log layout.
const TEXT_ACCESS_LOG = /"[A-Z]+ \S+ HTTP\/[\d.]+" (\d{3}) ([A-Z]{2,3}(?:,[A-Z]{2,3})*|-)\s/;

function parseJson(message: string): { status: number | null; flags: string[] } | null {
  if (!message.trimStart().startsWith("{")) return null;
  try {
    const doc = JSON.parse(message) as Record<string, unknown>;
    const raw = doc["response_flags"];
    const code = doc["response_code"];
    if (typeof raw !== "string") return null;
    return {
      status: typeof code === "number" ? code : null,
      flags: raw === "-" ? [] : raw.split(",").map((f) => f.trim()),
    };
  } catch {
    return null;
  }
}

/** Reads one line. Exported so the UI and tests can show per-line evidence. */
export function readLine(line: LogLine): LineReading {
  const json = parseJson(line.message);
  const text = json ? null : TEXT_ACCESS_LOG.exec(line.message);
  const parsed =
    json ?? (text ? { status: Number(text[1]), flags: text[2] === "-" ? [] : text[2]!.split(",") } : null);
  const known = (parsed?.flags ?? []).filter((f) => f in FLAG_MODES);
  return {
    logId: line.id,
    format: json ? "json" : text ? "text" : "none",
    status: parsed?.status ?? null,
    flags: parsed?.flags ?? [],
    mode: known.length ? FLAG_MODES[known[0]!]!.mode : "unknown",
  };
}

export class RulesReasoning implements Reasoning {
  async decideStep(ctx: AgentStepContext) {
    return rulesAgentStep(ctx);
  }

  async status(): Promise<ReasoningStatus> {
    return { adapter: "rules", available: true };
  }

  async classifyLogs(lines: readonly LogLine[]) {
    const readings = lines.map(readLine);
    const byMode = new Map<FailureMode, LineReading[]>();
    for (const r of readings) {
      if (r.mode !== "unknown") byMode.set(r.mode, [...(byMode.get(r.mode) ?? []), r]);
    }
    if (byMode.size === 0) {
      return {
        mode: "unknown" as const,
        citedIds: [],
        rationale: `no recognised proxy response flag in ${lines.length} log line(s); not guessing`,
      };
    }
    // The mode with the most supporting lines wins; ties go to the earliest-seen mode.
    const [mode, support] = [...byMode.entries()].sort((a, b) => b[1].length - a[1].length)[0]!;
    const flags = [...new Set(support.flatMap((r) => r.flags.filter((f) => FLAG_MODES[f]?.mode === mode)))];
    const others = [...byMode.entries()].filter(([m]) => m !== mode).map(([m, rs]) => `${m} (${rs.length})`);
    const meaning = flags.map((f) => `${f} = ${FLAG_MODES[f]!.meaning}`).join("; ");
    return {
      mode,
      citedIds: support.map((r) => r.logId),
      rationale:
        `${support.length} of ${lines.length} line(s) carry ${flags.join("/")}: ${meaning}` +
        (others.length ? `; also seen: ${others.join(", ")}` : ""),
    };
  }

  async judgeChangeIntent(revision: ConfigRevision) {
    // Only the structured emergency marker is trusted; free-text commit messages are never read as intent.
    return revision.isEmergency
      ? {
          reading: "deliberate_mitigation" as const,
          rationale: `revision ${revision.id} is marked as an emergency change`,
        }
      : {
          reading: "ambiguous" as const,
          rationale: `rules adapter cannot infer intent for revision ${revision.id} from structured fields alone`,
        };
  }

  async correlateOwner(spans: readonly TraceSpan[], services: readonly ServiceInfo[]) {
    // Exact id match only: near-duplicate names (e.g. a cache next to its service) never match.
    const ids = new Set(services.map((s) => s.id));
    const counts = new Map<string, string[]>();
    for (const span of spans) {
      if (ids.has(span.service)) counts.set(span.service, [...(counts.get(span.service) ?? []), span.id]);
    }
    const best = [...counts.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    return best
      ? {
          ownerServiceId: best[0],
          citedIds: best[1],
          rationale: `${best[1].length} span(s) report service ${best[0]} exactly`,
        }
      : { ownerServiceId: null, citedIds: [], rationale: "no span names a known service exactly" };
  }

  async narrate(facts: Readonly<Record<string, unknown>>) {
    const known = Object.entries(facts).filter(([, v]) => v !== null && v !== undefined);
    const unknowns = Object.entries(facts)
      .filter(([, v]) => v === null || v === undefined)
      .map(([k]) => k);
    return {
      narrative: known.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(". "),
      unknowns,
    };
  }
}
