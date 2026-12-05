/**
 * AutoFix — automatic code-error remediation (domain vocabulary).
 *
 * The incident pipeline (R1–R17) answers "is the SLO burning and which *config* change caused it?".
 * AutoFix answers the other half of a live outage: the burning errors come from a *code* defect that a
 * deploy shipped. It turns runtime error events into a verified, minimal patch proposed as a change
 * request — and refuses, with a reason a person can act on, whenever it cannot prove the fix.
 *
 * Pure domain types: no framework, driver, SDK or Node built-in imports (statement §19).
 * Everything that came from production (messages, stacks, payloads) is UNTRUSTED DATA, never instructions.
 */
import type { Actor, AutonomyLevel } from "../model/incident.js";

export type Runtime = "node" | "python" | "jvm" | "unknown";

/** One runtime error as reported by the service (log line, APM/Sentry event, webhook). */
export interface ErrorEvent {
  readonly id: string;
  readonly timestamp: string; // ISO-8601 UTC
  readonly service: string;
  /** Deployed revision (git SHA or release tag) that produced the error; null when unknown. */
  readonly release: string | null;
  readonly environment: string;
  /** Untrusted. e.g. "TypeError". */
  readonly errorType: string;
  /** Untrusted. */
  readonly message: string;
  /** Untrusted raw stack trace as the runtime printed it. */
  readonly stack: string;
  readonly route: string | null;
  /** HTTP status the caller saw, when known. 4xx is a client error, not a defect. */
  readonly status: number | null;
  readonly traceId: string | null;
  /** Untrusted, already-sanitised request input; used only to build a reproduction. */
  readonly input: unknown;
  /** Free-text log message around the error (untrusted). */
  readonly logMessage: string | null;
}

export interface StackFrame {
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly fn: string | null;
  /** False for runtime internals and third-party code (node_modules, vendor, site-packages, java.*). */
  readonly inApp: boolean;
  readonly raw: string;
}

export interface ParsedError {
  readonly runtime: Runtime;
  readonly errorType: string;
  readonly message: string;
  /** Most recent call first. */
  readonly frames: readonly StackFrame[];
}

/** Events that share a root cause, grouped by fingerprint (type + in-app call path, never line numbers). */
export interface ErrorSignature {
  readonly fingerprint: string;
  readonly service: string;
  readonly runtime: Runtime;
  readonly errorType: string;
  readonly normalizedMessage: string;
  readonly frames: readonly StackFrame[]; // from the most recent sample
  readonly count: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly releases: readonly string[];
  readonly routes: readonly string[];
  readonly statuses: readonly number[];
  /** Up to N most recent events (ids), the reproduction inputs come from these. */
  readonly sampleEventIds: readonly string[];
}

export type DefectClass =
  | "code_defect" // our code is wrong: eligible for a patch
  | "dependency_failure" // a downstream is unavailable: hand over to the incident pipeline
  | "resource_exhaustion" // memory, file handles, pools: capacity, not a patch
  | "configuration" // missing/invalid env or config value: fix config, not code
  | "third_party" // thrown inside a library: pin/rollback the dependency
  | "client_input" // 4xx: the caller sent bad input; not an SLO-burning defect
  | "unknown";

export interface InjectionFinding {
  readonly flagged: boolean;
  readonly matches: readonly { readonly pattern: string; readonly field: string; readonly excerpt: string }[];
}

export interface Triage {
  readonly defectClass: DefectClass;
  readonly reason: string;
  readonly autofixEligible: boolean;
  /** Who should own it when AutoFix does not: e.g. the incident pipeline for a dependency failure. */
  readonly handoff: string | null;
  readonly injection: InjectionFinding;
}

/** A stack frame resolved to a file in the repository at the deployed revision. */
export interface MappedFrame {
  readonly path: string; // repo-relative, forward slashes
  readonly line: number;
  readonly column: number | null;
  readonly fn: string | null;
  /** 0 = where the error was thrown. */
  readonly depth: number;
}

export interface ChangedFile {
  readonly path: string;
  readonly before: string | null; // null = file added by the change
  readonly after: string | null; // null = file deleted by the change
}

/** The commit that the failing release introduced (the suspect deploy). */
export interface SuspectChange {
  readonly revision: string;
  readonly parentRevision: string | null;
  readonly author: string;
  readonly committedAt: string;
  /** Untrusted. */
  readonly message: string;
  readonly files: readonly ChangedFile[];
}

