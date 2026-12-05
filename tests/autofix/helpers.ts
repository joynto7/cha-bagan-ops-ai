/** Test doubles for the AutoFix ports. Behaviour, never fixture IDs, is asserted. */
import type {
  AutofixConfig,
  CommandResult,
  ErrorEvent,
  FileEdit,
  HumanActivity,
  SuspectChange,
} from "../../src/core/autofix/index.js";
import type {
  ChangeRequestRef,
  ChangeRequestSpec,
  ChangeRequests,
  CommitInfo,
  Sandbox,
  SandboxWorkspace,
  SourceRepository,
} from "../../src/ports/autofix.js";
import { parseAutofixConfig } from "../../src/adapters/autofix/config.js";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

export const settings = () => parseAutofixConfig(parse(readFileSync("config/autofix.yaml", "utf8")));
export const cfg = (patch: Partial<AutofixConfig> = {}): AutofixConfig => ({
  ...settings().domain,
  ...patch,
});

let n = 0;
export function event(p: Partial<ErrorEvent> & { stack: string }): ErrorEvent {
  n++;
  return {
    id: `E${n}`,
    timestamp: new Date(Date.UTC(2026, 11, 5, 1, 0, n)).toISOString(),
    service: "svc",
    release: "R2",
    environment: "production",
    errorType: p.stack.split(":")[0]!,
    message: p.stack.split("\n")[0]!.replace(/^\w+:\s?/, ""),
    route: "quote",
    status: 500,
    traceId: null,
    input: { merchantId: "M-1" },
    logMessage: null,
    ...p,
  };
}

export const NULL_READ_STACK = [
  "TypeError: Cannot read properties of undefined (reading 'tier')",
  "    at quote (file:///app/src/a.js:2:33)",
  "    at async handle (file:///app/src/app.js:5:10)",
].join("\n");

export const A_BUGGY = [
  "export async function quote(merchant) {",
  "  const tier = merchant.profile.tier;",
  '  return tier ?? "standard";',
  "}",
  "",
].join("\n");
export const A_BEFORE = ["export async function quote(merchant) {", '  return "standard";', "}", ""].join(
  "\n",
);
export const APP = [
  "import { quote } from './a.js';",
  "",
  "export async function handle(input) {",
  "  try {",
  "    return await quote(input);",
  "  } catch (e) { throw e; }",
  "}",
  "",
].join("\n");

export class FakeRepo implements SourceRepository {
  activity: HumanActivity[] = [];
  constructor(
    public files: Record<string, Record<string, string>>,
    public suspect: SuspectChange | null = null,
  ) {}
  async resolve(release: string) {
    return this.files[release] ? release : null;
  }
  async head() {
    return Object.keys(this.files).pop()!;
  }
  async listFiles(rev: string) {
    return Object.keys(this.files[rev] ?? {});
  }
  async readFile(rev: string, path: string) {
    return this.files[rev]?.[path] ?? null;
  }
  async commit(rev: string): Promise<CommitInfo | null> {
    return {
      revision: rev,
      parentRevision: null,
      author: "x",
      committedAt: new Date(0).toISOString(),
      message: "",
    };
  }
  async suspectChange() {
    return this.suspect;
  }
  async humanActivity() {
    return this.activity;
  }
}

/** A sandbox whose commands are judged by a function of the workspace files. */
export class FakeSandbox implements Sandbox {
  runs: string[] = [];
  constructor(
    private readonly repo: FakeRepo,
    private readonly judge: (files: Record<string, string>, label: string) => number,
    private readonly out: (files: Record<string, string>, label: string) => string = () => "",
  ) {}
  async open(rev: string): Promise<SandboxWorkspace> {
    const files = { ...(this.repo.files[rev] ?? {}) };
    const record = (label: string): CommandResult => {
      this.runs.push(label);
      return {
        label,
        command: label,
        exitCode: this.judge(files, label),
        timedOut: false,
        durationMs: 1,
        output: this.out(files, label),
      };
    };
    return {
      id: "fake",
      root: "/sbx",
      writeFiles: async (edits: readonly Pick<FileEdit, "path" | "after">[]) => {
        for (const e of edits) files[e.path] = e.after;
      },
      writeInput: async (name: string) => `/sbx/${name}.json`,
      run: async (label: string) => record(label),
      close: async () => undefined,
    };
  }
}

export class FakeChangeRequests implements ChangeRequests {
  readonly name = "fake";
  opened: ChangeRequestSpec[] = [];
  merged: string[] = [];
  reverted: string[] = [];
  async open(spec: ChangeRequestSpec): Promise<ChangeRequestRef> {
    this.opened.push(spec);
    return { id: `CR-${this.opened.length}`, url: null, branch: spec.branch, headRevision: "HEAD1" };
  }
  async merge(ref: ChangeRequestRef) {
    this.merged.push(ref.id);
    return { revision: "MERGED1" };
  }
  async revert(ref: ChangeRequestRef) {
    this.reverted.push(ref.id);
    return { revision: "REVERT1", url: null };
  }
}
