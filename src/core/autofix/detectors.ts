/**
 * Rule-based patch strategies (Strategy pattern). Each strategy recognises one defect shape from the
 * error and the source at the localised lines and proposes the smallest edit that removes it, with a
 * rationale that names the behaviour it changes. A strategy never decides that its patch is right —
 * the sandbox does (reproduction fails before, passes after, the suite stays green).
 *
 * Edits are computed on JavaScript/TypeScript sources; other runtimes are triaged and localised, and
 * patched only by the model strategy or by reverting the suspect change.
 */
import { diffOf } from "./diff.js";
import { stableHash } from "./fingerprint.js";
import type {
  CandidateSource,
  ErrorSignature,
  FileEdit,
  Localization,
  MappedFrame,
  PatchCandidate,
  SuspectChange,
} from "./model.js";

export interface DetectorInput {
  readonly signature: ErrorSignature;
  readonly localization: Localization;
  /** Repo path → source text at the deployed revision (frame files and the files they import). */
  readonly files: ReadonlyMap<string, string>;
  readonly suspect: SuspectChange | null;
}

export interface PatchStrategy {
  readonly strategy: string;
  propose(input: DetectorInput): PatchCandidate[];
}

const JS_FILE = /\.(m|c)?(j|t)sx?$/;

export function buildCandidate(p: {
  strategy: string;
  source: CandidateSource;
  title: string;
  rationale: string;
  confidence: number;
  edits: readonly FileEdit[];
}): PatchCandidate {
  const key = p.edits.map((e) => `${e.path}\n${e.after}`).join("\n---\n");
  return {
    id: `PC-${stableHash(`${p.strategy}|${key}`).slice(0, 10).toUpperCase()}`,
    strategy: p.strategy,
    source: p.source,
    title: p.title,
    rationale: p.rationale,
    confidence: Number(Math.min(1, Math.max(0, p.confidence)).toFixed(2)),
    edits: p.edits,
    diff: diffOf(p.edits),
  };
}

function lineAt(text: string, line: number): string | null {
  return text.split("\n")[line - 1] ?? null;
}

function replaceLine(text: string, line: number, next: string): string {
  const all = text.split("\n");
  all[line - 1] = next;
  return all.join("\n");
}

function jsFrames(input: DetectorInput): { frame: MappedFrame; text: string }[] {
  return input.localization.frames
    .filter((f) => JS_FILE.test(f.path) && input.files.has(f.path))
    .map((frame) => ({ frame, text: input.files.get(frame.path)! }));
}

const touched = (input: DetectorInput, path: string) =>
  (input.suspect?.files ?? []).some((f) => f.path === path) ? 0.05 : 0;

/**
 * Blanks string literals and line comments (same length, so columns still line up) so patterns do not
 * match inside them — but keeps the `${...}` expressions of template literals, which are code.
 */