export interface Localization {
  readonly primary: MappedFrame | null;
  readonly frames: readonly MappedFrame[];
  readonly confidence: number; // 0..1, explained in `reason`
  readonly reason: string;
  readonly suspectTouchesPrimary: boolean;
}

export interface FileEdit {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

export type CandidateSource = "rule" | "llm" | "revert";

export interface PatchCandidate {
  readonly id: string;
  readonly strategy: string;
  readonly source: CandidateSource;
  readonly title: string;
  /** Why this edit should fix the error, and what behaviour it changes. */
  readonly rationale: string;
  readonly confidence: number;
  readonly edits: readonly FileEdit[];
  readonly diff: string;
}

export interface PolicyViolation {
  readonly rule: string;
  readonly detail: string;
}

export interface PatchPolicyResult {
  readonly allowed: boolean;
  readonly violations: readonly PolicyViolation[];
  readonly stats: { readonly files: number; readonly added: number; readonly removed: number };
}

export interface CommandResult {
  readonly label: string;
  readonly command: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly output: string; // tail of stdout+stderr, untrusted
}

export interface CandidateVerification {
  readonly candidateId: string;
  readonly applied: boolean;
  readonly build: CommandResult | null;
  readonly tests: CommandResult | null;
  readonly reproAfter: readonly CommandResult[];
  /** Repro passes for every sampled input after the patch. */
  readonly fixed: boolean;
  /** Build (if any) and the full test suite pass after the patch. */
  readonly noRegression: boolean;
  readonly passed: boolean;
  readonly detail: string;
}

/** Baseline: run once on the unpatched revision. A defect that does not reproduce cannot be proven fixed. */
export interface Baseline {
  readonly reproBefore: readonly CommandResult[];
  readonly reproduced: boolean;
  readonly testsBefore: CommandResult | null;
  readonly detail: string;
}

export interface HumanActivity {
  readonly kind: "branch" | "commit" | "pull_request";
  readonly ref: string;
  readonly author: string;
  readonly at: string;
  readonly paths: readonly string[];
}

export type AutofixOutcome =
  | "observe" // L0: diagnosis only
  | "suggest" // L1 or a gate refusal that still leaves a useful, unverified suggestion
  | "open_change_request" // L2: verified patch proposed, waiting for a human approval to merge
  | "merge" // L3: verified, allow-listed, merged automatically
  | "refuse"; // nothing safe to propose

export type AutofixRefusalCode =
  | "disabled"
  | "not_a_code_defect"
  | "not_localized"
  | "no_candidate"
  | "policy_violation"
  | "not_reproduced"
  | "fix_not_proven"
  | "regression"
  | "human_working_on_it"
  | "budget_exhausted";

export interface AutofixGateStep {
  readonly link: string;
  readonly verdict: "pass" | "refuse" | "note";
  readonly detail: string;
}

export interface AutofixDecision {
  readonly outcome: AutofixOutcome;
  readonly code: AutofixRefusalCode | null;
  readonly approvalRequired: boolean;
  readonly approverRoles: readonly string[];
  readonly detail: string;
  readonly trail: readonly AutofixGateStep[];
}

export interface AutofixPolicyConfig {
  readonly maxFiles: number;
  readonly maxChangedLines: number;
  readonly protectedPaths: readonly string[]; // regexes
  readonly testPaths: readonly string[]; // regexes: a patch may never edit tests to make them pass
  readonly forbiddenAddedPatterns: readonly string[]; // regexes matched against added lines
}

export interface TriageRule {
  readonly defectClass: Exclude<DefectClass, "code_defect" | "third_party" | "client_input" | "unknown">;
  readonly patterns: readonly string[]; // regexes on "Type: message"
  readonly handoff: string;
}

export interface AutofixConfig {
  readonly enabled: boolean;
  readonly autonomy: AutonomyLevel;
  readonly l3Allowlist: readonly string[];
  readonly approverRoles: readonly string[];
  readonly minEvents: number;
  readonly minConfidence: number;
  readonly samplesPerSignature: number;
  readonly thirdPartyPaths: readonly string[]; // substrings
  readonly triageRules: readonly TriageRule[];
  readonly injectionPatterns: readonly string[];
  readonly policy: AutofixPolicyConfig;
  readonly humanRecencySeconds: number;
  readonly botAuthorPattern: string;
  readonly budget: {
    readonly maxCandidates: number;
    readonly maxSandboxRuns: number;
    readonly maxWallClockSeconds: number;
  };
  readonly monitor: { readonly windowSeconds: number; readonly maxEventsAfterFix: number };
}

export type { Actor, AutonomyLevel };
