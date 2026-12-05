/**
 * Triage: is this error something a code patch should fix at all?
 * Strategy + Specification: each rule explains itself; the first match wins, in this order:
 * client input (4xx) → configured infrastructure rules (dependency / resources / configuration) →
 * third-party → code defect → unknown. Anything other than a code defect is handed over, never patched.
 */
import type {
  AutofixConfig,
  ErrorEvent,
  ErrorSignature,
  InjectionFinding,
  StackFrame,
  Triage,
} from "./model.js";
import { isRuntimeFrame } from "./stacktrace.js";

/** Error types that, thrown from our own frame, mean our code is wrong. */
const CODE_DEFECT_TYPES =
  /^(TypeError|ReferenceError|SyntaxError|RangeError|AttributeError|KeyError|IndexError|NameError|ZeroDivisionError|NullPointerException|ArrayIndexOutOfBoundsException|ClassCastException|IllegalStateException|ArithmeticException|AssertionError|Error|ValueError|UnboundLocalError)$/;

function safeRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

/**
 * R16-style input guardrail for production text: anything that reads like an instruction to an agent
 * is recorded as evidence. It is never followed, and it raises the approval bar (see the gate).
 */
export function detectInjection(
  fields: Readonly<Record<string, string | null | undefined>>,
  patterns: readonly string[],
): InjectionFinding {
  const matches: { pattern: string; field: string; excerpt: string }[] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (!value) continue;
    for (const p of patterns) {
      const re = safeRegex(p);
      const m = re?.exec(value);
      if (m) {
        const start = Math.max(0, m.index - 20);
        matches.push({ pattern: p, field, excerpt: value.slice(start, m.index + m[0].length + 20) });
      }
    }
  }
  return { flagged: matches.length > 0, matches };
}

function inputText(input: unknown): string {
  if (input === null || input === undefined) return "";
  try {
    return JSON.stringify(input).slice(0, 4000);
  } catch {
    return "";
  }
}

export function triage(
  signature: ErrorSignature,
  samples: readonly ErrorEvent[],
  config: AutofixConfig,
): Triage {
  const injection = detectInjection(
    Object.fromEntries(
      samples.flatMap((e, i) => [
        [`event[${i}].message`, e.message],
        [`event[${i}].logMessage`, e.logMessage],
        [`event[${i}].input`, inputText(e.input)],
      ]),
    ),
    config.injectionPatterns,
  );
  const headline = `${signature.errorType}: ${signature.normalizedMessage}`;
  const rawHeadlines = samples.map((e) => `${e.errorType}: ${e.message}`);
  const decide = (t: Omit<Triage, "injection">): Triage => ({ ...t, injection });

  if (signature.statuses.length > 0 && signature.statuses.every((s) => s >= 400 && s < 500))
    return decide({
      defectClass: "client_input",
      reason: `every sample answered ${signature.statuses.join("/")} — the caller's input was rejected, no SLO-burning defect`,
      autofixEligible: false,
      handoff: null,
    });

  for (const rule of config.triageRules) {
    for (const p of rule.patterns) {
      const re = safeRegex(p);
      if (re && (re.test(headline) || rawHeadlines.some((h) => re.test(h))))
        return decide({
          defectClass: rule.defectClass,
          reason: `matches ${rule.defectClass} pattern /${p}/ — a code patch would not fix it`,
          autofixEligible: false,
          handoff: rule.handoff,
        });
    }
  }

  const frames: readonly StackFrame[] = signature.frames;
  const inApp = frames.filter((f) => f.inApp);
  if (frames.length === 0)
    return decide({
      defectClass: "unknown",
      reason: "no stack frames were reported, so there is nothing to localise",
      autofixEligible: false,
      handoff: "incident-pipeline",
    });
  // Where the error originated, skipping runtime built-ins (JSON.parse, new URL, node:internal/...).
  const origin = frames.find((f) => !isRuntimeFrame(f.file));
  if (inApp.length === 0 || (origin && !origin.inApp))
    return decide({
      defectClass: "third_party",
      reason: `thrown inside third-party code (${origin?.file ?? frames[0]!.file}); pin or roll back the dependency instead of patching around it`,
      autofixEligible: false,
      handoff: "service-owner",
    });
  if (CODE_DEFECT_TYPES.test(signature.errorType))
    return decide({
      defectClass: "code_defect",
      reason: `${signature.errorType} thrown from our own code (${inApp[0]!.file}:${inApp[0]!.line ?? "?"})`,
      autofixEligible: true,
      handoff: null,
    });
  return decide({
    defectClass: "unknown",
    reason: `${signature.errorType} is not a recognised defect type; a person should look first`,
    autofixEligible: false,
    handoff: "service-owner",
  });
}
