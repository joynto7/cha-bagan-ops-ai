/**
 * Config adapter for config/autofix.yaml: parse, validate (every error names its field path) and
 * translate into the domain's AutofixConfig plus the adapter settings (sandbox, repository, sources).
 * Hand-written checks keep this feature free of new dependencies.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { parseDuration } from "../../core/duration.js";
import type { AutofixConfig, AutonomyLevel, TriageRule } from "../../core/autofix/index.js";

export class AutofixConfigError extends Error {}

export interface SandboxSettings {
  readonly timeoutMs: number;
  readonly setup: string | null;
  readonly linkNodeModules: boolean;
  readonly build: string | null;
  readonly test: string;
  readonly repro: string;
  readonly wrapper: string | null;
  readonly envPassthrough: readonly string[];
}

export interface AutofixSettings {
  readonly domain: AutofixConfig;
  readonly sandbox: SandboxSettings;
  readonly repository: { readonly path: string; readonly targetBranch: string };
  readonly changeRequests: {
    readonly adapter: "local-git" | "github";
    readonly branchPrefix: string;
    readonly author: string;
  };
  readonly errorSource: {
    readonly adapter: "jsonl" | "loki";
    readonly jsonlPath: string;
    readonly format: "pino" | "generic" | "sentry";
    readonly loki: { readonly url: string; readonly query: string; readonly limit: number };
    readonly pollIntervalMs: number;
  };
  readonly patcher: {
    readonly enabled: boolean;
    readonly provider: "local" | "claude";
    readonly baseUrl: string | null;
    readonly model: string;
    readonly timeoutMs: number;
    readonly maxTokens: number;
  };
  /** Remediation agent (investigate → fix → verify → review → regression test). Off by default. */
  readonly agent: {
    readonly enabled: boolean;
    readonly provider: "local" | "claude";
    readonly baseUrl: string | null;
    readonly model: string;
    /** Second model for the independent review; null = same model in a fresh conversation. */
    readonly reviewerModel: string | null;
    readonly effort: "low" | "medium" | "high" | "xhigh" | "max";
    readonly think: boolean;
    /** Let the reviewer think (local models): slower, but a small model judges much better. */
    readonly reviewerThink: boolean;
    readonly timeoutMs: number;
    readonly maxTokens: number;
    readonly maxSteps: number;
    readonly maxAttempts: number;
    readonly maxEdits: number;
    readonly review: boolean;
    readonly regressionTest: boolean;
    readonly maxTestLines: number;
  };
}

type Obj = Record<string, unknown>;