export function codeOnly(line: string): string {
  let out = "";
  let quote: string | null = null;
  const exprDepth: number[] = []; // brace depth per open `${` inside a template literal
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote === null) {
      if (ch === "/" && line[i + 1] === "/") return out + " ".repeat(line.length - i);
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = ch;
        out += " ";
        continue;
      }
      if (ch === "{") depth++;
      if (ch === "}") {
        if (exprDepth.length > 0 && exprDepth[exprDepth.length - 1] === depth) {
          exprDepth.pop();
          quote = "`"; // back inside the template literal
          out += " ";
          continue;
        }
        depth--;
      }
      out += ch;
      continue;
    }
    if (ch === "\\") {
      out += "  ";
      i++;
      continue;
    }
    if (ch === quote) {
      quote = null;
      out += " ";
      continue;
    }
    if (quote === "`" && ch === "$" && line[i + 1] === "{") {
      exprDepth.push(depth);
      quote = null;
      out += "  ";
      i++;
      continue;
    }
    out += " ";
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
/** `xs[xs.length]` and `i <= xs.length` loops: reading one past the end yields undefined. */
export const offByOneIndex: PatchStrategy = {
  strategy: "off_by_one_index",
  propose(input) {
    if (
      !/undefined|null|out of (range|bounds)|IndexError|RangeError/i.test(
        `${input.signature.errorType} ${input.signature.normalizedMessage}`,
      )
    )
      return [];
    const out: PatchCandidate[] = [];
    for (const { frame, text } of jsFrames(input)) {
      const src = lineAt(text, frame.line);
      if (src === null) continue;
      const idx = /(\b[A-Za-z_$][\w$.]*)\[\s*\1\.length\s*\]/;
      const m = idx.exec(codeOnly(src));
      if (m) {
        const fixed = src.replace(idx, `${m[1]}[${m[1]}.length - 1]`);
        out.push(
          buildCandidate({
            strategy: this.strategy,
            source: "rule",
            title: `Read the last element of ${m[1]} instead of one past the end`,
            rationale: `${frame.path}:${frame.line} indexes ${m[1]}[${m[1]}.length], which is always undefined; the next property read throws. Index length - 1 instead.`,
            confidence: 0.85 + touched(input, frame.path),
            edits: [{ path: frame.path, before: text, after: replaceLine(text, frame.line, fixed) }],
          }),
        );
        continue;
      }
      // A `for (...; i <= xs.length; ...)` header within the 15 lines above the failing line.
      for (let l = frame.line; l >= Math.max(1, frame.line - 15); l--) {
        const header = lineAt(text, l);
        if (!header) continue;
        const loop = /(for\s*\([^;]*;\s*[\w$]+\s*)<=(\s*[\w$.]+\.length\s*;)/;
        if (loop.test(codeOnly(header))) {
          out.push(
            buildCandidate({
              strategy: this.strategy,
              source: "rule",
              title: "Stop the loop before the end of the array",
              rationale: `${frame.path}:${l} loops while index <= length, so the last iteration reads an undefined element (thrown at line ${frame.line}). Use < length.`,
              confidence: 0.75 + touched(input, frame.path),
              edits: [
                {
                  path: frame.path,
                  before: text,
                  after: replaceLine(text, l, header.replace(loop, "$1<$2")),
                },
              ],
            }),
          );
          break;
        }
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------------
const NULL_READ = [
  /Cannot read propert(?:y|ies) of (?:undefined|null) \(reading '([^']+)'\)/,
  /Cannot read property '([^']+)' of (?:undefined|null)/,
  /(?:undefined|null) is not an object \(evaluating '[^']*\.([\w$]+)'\)/,
];

/** `a.b.c` where `a.b` can be absent for some inputs: guard the read with optional chaining. */
export const optionalChainingGuard: PatchStrategy = {
  strategy: "optional_chaining_guard",
  propose(input) {
    const message = input.signature.normalizedMessage;
    const prop = NULL_READ.map((re) => re.exec(message)?.[1]).find((p) => p !== undefined);
    if (!prop) return [];
    const primary = jsFrames(input).find((f) => f.frame.depth === 0) ?? jsFrames(input)[0];
    if (!primary) return [];
    const { frame, text } = primary;
    const src = lineAt(text, frame.line);
    if (src === null) return [];
    const code = codeOnly(src);
    const access = new RegExp(`(?<![?])\\.(${prop.replace(/[$]/g, "\\$")})(?![\\w$])`, "g");
    const hits: number[] = [];
    for (let m = access.exec(code); m; m = access.exec(code)) {
      const rest = code.slice(m.index + m[0].length);
      if (/^\s*(=[^=]|\+=|-=|\+\+|--)/.test(rest)) continue; // assignment target: ?. is not allowed there
      hits.push(m.index);
    }
    if (hits.length === 0) return [];
    const col = (frame.column ?? 1) - 1;
    const at = hits.reduce((a, b) => (Math.abs(b - col) < Math.abs(a - col) ? b : a));
    const fixed = `${src.slice(0, at)}?${src.slice(at)}`;
    const receiver = /([\w$.\])]+)$/.exec(src.slice(0, at))?.[1] ?? "the receiver";
    return [
      buildCandidate({
        strategy: this.strategy,
        source: "rule",
        title: `Guard the read of .${prop} when ${receiver} is absent`,
        rationale: `${frame.path}:${frame.line} reads .${prop} from ${receiver}, which is undefined/null for some inputs. Optional chaining makes the expression undefined instead of throwing; downstream code must already handle a missing value — the test suite decides whether it does.`,
        confidence: 0.6 + touched(input, frame.path),
        edits: [{ path: frame.path, before: text, after: replaceLine(text, frame.line, fixed) }],
      }),
    ];
  },
};

