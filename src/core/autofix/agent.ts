/**
 * Remediation agent — the pure half. The agent loop (src/app/autofix/remediation-agent.ts) lets a model
 * investigate with read-only tools, propose a fix, read the sandbox evidence and try again, have a second
 * model review the proven fix, and write a regression test. Everything a model answers is untrusted text:
 * this module turns it into typed actions or a reason, and never repairs an answer.
 */
import { applySearchReplace } from "./diff.js";
import type { FileEdit } from "./model.js";

export const AGENT_TOOLS = [
  "read_file",
  "list_files",
  "show_suspect_diff",
  "show_samples",
  "propose_fix",
  "give_up",
] as const;
export type AgentToolName = (typeof AGENT_TOOLS)[number];

export interface SearchReplaceEdit {
  readonly path: string;
  readonly search: string;
  readonly replace: string;
}

export type AgentAction =
  | { readonly tool: "read_file"; readonly thought: string; readonly path: string }
  | { readonly tool: "list_files"; readonly thought: string; readonly prefix: string }
  | { readonly tool: "show_suspect_diff"; readonly thought: string }
  | { readonly tool: "show_samples"; readonly thought: string }
  | {
      readonly tool: "propose_fix";
      readonly thought: string;
      readonly title: string;
      readonly rootCause: string;
      readonly rationale: string;
      readonly edits: readonly SearchReplaceEdit[];
    }
  | { readonly tool: "give_up"; readonly thought: string; readonly reason: string };

export type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

export interface AgentLimits {
  /** Model turns spent investigating and fixing (each answer counts, valid or not). */
  readonly maxSteps: number;
  /** Fixes the agent may propose; each one costs a sandbox verification. */
  readonly maxAttempts: number;
  readonly maxEdits: number;
  readonly review: boolean;
  readonly regressionTest: boolean;
  readonly maxTestLines: number;
}

export interface AgentStep {
  readonly n: number;
  readonly phase: "investigate" | "fix" | "verify" | "review" | "regression_test";
  readonly tool: string;
  readonly thought: string;
  readonly note: string;
  readonly ok: boolean;
}

export interface ReviewVerdict {
  readonly verdict: "approve" | "reject";
  readonly summary: string;
  readonly concerns: readonly string[];
}

export interface RegressionTestRecord {
  readonly path: string;
  readonly content: string;
  /** The suite with the new test fails on the unpatched revision, and the failure names the new file. */
  readonly failsBefore: boolean;
  /** The suite with the new test and the fix is green. */
  readonly passesAfter: boolean;
  readonly proven: boolean;
  readonly detail: string;
}

export type AgentOutcome = "fixed" | "unproven" | "gave_up" | "budget_exhausted" | "model_error";

export interface AgentTrace {
  readonly model: string;
  readonly reviewerModel: string | null;
  readonly outcome: AgentOutcome;
  readonly rootCause: string | null;
  readonly attempts: number;
  readonly steps: readonly AgentStep[];
  readonly review: ReviewVerdict | null;
  readonly regressionTest: RegressionTestRecord | null;
  readonly tokens: number;
}

/** The first JSON object in a model answer, with or without a markdown fence. */
export function extractJsonObject(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced ? fenced[1]! : text).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return start >= 0 && end > start ? body.slice(start, end + 1) : body;
}

function parseObject(text: string): Parsed<Record<string, unknown>> {
  let json: unknown;
  try {
    json = JSON.parse(extractJsonObject(text));
  } catch {
    return { ok: false, reason: "answer is not valid JSON" };
  }
  if (json === null || typeof json !== "object" || Array.isArray(json))
    return { ok: false, reason: "answer is not a JSON object" };
  return { ok: true, value: json as Record<string, unknown> };
}

const str = (o: Record<string, unknown>, key: string): string | null =>
  typeof o[key] === "string" ? (o[key] as string) : null;

/** A repository path the agent may name: relative, no `..`, no backslashes, no control characters. */
export function isPlainPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 300 &&
    !path.startsWith("/") &&
    !path.split("/").includes("..") &&
    !path.includes("\\") &&
    ![...path].some((ch) => ch.charCodeAt(0) < 0x20)
  );
}

export function parseAgentAction(text: string, limits: Pick<AgentLimits, "maxEdits">): Parsed<AgentAction> {
  const p = parseObject(text);
  if (!p.ok) return p;
  const o = p.value;
  const tool = str(o, "tool");
  const thought = (str(o, "thought") ?? "").slice(0, 600);
  if (!tool || !(AGENT_TOOLS as readonly string[]).includes(tool))
    return {
      ok: false,
      reason: `unknown tool ${JSON.stringify(o["tool"])}; use one of ${AGENT_TOOLS.join(", ")}`,
    };
  switch (tool as AgentToolName) {
    case "read_file": {
      const path = str(o, "path");
      if (!path || !isPlainPath(path))
        return { ok: false, reason: "read_file needs a plain repository path" };
      return { ok: true, value: { tool: "read_file", thought, path } };
    }
    case "list_files": {
      const prefix = str(o, "prefix") ?? "";
      if (prefix && !isPlainPath(prefix))
        return { ok: false, reason: "list_files prefix is not a plain path" };
      return { ok: true, value: { tool: "list_files", thought, prefix } };
    }
    case "show_suspect_diff":
      return { ok: true, value: { tool: "show_suspect_diff", thought } };
    case "show_samples":
      return { ok: true, value: { tool: "show_samples", thought } };
    case "give_up":
      return {
        ok: true,
        value: { tool: "give_up", thought, reason: (str(o, "reason") ?? "").slice(0, 600) },
      };
    case "propose_fix": {
      const title = str(o, "title");
      const rootCause = str(o, "root_cause") ?? str(o, "rootCause");
      const rationale = str(o, "rationale") ?? "";
      if (!title || !rootCause) return { ok: false, reason: "propose_fix needs title and root_cause" };
      if (!Array.isArray(o["edits"]) || o["edits"].length === 0)
        return { ok: false, reason: "propose_fix needs a non-empty edits array" };
      if (o["edits"].length > limits.maxEdits)
        return { ok: false, reason: `propose_fix has ${o["edits"].length} edits > ${limits.maxEdits}` };
      const edits: SearchReplaceEdit[] = [];
      for (const [i, raw] of o["edits"].entries()) {
        if (raw === null || typeof raw !== "object")
          return { ok: false, reason: `edit ${i} is not an object` };
        const e = raw as Record<string, unknown>;
        const path = str(e, "path");
        const search = str(e, "search");
        const replace = str(e, "replace");
        if (!path || search === null || replace === null)
          return { ok: false, reason: `edit ${i} needs path, search and replace strings` };
        if (!isPlainPath(path)) return { ok: false, reason: `edit ${i} path ${path} is not a plain path` };
        edits.push({ path, search, replace });
      }
      return {
        ok: true,
        value: {
          tool: "propose_fix",
          thought,
          title: title.slice(0, 120),
          rootCause: rootCause.slice(0, 1500),
          rationale: rationale.slice(0, 2000),
          edits,
        },
      };
    }
  }
}

