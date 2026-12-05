/**
 * Git adapters: a read-only SourceRepository over a local clone/mirror, and a ChangeRequests adapter
 * that opens "change requests" as branches in that repository (merge = `--no-ff` into the target branch,
 * compensation = `git revert -m 1`). The GitHub adapter (github.ts) is the hosted equivalent.
 * Only `git` is executed, always with an argument vector (no shell), so untrusted text never reaches a shell.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ChangedFile, HumanActivity, SuspectChange } from "../../core/autofix/index.js";
import type {
  ChangeRequestRef,
  ChangeRequestSpec,
  ChangeRequests,
  CommitInfo,
  SourceRepository,
} from "../../ports/autofix.js";

const run = promisify(execFile);

export async function git(
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<string> {
  const { stdout } = await run("git", [...args], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
  });
  return stdout;
}

const SEP = "\u001f";

export class GitRepository implements SourceRepository {
  constructor(
    readonly dir: string,
    private readonly targetBranch: string,
    private readonly botAuthorPattern: string,
  ) {}

  async resolve(release: string): Promise<string | null> {
    if (!/^[\w./-]{1,120}$/.test(release)) return null; // untrusted label: never pass odd text to git
    try {
      return (
        (await git(this.dir, ["rev-parse", "--verify", "--quiet", `${release}^{commit}`])).trim() || null
      );
    } catch {
      return null;
    }
  }

  async head(): Promise<string> {
    return (await git(this.dir, ["rev-parse", this.targetBranch])).trim();
  }

  async listFiles(revision: string): Promise<readonly string[]> {
    return (await git(this.dir, ["ls-tree", "-r", "--name-only", revision])).split("\n").filter(Boolean);
  }

  async readFile(revision: string, path: string): Promise<string | null> {
    try {
      return await git(this.dir, ["show", `${revision}:${path}`]);
    } catch {
      return null;
    }
  }

  async commit(revision: string): Promise<CommitInfo | null> {
    try {
      const out = await git(this.dir, [
        "log",
        "-1",
        `--format=%H${SEP}%P${SEP}%an <%ae>${SEP}%cI${SEP}%B`,
        revision,
      ]);
      const [sha, parents, author, at, ...msg] = out.split(SEP);
      return {
        revision: sha!.trim(),
        parentRevision: parents!.trim().split(" ")[0] || null,
        author: author!.trim(),
        committedAt: new Date(at!.trim()).toISOString(),
        message: msg.join(SEP).trim(),
      };
    } catch {
      return null;
    }
  }

  async suspectChange(revision: string, paths?: readonly string[]): Promise<SuspectChange | null> {
    const info = await this.commit(revision);
    if (!info || !info.parentRevision) return null; // a root commit is not a "change" to suspect
    const changed = (
      await git(this.dir, ["diff", "--name-only", info.parentRevision, info.revision, "--", ...(paths ?? [])])
    )
      .split("\n")
      .filter(Boolean);
    const files: ChangedFile[] = [];
    for (const path of changed.slice(0, 200))
      files.push({
        path,
        before: await this.readFile(info.parentRevision, path),
        after: await this.readFile(info.revision, path),
      });
    return { ...info, files };
  }

  async humanActivity(
    paths: readonly string[],
    since: Date,
    release: string | null,
  ): Promise<readonly HumanActivity[]> {
    if (paths.length === 0) return [];
    const args = [
      "log",
      "--branches",
      `--since=${since.toISOString()}`,
      `--format=${SEP}%H${SEP}%an <%ae>${SEP}%cI${SEP}%D`,
      "--name-only",
      ...(release ? [`^${release}`] : []),
      "--",
      ...paths,
    ];
    const bot = new RegExp(this.botAuthorPattern, "i");
    const out = await git(this.dir, args);
    const activity: HumanActivity[] = [];
    for (const block of out.split(`\n${SEP}`).map((b) => (b.startsWith(SEP) ? b.slice(SEP.length) : b))) {
      if (!block.trim()) continue;
      const [sha, author, at, refsAndFiles] = block.split(SEP);
      if (!sha || !author || !at) continue;
      if (bot.test(author)) continue;
      const [refs, ...files] = (refsAndFiles ?? "").split("\n");
      const branch = (refs ?? "")
        .split(",")
        .map((r) => r.replace("HEAD -> ", "").trim())
        .find((r) => r && !r.startsWith("tag:"));
      activity.push({
        kind: branch && branch !== this.targetBranch ? "branch" : "commit",
        ref: branch ?? sha.slice(0, 12),
        author,
        at: new Date(at).toISOString(),
        paths: files.map((f) => f.trim()).filter((f) => paths.includes(f)),
      });
    }
    return activity;
  }
}

/**
 * Change requests as local branches. In production this runs against a clone the bot may push from
 * (keep it bare, or with HEAD detached: the target branch is moved with update-ref);
 * `github.ts` opens real pull requests instead. Commits are authored by the bot identity, never a human.
 */
