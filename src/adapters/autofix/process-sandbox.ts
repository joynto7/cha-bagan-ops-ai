/**
 * Sandbox adapter: a fresh copy of the repository at a revision (`git archive`, so the shared clone's
 * checkout is irrelevant), with commands run under a timeout, a scrubbed environment (no secrets, no
 * cloud credentials) and their own process group so a hung test is killed whole.
 *
 * Isolation here is process-level. For production set `sandbox.wrapper` to run every command in a
 * throw-away container without network (docker/podman `--network none`, gVisor, Firecracker…).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { CommandResult, FileEdit } from "../../core/autofix/index.js";
import type { Sandbox, SandboxWorkspace } from "../../ports/autofix.js";

export interface ProcessSandboxOptions {
  readonly repoDir: string;
  readonly setup: string | null;
  readonly setupTimeoutMs: number;
  readonly linkNodeModules: boolean;
  readonly wrapper: string | null;
  readonly envPassthrough: readonly string[];
  readonly outputLimit?: number;
}

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function exec(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  limit: number,
): Promise<{ exitCode: number | null; timedOut: boolean; output: string }> {
  return new Promise((done) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const take = (b: Buffer) => {
      output += b.toString("utf8");
      if (output.length > limit * 2) output = output.slice(-limit);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ exitCode: timedOut ? null : code, timedOut, output: output.slice(-limit) });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ exitCode: null, timedOut: false, output: `spawn failed: ${err.message}` });
    });
  });
}

class ProcessWorkspace implements SandboxWorkspace {
  constructor(
    readonly id: string,
    readonly root: string,
    private readonly options: ProcessSandboxOptions,
  ) {}

  private inside(path: string): string {
    const full = resolve(this.root, path);
    if (!full.startsWith(this.root + sep)) throw new Error(`path escapes the sandbox: ${path}`);
    return full;
  }

  async writeFiles(edits: readonly Pick<FileEdit, "path" | "after">[]) {
    for (const e of edits) {
      const full = this.inside(e.path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, e.after);
    }
  }

  async writeInput(name: string, data: unknown) {
    const dir = this.inside(".autofix-inputs");
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${name.replace(/[^\w.-]/g, "_")}.json`);
    await writeFile(path, JSON.stringify(data, null, 2));
    return path;
  }

  env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { HOME: this.root, CI: "1", NODE_ENV: "test", AUTOFIX_SANDBOX: "1" };
    for (const k of this.options.envPassthrough) if (process.env[k] !== undefined) env[k] = process.env[k];
    return env;
  }

  async run(label: string, command: string, timeoutMs: number): Promise<CommandResult> {
    const wrapped = this.options.wrapper
      ? this.options.wrapper
          .replaceAll("{workspace}", shellQuote(this.root))
          .replaceAll("{command}", shellQuote(command))
      : command;
    const started = Date.now();
    const r = await exec(wrapped, this.root, this.env(), timeoutMs, this.options.outputLimit ?? 6000);
    return {
      label,
      command: command.replaceAll(this.root, "<sandbox>"),
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      durationMs: Date.now() - started,
      output: r.output.replaceAll(this.root, "<sandbox>"),
    };
  }

  async close() {
    await rm(this.root, { recursive: true, force: true });
  }
}

export class ProcessSandbox implements Sandbox {
  private counter = 0;
  constructor(private readonly options: ProcessSandboxOptions) {}

  async open(revision: string): Promise<SandboxWorkspace> {
    if (!/^[\w./-]{1,120}$/.test(revision)) throw new Error(`invalid revision ${revision}`);
    const root = await mkdtemp(join(tmpdir(), "autofix-sbx-"));
    const archive = await exec(
      `git -C ${shellQuote(this.options.repoDir)} archive --format=tar ${shellQuote(revision)} | tar -x -C ${shellQuote(root)}`,
      root,
      process.env,
      60_000,
      4000,
    );
    if (archive.exitCode !== 0) {
      await rm(root, { recursive: true, force: true });
      throw new Error(`sandbox checkout of ${revision} failed: ${archive.output}`);
    }
    const ws = new ProcessWorkspace(`SBX-${++this.counter}`, root, this.options);
    const modules = join(resolve(this.options.repoDir), "node_modules");
    if (this.options.linkNodeModules && existsSync(modules) && !existsSync(join(root, "node_modules")))
      await symlink(modules, join(root, "node_modules"), "dir");
    if (this.options.setup) {
      const setup = await ws.run("setup", this.options.setup, this.options.setupTimeoutMs);
      if (setup.exitCode !== 0) {
        await ws.close();
        throw new Error(`sandbox setup failed (${setup.exitCode ?? "timeout"}): ${setup.output.slice(-500)}`);
      }
    }
    return ws;
  }
}