/**
 * Applies search/replace edits to the files the agent has read. Edits to the same file compose in order;
 * a file the agent never read cannot be edited (it would be patching code it has not seen).
 */
export function applyAgentEdits(
  edits: readonly SearchReplaceEdit[],
  files: ReadonlyMap<string, string>,
): Parsed<FileEdit[]> {
  const working = new Map<string, string>();
  for (const [i, e] of edits.entries()) {
    const current = working.get(e.path) ?? files.get(e.path);
    if (current === undefined)
      return {
        ok: false,
        reason: `edit ${i} targets ${e.path}, which you have not read (use read_file first)`,
      };
    const applied = applySearchReplace(current, e.search, e.replace);
    if (!applied.ok) return { ok: false, reason: `edit ${i} on ${e.path}: ${applied.reason}` };
    working.set(e.path, applied.text);
  }
  const out = [...working.entries()]
    .filter(([path, after]) => after !== files.get(path))
    .map(([path, after]) => ({ path, before: files.get(path)!, after }));
  return out.length > 0 ? { ok: true, value: out } : { ok: false, reason: "the edits change nothing" };
}

export function parseReview(text: string): Parsed<ReviewVerdict> {
  const p = parseObject(text);
  if (!p.ok) return p;
  const verdict = str(p.value, "verdict");
  if (verdict !== "approve" && verdict !== "reject")
    return { ok: false, reason: 'review needs verdict "approve" or "reject"' };
  const concerns = Array.isArray(p.value["concerns"])
    ? p.value["concerns"].filter((c): c is string => typeof c === "string").map((c) => c.slice(0, 400))
    : [];
  return {
    ok: true,
    value: {
      verdict,
      summary: (str(p.value, "summary") ?? "").slice(0, 800),
      concerns: concerns.slice(0, 8),
    },
  };
}

const re = (p: string) => {
  try {
    return new RegExp(p);
  } catch {
    return null;
  }
};

/**
 * A regression test the agent wrote. It must be a NEW file in a test location (the agent never edits
 * existing tests), small, contain an assertion, and add none of the patterns that hide failures.
 */
export function parseRegressionTest(
  text: string,
  o: {
    readonly testPaths: readonly string[];
    readonly knownFiles: ReadonlySet<string>;
    readonly forbiddenPatterns: readonly string[];
    readonly maxLines: number;
  },
): Parsed<FileEdit> {
  const p = parseObject(text);
  if (!p.ok) return p;
  const path = str(p.value, "path");
  const content = str(p.value, "content");
  if (!path || content === null)
    return { ok: false, reason: "regression test needs path and content strings" };
  if (!isPlainPath(path)) return { ok: false, reason: `${path} is not a plain repository path` };
  if (o.knownFiles.has(path)) return { ok: false, reason: `${path} already exists; write a NEW test file` };
  if (!o.testPaths.some((t) => re(t)?.test(path)))
    return { ok: false, reason: `${path} is not in a test location (${o.testPaths.join(" | ")})` };
  if (!/\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$/.test(path))
    return { ok: false, reason: `${path} must be named like a test file (*.test.mjs, *.spec.ts, test_*.py)` };
  const lines = content.split("\n").length;
  if (lines > o.maxLines) return { ok: false, reason: `test has ${lines} lines > ${o.maxLines}` };
  if (!/\b(assert|expect)\b/.test(content)) return { ok: false, reason: "test contains no assertion" };
  for (const f of o.forbiddenPatterns)
    if (re(f)?.test(content)) return { ok: false, reason: `test adds forbidden /${f}/` };
  return { ok: true, value: { path, before: "", after: content.endsWith("\n") ? content : `${content}\n` } };
}

/** The existing test closest to the failing file, shown to the model as the house style. */
export function nearestTest(
  primaryPath: string,
  knownFiles: readonly string[],
  testPaths: readonly string[],
): string | null {
  const tests = knownFiles.filter((f) => testPaths.some((t) => re(t)?.test(f)));
  const stem = primaryPath
    .split("/")
    .pop()!
    .replace(/\.[^.]+$/, "");
  return tests.find((t) => t.split("/").pop()!.startsWith(`${stem}.`)) ?? tests[0] ?? null;
}
