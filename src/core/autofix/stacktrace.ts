/**
 * Stack-trace parsing (V8/Node, CPython, JVM) into frames, most recent call first.
 * Input is untrusted text: parsing never evaluates it, and unknown lines are skipped, not guessed.
 */
import type { ParsedError, Runtime, StackFrame } from "./model.js";

const V8_AT = /^\s*at\s+(?:(?:async\s+)?(.*?)\s+\()?(.+?):(\d+):(\d+)\)?\s*$/;
const V8_AT_NO_POS = /^\s*at\s+(?:(?:async\s+)?(.*?)\s+\()?([^():]+)\)?\s*$/;
const PY_FILE = /^\s*File "(.+?)", line (\d+)(?:, in (.+))?\s*$/;
const JVM_AT = /^\s*at\s+(?:[\w.-]+\/)?([\w$.<>]+)\(([^:()]+)(?::(\d+))?\)\s*$/;
const HEADER =
  /^([A-Za-z_$][\w$.]*?(?:Error|Exception|Throwable|Warning|Interrupt|Exit)?)(?::\s?([\s\S]*))?$/;

const DEFAULT_THIRD_PARTY = [
  "node_modules/",
  "node:",
  "internal/",
  "/vendor/",
  "site-packages/",
  "dist-packages/",
];

/** Language runtime internals: neither our code nor a library we could pin. */
export function isRuntimeFrame(file: string): boolean {
  const f = file.replace(/\\/g, "/");
  return (
    f.startsWith("node:") ||
    f.startsWith("internal/") ||
    f === "<anonymous>" ||
    f === "native" ||
    /^(java|javax|jdk|sun)[./]/.test(f) ||
    /\/lib\/python\d[^/]*\/(?!site-packages|dist-packages)/.test(f)
  );
}

export function isInApp(file: string, thirdParty: readonly string[] = DEFAULT_THIRD_PARTY): boolean {
  const f = file.replace(/\\/g, "/");
  if (f.startsWith("node:") || f.startsWith("internal/") || f === "<anonymous>" || f === "native")
    return false;
  if (/^(java|javax|jdk|sun|kotlin|scala)\./.test(f)) return false;
  if (/\/lib\/python\d/.test(f)) return false;
  return !thirdParty.some((p) => f.includes(p) || (p.endsWith("/") && f.startsWith(p)));
}

function detectRuntime(stack: string): Runtime {
  if (/Traceback \(most recent call last\)/.test(stack) || PY_FILE.test(stack.split("\n")[1] ?? ""))
    return "python";
  if (/^\s*at\s+[\w$.<>]+\([\w$]+\.(java|kt|scala):\d+\)/m.test(stack)) return "jvm";
  if (/^\s*at\s+.*:\d+:\d+\)?\s*$/m.test(stack)) return "node";
  return "unknown";
}

function cleanPath(file: string): string {
  return file.replace(/^file:\/\//, "").replace(/\\/g, "/");
}

function splitHeader(text: string, fallbackType: string): { errorType: string; message: string } {
  const line = text.trim();
  const m = HEADER.exec(line);
  if (m && m[1] && /(Error|Exception|Throwable|Warning|Interrupt|Exit)$/.test(m[1])) {
    const type = m[1].split(".").pop() ?? m[1];
    return { errorType: type, message: (m[2] ?? "").trim() };
  }
  return { errorType: fallbackType, message: line };
}

function parseV8(stack: string, thirdParty: readonly string[]): Omit<ParsedError, "runtime"> {
  const lines = stack.split(/\r?\n/);
  const firstAt = lines.findIndex((l) => /^\s*at\s/.test(l));
  const header = (firstAt === -1 ? lines : lines.slice(0, firstAt)).join("\n");
  const frames: StackFrame[] = [];
  for (const raw of firstAt === -1 ? [] : lines.slice(firstAt)) {
    const m = V8_AT.exec(raw);
    if (m) {
      const file = cleanPath(m[2]!);
      frames.push({
        file,
        line: Number(m[3]),
        column: Number(m[4]),
        fn: m[1] && m[1] !== "<anonymous>" ? m[1] : null,
        inApp: isInApp(file, thirdParty),
        raw: raw.trim(),
      });
      continue;
    }
    const n = V8_AT_NO_POS.exec(raw);
    if (n && n[2]) {
      const file = cleanPath(n[2]);
      frames.push({ file, line: null, column: null, fn: n[1] ?? null, inApp: false, raw: raw.trim() });
    }
  }
  return { ...splitHeader(header, "Error"), frames };
}

function parsePython(stack: string, thirdParty: readonly string[]): Omit<ParsedError, "runtime"> {
  const lines = stack.split(/\r?\n/);
  const frames: StackFrame[] = [];
  for (const raw of lines) {
    const m = PY_FILE.exec(raw);
    if (m) {
      const file = cleanPath(m[1]!);
      frames.push({
        file,
        line: Number(m[2]),
        column: null,
        fn: m[3] && m[3] !== "<module>" ? m[3].trim() : null,
        inApp: isInApp(file, thirdParty),
        raw: raw.trim(),
      });
    }
  }
  // Python prints the most recent call last; the exception line is the last non-empty line.
  const last = [...lines].reverse().find((l) => l.trim().length > 0 && !/^\s/.test(l)) ?? "";
  return { ...splitHeader(last, "Exception"), frames: frames.reverse() };
}

function parseJvm(stack: string, thirdParty: readonly string[]): Omit<ParsedError, "runtime"> {
  const lines = stack.split(/\r?\n/);
  const frames: StackFrame[] = [];
  for (const raw of lines) {
    if (/^\s*Caused by:/.test(raw)) break; // the outermost exception is the one the caller saw
    const m = JVM_AT.exec(raw);
    if (!m) continue;
    const qualified = m[1]!;
    const pkg = qualified.split(".").slice(0, -2).join("/");
    const file = pkg ? `${pkg}/${m[2]}` : m[2]!;
    frames.push({
      file,
      line: m[3] ? Number(m[3]) : null,
      column: null,
      fn: qualified,
      inApp: isInApp(qualified, thirdParty) && isInApp(file, thirdParty),
      raw: raw.trim(),
    });
  }
  return { ...splitHeader(lines[0] ?? "", "Exception"), frames };
}

/**
 * Parses a raw stack. `errorType`/`message` reported separately by the source win over the header,
 * because some loggers print only the frames.
 */
export function parseStack(
  stack: string,
  reported: { errorType?: string; message?: string } = {},
  thirdParty: readonly string[] = DEFAULT_THIRD_PARTY,
): ParsedError {
  const runtime = detectRuntime(stack);
  const parsed =
    runtime === "python"
      ? parsePython(stack, thirdParty)
      : runtime === "jvm"
        ? parseJvm(stack, thirdParty)
        : parseV8(stack, thirdParty);
  return {
    runtime,
    errorType: reported.errorType?.trim() || parsed.errorType,
    message: reported.message ?? parsed.message,
    frames: parsed.frames,
  };
}