class Reader {
  constructor(
    private readonly root: Obj,
    private readonly path: string,
  ) {}
  private fail(key: string, expected: string): never {
    throw new AutofixConfigError(`${this.path ? `${this.path}.` : ""}${key}: expected ${expected}`);
  }
  obj(key: string): Reader {
    const v = this.root[key];
    if (v === null || typeof v !== "object" || Array.isArray(v)) this.fail(key, "a mapping");
    return new Reader(v as Obj, this.path ? `${this.path}.${key}` : key);
  }
  optObj(key: string): Reader {
    return this.root[key] === undefined
      ? new Reader({}, this.path ? `${this.path}.${key}` : key)
      : this.obj(key);
  }
  str(key: string, fallback?: string): string {
    const v = this.root[key] ?? fallback;
    if (typeof v !== "string" || v.length === 0) this.fail(key, "a non-empty string");
    return v;
  }
  nullableStr(key: string): string | null {
    const v = this.root[key];
    if (v === null || v === undefined) return null;
    if (typeof v !== "string") this.fail(key, "a string or null");
    return v;
  }
  bool(key: string, fallback?: boolean): boolean {
    const v = this.root[key] ?? fallback;
    if (typeof v !== "boolean") this.fail(key, "true or false");
    return v;
  }
  num(key: string, opts: { min?: number; max?: number; int?: boolean } = {}, fallback?: number): number {
    const v = this.root[key] ?? fallback;
    if (typeof v !== "number" || !Number.isFinite(v)) this.fail(key, "a number");
    if (opts.int && !Number.isInteger(v)) this.fail(key, "an integer");
    if (opts.min !== undefined && v < opts.min) this.fail(key, `>= ${opts.min}`);
    if (opts.max !== undefined && v > opts.max) this.fail(key, `<= ${opts.max}`);
    return v;
  }
  duration(key: string, fallback?: string): number {
    const s = this.str(key, fallback);
    try {
      return parseDuration(s);
    } catch {
      return this.fail(key, "a duration such as 30s, 5m or 1h");
    }
  }
  strings(key: string, fallback?: string[]): string[] {
    const v = this.root[key] ?? fallback;
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) this.fail(key, "a list of strings");
    return v as string[];
  }
  regexes(key: string, fallback?: string[]): string[] {
    const list = this.strings(key, fallback);
    list.forEach((p, i) => {
      try {
        new RegExp(p);
      } catch {
        this.fail(`${key}[${i}]`, "a valid regular expression");
      }
    });
    return list;
  }
  regex(key: string, fallback?: string): string {
    const p = this.str(key, fallback);
    try {
      new RegExp(p);
    } catch {
      this.fail(key, "a valid regular expression");
    }
    return p;
  }
  oneOf<T extends string>(key: string, values: readonly T[], fallback?: T): T {
    const v = this.root[key] ?? fallback;
    if (typeof v !== "string" || !values.includes(v as T)) this.fail(key, `one of ${values.join(" | ")}`);
    return v as T;
  }
  list(key: string): Reader[] {
    const v = this.root[key] ?? [];
    if (!Array.isArray(v)) this.fail(key, "a list");
    return v.map((item, i) => {
      if (item === null || typeof item !== "object") this.fail(`${key}[${i}]`, "a mapping");
      return new Reader(item as Obj, `${this.path ? `${this.path}.` : ""}${key}[${i}]`);
    });
  }
}

const AUTONOMY: readonly AutonomyLevel[] = ["L0", "L1", "L2", "L3"];
const TRIAGE_CLASSES = ["dependency_failure", "resource_exhaustion", "configuration"] as const;

