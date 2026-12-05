/**
 * GitHub change-request adapter (REST v3 over fetch — no SDK). Opens a branch + pull request with the
 * verified patch; merge and revert go through the API too, so branch protection and required reviews
 * on the repository still apply on top of AutoFix's own gate.
 * Needs GITHUB_TOKEN (fine-grained: contents:write, pull_requests:write on ONE repository).
 */
import type { ChangeRequestRef, ChangeRequestSpec, ChangeRequests } from "../../ports/autofix.js";

export interface GitHubOptions {
  readonly repository: string; // owner/name
  readonly token: string;
  readonly targetBranch: string;
  readonly apiUrl?: string;
  readonly timeoutMs?: number;
}

type Json = Record<string, unknown>;

export class GitHubChangeRequests implements ChangeRequests {
  readonly name = "github";
  constructor(
    private readonly o: GitHubOptions,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(o.repository)) throw new Error("GITHUB_REPOSITORY must be owner/name");
  }

  private async call(method: string, path: string, body?: unknown): Promise<Json> {
    const res = await this.fetchImpl(
      `${this.o.apiUrl ?? "https://api.github.com"}/repos/${this.o.repository}${path}`,
      {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${this.o.token}`,
          "x-github-api-version": "2022-11-28",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000),
      },
    );
    const text = await res.text();
    if (!res.ok) throw new Error(`GitHub ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as Json) : {};
  }

  private async putFiles(
    branch: string,
    files: readonly { path: string; content: string }[],
    message: string,
  ) {
    let head = "";
    for (const f of files) {
      const encoded = f.path.split("/").map(encodeURIComponent).join("/");
      let sha: string | undefined;
      try {
        sha = String(
          (await this.call("GET", `/contents/${encoded}?ref=${encodeURIComponent(branch)}`))["sha"],
        );
      } catch {
        sha = undefined; // new file
      }
      const res = await this.call("PUT", `/contents/${encoded}`, {
        message,
        branch,
        content: Buffer.from(f.content, "utf8").toString("base64"),
        ...(sha ? { sha } : {}),
        committer: { name: "chabagan-autofix[bot]", email: "autofix-bot@chabagan.invalid" },
      });
      head = String((res["commit"] as Json | undefined)?.["sha"] ?? head);
    }
    return head;
  }

  async open(spec: ChangeRequestSpec): Promise<ChangeRequestRef> {
    await this.call("POST", "/git/refs", { ref: `refs/heads/${spec.branch}`, sha: spec.baseRevision });
    const head = await this.putFiles(
      spec.branch,
      spec.edits.map((e) => ({ path: e.path, content: e.after })),
      spec.title,
    );
    const pr = await this.call("POST", "/pulls", {
      title: spec.title,
      head: spec.branch,
      base: this.o.targetBranch,
      body: spec.body,
      draft: false,
    });
    return {
      id: String(pr["number"]),
      url: String(pr["html_url"] ?? ""),
      branch: spec.branch,
      headRevision: head,
    };
  }

  async merge(ref: ChangeRequestRef, note: string): Promise<{ revision: string }> {
    const res = await this.call("PUT", `/pulls/${ref.id}/merge`, {
      merge_method: "squash",
      commit_message: note,
      sha: ref.headRevision,
    });
    return { revision: String(res["sha"]) };
  }

  /** Compensation as a revert PR (GitHub has no revert endpoint): restores the pre-merge contents. */
  async revert(ref: ChangeRequestRef, reason: string): Promise<{ revision: string; url: string | null }> {
    const pr = await this.call("GET", `/pulls/${ref.id}`);
    const base = String((pr["base"] as Json | undefined)?.["sha"] ?? "");
    const files = (await this.call("GET", `/pulls/${ref.id}/files`)) as unknown as Json[];
    const branch = `${ref.branch}-revert`;
    const target = await this.call("GET", `/git/ref/heads/${encodeURIComponent(this.o.targetBranch)}`);
    await this.call("POST", "/git/refs", {
      ref: `refs/heads/${branch}`,
      sha: String((target["object"] as Json | undefined)?.["sha"] ?? ""),
    });
    const restored: { path: string; content: string }[] = [];
    for (const f of Array.isArray(files) ? files : []) {
      const path = String(f["filename"]);
      const old = await this.call(
        "GET",
        `/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${base}`,
      );
      restored.push({ path, content: Buffer.from(String(old["content"] ?? ""), "base64").toString("utf8") });
    }
    const head = await this.putFiles(branch, restored, `Revert #${ref.id}`);
    const revertPr = await this.call("POST", "/pulls", {
      title: `Revert #${ref.id} (AutoFix regression)`,
      head: branch,
      base: this.o.targetBranch,
      body: reason,
    });
    return { revision: head, url: String(revertPr["html_url"] ?? "") };
  }
}