// ---------------------------------------------------------------------------------------------------
function asyncNames(files: ReadonlyMap<string, string>): Set<string> {
  const names = new Set<string>();
  const patterns = [
    /async\s+function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
    /([A-Za-z_$][\w$]*)\s*[:=]\s*async\b/g,
    /^\s*(?:static\s+)?async\s+([A-Za-z_$][\w$]*)\s*\(/gm,
  ];
  for (const text of files.values())
    for (const re of patterns) for (const m of text.matchAll(re)) if (m[1]) names.add(m[1]);
  return names;
}

const FUNCTION_START =
  /(\bfunction\b[^(]*\([^)]*\)\s*\{|=>\s*\{|^\s*(?:static\s+)?(?:async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{)/;

/** The line where the function enclosing `line` starts, and whether it is async. */
function enclosingFunction(text: string, line: number): { start: number; isAsync: boolean } | null {
  for (let l = line; l >= 1; l--) {
    const src = lineAt(text, l);
    if (src && FUNCTION_START.test(codeOnly(src))) return { start: l, isAsync: /\basync\b/.test(src) };
  }
  return null;
}

/** An async function called without `await`: the caller computes with a Promise. */
export const missingAwait: PatchStrategy = {
  strategy: "missing_await",
  propose(input) {
    if (
      !/is not a function|promise|NaN|undefined|not iterable|Cannot read|invalid/i.test(
        input.signature.normalizedMessage,
      )
    )
      return [];
    const names = asyncNames(input.files);
    if (names.size === 0) return [];
    const out: PatchCandidate[] = [];
    const seen = new Set<string>();
    for (const { frame, text } of jsFrames(input)) {
      const fn = enclosingFunction(text, frame.line);
      if (!fn || !fn.isAsync) continue;
      let next = text;
      const fixedLines: number[] = [];
      for (let l = fn.start + 1; l <= frame.line; l++) {
        const src = lineAt(next, l);
        if (src === null) continue;
        const code = codeOnly(src);
        for (const name of names) {
          const call = new RegExp(
            `(^|[^\\w$.])((?:[A-Za-z_$][\\w$]*\\.)?${name.replace(/\$/g, "\\$")})\\s*\\(`,
          );
          const m = call.exec(code);
          if (!m) continue;
          const before = code.slice(0, m.index + m[1]!.length);
          if (/\b(await|function|async|new|return\s+await)\s*$/.test(before)) continue;
          if (/\.then\s*\(/.test(code.slice(m.index))) continue;
          if (/^\s*(export\s+)?(async\s+)?function\b/.test(code)) continue;
          if (!/(=|\(|,|return|\?|:|&&|\|\|)\s*$/.test(before) && before.trim() !== "") continue;
          const pos = m.index + m[1]!.length;
          next = replaceLine(next, l, `${src.slice(0, pos)}await ${src.slice(pos)}`);
          fixedLines.push(l);
          break;
        }
      }
      if (fixedLines.length === 0 || seen.has(frame.path)) continue;
      seen.add(frame.path);
      out.push(
        buildCandidate({
          strategy: this.strategy,
          source: "rule",
          title: `Await the async call${fixedLines.length > 1 ? "s" : ""} in ${frame.fn ?? frame.path}`,
          rationale: `${frame.path} line(s) ${fixedLines.join(", ")} call an async function without await inside an async function, so the code goes on with a pending Promise (the error at line ${frame.line} is the symptom). Awaiting restores the intended value.`,
          confidence: 0.8 + touched(input, frame.path),
          edits: [{ path: frame.path, before: text, after: next }],
        }),
      );
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------------
export function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

function declaredNames(text: string): Set<string> {
  const names = new Set<string>();
  const add = (list: string) =>
    list
      .split(",")
      .map((s) =>
        s
          .replace(/=.*$/, "")
          .replace(/^.*\bas\s+/, "")
          .replace(/^\.\.\./, "")
          .replace(/^.*:/, "")
          .trim(),
      )
      .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s))
      .forEach((s) => names.add(s));
  for (const m of text.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of text.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}/g)) add(m[1]!);
  for (const m of text.matchAll(/\b(?:const|let|var)\s*\[([^\]]*)\]/g)) add(m[1]!);
  for (const m of text.matchAll(/\bfunction\b[^(]*\(([^)]*)\)/g)) add(m[1]!.replace(/[{}[\]]/g, ""));
  for (const m of text.matchAll(/\(([^()]*)\)\s*=>/g)) add(m[1]!.replace(/[{}[\]]/g, ""));
  for (const m of text.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) names.add(m[1]!);
  for (const m of text.matchAll(/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/gm)) add(m[2]!);
  for (const m of text.matchAll(/import\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of text.matchAll(/import\s*(?:[\w$]+\s*,\s*)?\{([^}]*)\}/g)) add(m[1]!);
  for (const m of text.matchAll(/catch\s*\(\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  return names;
}

/** `ReferenceError: x is not defined` next to a declared `X` one or two edits away: a typo. */
export const typoIdentifier: PatchStrategy = {
  strategy: "typo_identifier",
  propose(input) {
    if (input.signature.errorType !== "ReferenceError") return [];
    const missing = /^([A-Za-z_$][\w$]*) is not defined$/.exec(input.signature.normalizedMessage)?.[1];
    if (!missing) return [];
    const primary = jsFrames(input)[0];
    if (!primary) return [];
    const { frame, text } = primary;
    const declared = [...declaredNames(text)].filter((n) => n !== missing);
    const scored = declared
      .map((n) => ({ n, d: n.toLowerCase() === missing.toLowerCase() ? 0.5 : levenshtein(n, missing) }))
      .filter((x) => x.d <= 2)
      .sort((a, b) => a.d - b.d);
    if (scored.length === 0) return [];
    if (scored.length > 1 && scored[1]!.d === scored[0]!.d) return []; // ambiguous: do not guess
    const { n: name, d } = scored[0]!;
    const use = new RegExp(`(?<![\\w$.])${missing.replace(/\$/g, "\\$")}(?![\\w$])(?!\\s*:(?!:))`, "g");
    const next = text
      .split("\n")
      .map((l) => (codeOnly(l).match(use) ? l.replace(use, name) : l))
      .join("\n");
    if (next === text) return [];
    return [
      buildCandidate({
        strategy: this.strategy,
        source: "rule",
        title: `Use the declared identifier ${name} instead of ${missing}`,
        rationale: `${frame.path}:${frame.line} references ${missing}, which is never declared; ${name} is declared in the same file ${d < 1 ? "with different letter case" : `${d} edit(s) away`}.`,
        confidence: (d <= 1 ? 0.8 : 0.65) + touched(input, frame.path),
        edits: [{ path: frame.path, before: text, after: next }],
      }),
    ];
  },
};

// ---------------------------------------------------------------------------------------------------
const JSON_ERROR = /JSON|Unexpected token|Unexpected end|Unexpected non-whitespace|is not valid/i;

/** Unguarded `JSON.parse` on caller input: a malformed body becomes a 500 instead of a 400. */
export const jsonParseGuard: PatchStrategy = {
  strategy: "json_parse_guard",
  propose(input) {
    if (input.signature.errorType !== "SyntaxError" || !JSON_ERROR.test(input.signature.normalizedMessage))
      return [];
    for (const { frame, text } of jsFrames(input)) {
      const src = lineAt(text, frame.line);
      if (!src || !/JSON\.parse\(/.test(src)) continue;
      const decl = /^(\s*)(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(JSON\.parse\(.*\));?\s*$/.exec(src);
      const ret = /^(\s*)return\s+(JSON\.parse\(.*\));?\s*$/.exec(src);
      const thrown =
        "throw Object.assign(new Error(`invalid JSON input: ${cause instanceof Error ? cause.message : String(cause)}`), { status: 400, statusCode: 400, cause });";
      let block: string | null = null;
      if (decl) {
        const [, ind, , name, call] = decl;
        block = [
          `${ind}let ${name};`,
          `${ind}try {`,
          `${ind}  ${name} = ${call};`,
          `${ind}} catch (cause) {`,
          `${ind}  ${thrown}`,
          `${ind}}`,
        ].join("\n");
      } else if (ret) {
        const [, ind, call] = ret;
        block = [
          `${ind}try {`,
          `${ind}  return ${call};`,
          `${ind}} catch (cause) {`,
          `${ind}  ${thrown}`,
          `${ind}}`,
        ].join("\n");
      }
      if (!block) continue;
      return [
        buildCandidate({
          strategy: this.strategy,
          source: "rule",
          title: "Reject malformed JSON input as a client error",
          rationale: `${frame.path}:${frame.line} parses caller input with JSON.parse and lets the SyntaxError escape as a 500. The guard rethrows it with status 400 so a bad request is answered as one and stops burning the error budget. Assumes the service maps err.status/statusCode 4xx to a client response — the reproduction proves whether it does.`,
          confidence: 0.7 + touched(input, frame.path),
          edits: [{ path: frame.path, before: text, after: replaceLine(text, frame.line, block) }],
        }),
      ];
    }
    return [];
  },
};

// ---------------------------------------------------------------------------------------------------
/** Restore the files on the call path that the suspect deploy changed (forward-fix fallback). */
export const revertSuspectChange: PatchStrategy = {
  strategy: "revert_suspect_change",
  propose(input) {
    const suspect = input.suspect;
    if (!suspect) return [];
    const onPath = new Set(input.localization.frames.map((f) => f.path));
    const edits: FileEdit[] = [];
    for (const f of suspect.files) {
      if (!onPath.has(f.path) || f.before === null) continue;
      const current = input.files.get(f.path);
      // Only when the file is still exactly what the suspect change left: never clobber later work.
      if (current === undefined || current !== f.after) continue;
      edits.push({ path: f.path, before: current, after: f.before });
    }
    if (edits.length === 0) return [];
    return [
      buildCandidate({
        strategy: this.strategy,
        source: "revert",
        title: `Revert ${edits.map((e) => e.path).join(", ")} to ${suspect.parentRevision?.slice(0, 8) ?? "the parent revision"}`,
        rationale: `The failing release ${suspect.revision.slice(0, 8)} (by ${suspect.author}) changed ${edits.length} file(s) on the failing call path. Restoring them removes the defect together with whatever else that change did to those files — a forward fix is preferred when one verifies.`,
        confidence: 0.5,
        edits,
      }),
    ];
  },
};

export const DEFAULT_STRATEGIES: readonly PatchStrategy[] = [
  offByOneIndex,
  missingAwait,
  typoIdentifier,
  jsonParseGuard,
  optionalChainingGuard,
  revertSuspectChange,
];

/** All strategies' candidates, deduplicated by resulting content, best first (confidence, then size). */
export function proposeCandidates(
  input: DetectorInput,
  strategies: readonly PatchStrategy[] = DEFAULT_STRATEGIES,
): PatchCandidate[] {
  const byId = new Map<string, PatchCandidate>();
  for (const s of strategies)
    for (const c of s.propose(input)) {
      const contentKey = c.edits.map((e) => `${e.path}\n${e.after}`).join("\n");
      const dup = [...byId.values()].find(
        (x) => x.edits.map((e) => `${e.path}\n${e.after}`).join("\n") === contentKey,
      );
      if (!dup && c.edits.every((e) => e.before !== e.after)) byId.set(c.id, c);
    }
  return rankCandidates([...byId.values()]);
}

export function rankCandidates(candidates: readonly PatchCandidate[]): PatchCandidate[] {
  const size = (c: PatchCandidate) =>
    c.diff.split("\n").filter((l) => /^[+-][^+-]/.test(l) || l === "+" || l === "-").length;
  return [...candidates].sort(
    (a, b) => b.confidence - a.confidence || size(a) - size(b) || a.id.localeCompare(b.id),
  );
}
