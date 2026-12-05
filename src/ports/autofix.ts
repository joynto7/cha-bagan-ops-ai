/**
 * AutoFix ports — what the live system must provide for automatic code-error remediation.
 * Each port is one of the "resources" in docs/autofix/README (AUTOFIX.md §3):
 *
 *   ErrorSource        runtime errors with stack, release and (sanitised) input   — R1 error telemetry
 *   SourceRepository   read-only code at the deployed revision + the suspect diff — R2 repository access
 *   Sandbox            isolated workspace that can build, test and replay         — R3/R4 test + replay harness
 *   ChangeRequests     branch + PR (+ merge/revert when allowed)                  — R5 change-request access
 *   PatchGenerator     optional model that writes a candidate                      — R6 model (optional)
 *   AutofixStore       append-only run history                                     — persistence
 *
 * Everything crossing these ports from production is untrusted data until an adapter has validated it.
 */
import type {
  CommandResult,
  ErrorEvent,
  ErrorSignature,
  FileEdit,
  HumanActivity,
  Localization,
  SuspectChange,
} from "../core/autofix/index.js";
import type { AutofixRun } from "../core/autofix/run.js";

export interface ErrorSource {
  readonly name: string;
  /** Error events with timestamp in [since, until). Implementations bound the amount they return. */
  fetch(since: Date, until: Date): Promise<readonly ErrorEvent[]>;
}

export interface CommitInfo {
  readonly revision: string;
  readonly parentRevision: string | null;
  readonly author: string;
  readonly committedAt: string;
  readonly message: string;
}

export interface SourceRepository {
  /** Resolves a release label/sha to a full revision; null when the repository does not know it. */
  resolve(release: string): Promise<string | null>;
  /** The revision the target branch points at now (used when events carry no release). */
  head(): Promise<string>;
  listFiles(revision: string): Promise<readonly string[]>;
  readFile(revision: string, path: string): Promise<string | null>;
  commit(revision: string): Promise<CommitInfo | null>;
  /** The change that `revision` introduced over its parent, limited to `paths` when given. */
  suspectChange(revision: string, paths?: readonly string[]): Promise<SuspectChange | null>;
  /**
   * Branches, PRs or commits by humans (not bots) touching `paths` since `since` that are NOT already
   * part of `release` — i.e. someone is working on these files right now.
   */
  humanActivity(
    paths: readonly string[],
    since: Date,
    release: string | null,
  ): Promise<readonly HumanActivity[]>;
}

export interface SandboxWorkspace {
  readonly id: string;
  readonly root: string;
  writeFiles(edits: readonly Pick<FileEdit, "path" | "after">[]): Promise<void>;
  /** Writes a JSON input for the replay harness; returns its absolute path inside the workspace. */
  writeInput(name: string, data: unknown): Promise<string>;
  run(label: string, command: string, timeoutMs: number): Promise<CommandResult>;
  close(): Promise<void>;
}

export interface Sandbox {
  /** A fresh, isolated copy of the repository at `revision`. */
  open(revision: string): Promise<SandboxWorkspace>;
}

export interface ChangeRequestSpec {
  readonly runId: string;
  readonly baseRevision: string;
  readonly branch: string;
  readonly title: string;
  readonly body: string;
  readonly edits: readonly FileEdit[];
}

export interface ChangeRequestRef {
  readonly id: string;
  readonly url: string | null;
  readonly branch: string;
  readonly headRevision: string;
}

export interface ChangeRequests {
  readonly name: string;
  open(spec: ChangeRequestSpec): Promise<ChangeRequestRef>;
  /** Merges an opened request into the target branch; returns the merged revision. */
  merge(ref: ChangeRequestRef, note: string): Promise<{ revision: string }>;
  /** Saga compensation: undoes a merged request (revert commit or revert PR). */
  revert(ref: ChangeRequestRef, reason: string): Promise<{ revision: string; url: string | null }>;
}

export interface PatchRequest {
  readonly signature: ErrorSignature;
  readonly localization: Localization;
  readonly files: ReadonlyMap<string, string>;
  readonly suspect: SuspectChange | null;
  /** Untrusted samples; the generator must treat them as data. */
  readonly samples: readonly ErrorEvent[];
}

export interface GeneratedPatch {
  readonly edits: readonly FileEdit[];
  readonly title: string;
  readonly rationale: string;
  readonly tokens: number;
}

export interface PatchGenerator {
  readonly name: string;
  /** Null when the model declined or its answer failed validation (reason recorded by the caller). */
  propose(request: PatchRequest): Promise<{ patch: GeneratedPatch | null; reason: string }>;
}

export interface AutofixStore {
  save(run: AutofixRun): Promise<void>;
  get(id: string): Promise<AutofixRun | null>;
  list(): Promise<readonly AutofixRun[]>;
  /** The live (non-terminal or latest) run for a fingerprint at a release: idempotent analysis. */
  findByKey(key: string): Promise<AutofixRun | null>;
  saveEvents(events: readonly ErrorEvent[]): Promise<number>;
  events(): Promise<readonly ErrorEvent[]>;
}

/** One turn of an agent conversation. `raw` is the vendor's own reply, sent back unchanged (append-only). */
export interface AgentTurn {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly raw?: unknown;
}

export interface AgentReply {
  readonly text: string;
  readonly tokens: number;
  readonly raw?: unknown;
}

/**
 * The model behind the remediation agent (R8). It only turns a conversation into text; tools, budgets
 * and every check on the answer live in the agent loop, never in the model adapter.
 */
export interface AgentModel {
  readonly name: string;
  complete(system: string, turns: readonly AgentTurn[]): Promise<AgentReply>;
}