export class LocalGitChangeRequests implements ChangeRequests {
  readonly name = "local-git";
  private readonly author: { name: string; email: string };

  constructor(
    private readonly dir: string,
    private readonly targetBranch: string,
    author: string,
  ) {
    const m = /^(.*?)\s*<([^>]+)>$/.exec(author);
    this.author = { name: m?.[1] ?? author, email: m?.[2] ?? "autofix-bot@chabagan.invalid" };
  }

  private env() {
    return {
      GIT_AUTHOR_NAME: this.author.name,
      GIT_AUTHOR_EMAIL: this.author.email,
      GIT_COMMITTER_NAME: this.author.name,
      GIT_COMMITTER_EMAIL: this.author.email,
    };
  }

  /** Works in a throw-away worktree so the shared clone's checkout is never disturbed. */
  private async inWorktree<T>(ref: string, fn: (wt: string) => Promise<T>, newBranch?: string): Promise<T> {
    const wt = await mkdtemp(join(tmpdir(), "autofix-wt-"));
    await rm(wt, { recursive: true, force: true });
    const args = newBranch
      ? ["worktree", "add", "-b", newBranch, wt, ref]
      : ["worktree", "add", "--detach", wt, ref];
    await git(this.dir, args);
    try {
      return await fn(wt);
    } finally {
      await git(this.dir, ["worktree", "remove", "--force", wt]).catch(() => undefined);
      await rm(wt, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async open(spec: ChangeRequestSpec): Promise<ChangeRequestRef> {
    if (!/^[\w./-]+$/.test(spec.branch)) throw new Error(`invalid branch name ${spec.branch}`);
    const head = await this.inWorktree(
      spec.baseRevision,
      async (wt) => {
        for (const e of spec.edits) {
          await mkdir(dirname(join(wt, e.path)), { recursive: true });
          await writeFile(join(wt, e.path), e.after);
        }
        await git(wt, ["add", "--", ...spec.edits.map((e) => e.path)]);
        await git(wt, ["commit", "-q", "-m", `${spec.title}\n\n${spec.body}`], this.env());
        return (await git(wt, ["rev-parse", "HEAD"])).trim();
      },
      spec.branch,
    );
    return { id: spec.branch, url: null, branch: spec.branch, headRevision: head };
  }

  async merge(ref: ChangeRequestRef, note: string): Promise<{ revision: string }> {
    const revision = await this.inWorktree(this.targetBranch, async (wt) => {
      await git(
        wt,
        ["merge", "--no-ff", "-q", "-m", `Merge ${ref.branch}\n\n${note}`, ref.headRevision],
        this.env(),
      );
      const sha = (await git(wt, ["rev-parse", "HEAD"])).trim();
      await git(this.dir, ["update-ref", `refs/heads/${this.targetBranch}`, sha]);
      return sha;
    });
    return { revision };
  }

  async revert(ref: ChangeRequestRef, reason: string): Promise<{ revision: string; url: string | null }> {
    const revision = await this.inWorktree(this.targetBranch, async (wt) => {
      const merge = (
        await git(wt, ["log", "--merges", "--format=%H", "-n", "1", `--grep=Merge ${ref.branch}`])
      ).trim();
      const target = merge || ref.headRevision;
      await git(wt, ["revert", "--no-edit", ...(merge ? ["-m", "1"] : []), target], this.env());
      await git(wt, ["commit", "--amend", "-q", "-m", `Revert ${ref.branch}\n\n${reason}`], this.env());
      const sha = (await git(wt, ["rev-parse", "HEAD"])).trim();
      await git(this.dir, ["update-ref", `refs/heads/${this.targetBranch}`, sha]);
      return sha;
    });
    return { revision, url: null };
  }
}