export function parseAutofixConfig(raw: unknown): AutofixSettings {
  if (raw === null || typeof raw !== "object")
    throw new AutofixConfigError("autofix config: expected a mapping");
  const r = new Reader(raw as Obj, "");
  const policy = r.obj("policy");
  const sandbox = r.obj("sandbox");
  const budget = r.obj("budget");
  const monitor = r.obj("monitor");
  const repo = r.optObj("repository");
  const cr = r.optObj("change_requests");
  const src = r.optObj("error_source");
  const loki = src.optObj("loki");
  const patcher = r.optObj("patcher");
  const agent = r.optObj("agent");
  const triageRules: TriageRule[] = r.list("triage_rules").map((t) => ({
    defectClass: t.oneOf("class", TRIAGE_CLASSES),
    handoff: t.str("handoff"),
    patterns: t.regexes("patterns"),
  }));
  const domain: AutofixConfig = {
    enabled: r.bool("enabled"),
    autonomy: r.oneOf("autonomy", AUTONOMY),
    l3Allowlist: r.strings("l3_allowlist", []),
    approverRoles: r.strings("approver_roles", ["service-owner"]),
    minEvents: r.num("min_events", { min: 1, int: true }),
    minConfidence: r.num("min_confidence", { min: 0, max: 1 }),
    samplesPerSignature: r.num("samples_per_signature", { min: 1, max: 20, int: true }, 3),
    thirdPartyPaths: r.strings("third_party_paths", []),
    triageRules,
    injectionPatterns: r.regexes("injection_patterns", []),
    policy: {
      maxFiles: policy.num("max_files", { min: 1, int: true }),
      maxChangedLines: policy.num("max_changed_lines", { min: 1, int: true }),
      protectedPaths: policy.regexes("protected_paths", []),
      testPaths: policy.regexes("test_paths", []),
      forbiddenAddedPatterns: policy.regexes("forbidden_added_patterns", []),
    },
    humanRecencySeconds: r.duration("human_recency_window", "30m"),
    botAuthorPattern: r.regex("bot_author_pattern", "\\[bot\\]"),
    budget: {
      maxCandidates: budget.num("max_candidates", { min: 1, int: true }),
      maxSandboxRuns: budget.num("max_sandbox_runs", { min: 2, int: true }),
      maxWallClockSeconds: budget.duration("max_wall_clock"),
    },
    monitor: {
      windowSeconds: monitor.duration("window"),
      maxEventsAfterFix: monitor.num("max_events_after_fix", { min: 0, int: true }),
    },
  };
  return {
    domain,
    sandbox: {
      timeoutMs: sandbox.duration("timeout", "60s") * 1000,
      setup: sandbox.nullableStr("setup"),
      linkNodeModules: sandbox.bool("link_node_modules", true),
      build: sandbox.nullableStr("build"),
      test: sandbox.str("test"),
      repro: sandbox.str("repro"),
      wrapper: sandbox.nullableStr("wrapper"),
      envPassthrough: sandbox.strings("env_passthrough", ["PATH"]),
    },
    repository: { path: repo.str("path", "."), targetBranch: repo.str("target_branch", "main") },
    changeRequests: {
      adapter: cr.oneOf("adapter", ["local-git", "github"] as const, "local-git"),
      branchPrefix: cr.str("branch_prefix", "autofix/"),
      author: cr.str("author", "chabagan-autofix[bot] <autofix-bot@chabagan.invalid>"),
    },
    errorSource: {
      adapter: src.oneOf("adapter", ["jsonl", "loki"] as const, "jsonl"),
      jsonlPath: src.str("jsonl_path", ".data/autofix/errors.jsonl"),
      format: src.oneOf("format", ["pino", "generic", "sentry"] as const, "pino"),
      loki: {
        url: loki.str("url", "http://127.0.0.1:3100"),
        query: loki.str("query", '{service=~".+"}'),
        limit: loki.num("limit", { min: 1, int: true }, 500),
      },
      pollIntervalMs: src.duration("poll_interval", "30s") * 1000,
    },
    patcher: {
      enabled: patcher.bool("enabled", false),
      provider: patcher.oneOf("provider", ["local", "claude"] as const, "local"),
      baseUrl: patcher.nullableStr("base_url"),
      model: patcher.str("model", "qwen3.5:4b"),
      timeoutMs: patcher.duration("timeout", "60s") * 1000,
      maxTokens: patcher.num("max_tokens", { min: 100, int: true }, 2000),
    },
    agent: {
      enabled: agent.bool("enabled", false),
      provider: agent.oneOf("provider", ["local", "claude"] as const, "local"),
      baseUrl: agent.nullableStr("base_url"),
      model: agent.str("model", "qwen3.5:4b"),
      reviewerModel: agent.nullableStr("reviewer_model"),
      effort: agent.oneOf("effort", ["low", "medium", "high", "xhigh", "max"] as const, "high"),
      think: agent.bool("think", false),
      reviewerThink: agent.bool("reviewer_think", true),
      timeoutMs: agent.duration("timeout", "180s") * 1000,
      maxTokens: agent.num("max_tokens", { min: 256, int: true }, 16000),
      maxSteps: agent.num("max_steps", { min: 1, max: 40, int: true }, 10),
      maxAttempts: agent.num("max_attempts", { min: 1, max: 10, int: true }, 3),
      maxEdits: agent.num("max_edits", { min: 1, max: 10, int: true }, 3),
      review: agent.bool("review", true),
      regressionTest: agent.bool("regression_test", true),
      maxTestLines: agent.num("max_test_lines", { min: 5, max: 400, int: true }, 60),
    },
  };
}

export function loadAutofixConfig(
  path = process.env["AUTOFIX_CONFIG"] ?? "config/autofix.yaml",
): AutofixSettings {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new AutofixConfigError(`cannot read ${path}: ${(err as Error).message}`);
  }
  return parseAutofixConfig(parse(text));
}

/** Same settings with domain overrides (the simulator and tests change autonomy per scenario). */
export function withDomain(settings: AutofixSettings, patch: Partial<AutofixConfig>): AutofixSettings {
  return { ...settings, domain: { ...settings.domain, ...patch } };
}
