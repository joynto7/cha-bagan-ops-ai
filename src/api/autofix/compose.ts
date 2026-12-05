/**
 * AutoFix composition root: picks adapters from config/autofix.yaml and the environment.
 * Shared by the AutoFix API (`npm run autofix:api`) and worker (`npm run autofix:worker`).
 * config/autofix.yaml is re-read when it changes (mtime), so thresholds apply to the next analysis.
 */
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadAutofixConfig, type AutofixSettings } from "../../adapters/autofix/config.js";
import { JsonlErrorSource, LokiErrorSource } from "../../adapters/autofix/error-events.js";
import { GitHubChangeRequests } from "../../adapters/autofix/github.js";
import { GitRepository, LocalGitChangeRequests } from "../../adapters/autofix/git.js";
import Anthropic from "@anthropic-ai/sdk";
import { ClaudeAgentModel, LocalAgentModel } from "../../adapters/autofix/agent-models.js";
import { LlmPatcher } from "../../adapters/autofix/llm-patcher.js";
import { RemediationAgent } from "../../app/autofix/remediation-agent.js";
import { ProcessSandbox } from "../../adapters/autofix/process-sandbox.js";
import { FileAutofixStore } from "../../adapters/autofix/stores.js";
import { SystemClock } from "../../adapters/clock.js";
import { RandomIds } from "../../adapters/ids.js";
import { AutofixService, type AutofixRuntime } from "../../app/autofix/autofix-service.js";
import type { ChangeRequests, ErrorSource } from "../../ports/autofix.js";

export type Env = Readonly<Record<string, string | undefined>>;

export function runtimeOf(s: AutofixSettings): AutofixRuntime {
  return {
    domain: s.domain,
    commands: {
      test: s.sandbox.test,
      build: s.sandbox.build,
      repro: s.sandbox.repro,
      timeoutMs: s.sandbox.timeoutMs,
    },
    branchPrefix: s.changeRequests.branchPrefix,
  };
}

/** Keeps the last valid settings; a broken edit is reported and ignored (never half-applied). */
export function watchedSettings(
  path: string,
  onError: (e: Error) => void = (e) =>
    console.error(`autofix config rejected, keeping the last good one: ${e.message}`),
) {
  let current = loadAutofixConfig(path);
  let mtime = statSync(path).mtimeMs;
  return () => {
    try {
      const m = statSync(path).mtimeMs;
      if (m !== mtime) {
        mtime = m;
        current = loadAutofixConfig(path);
      }
    } catch (err) {
      onError(err as Error);
    }
    return current;
  };
}

export interface AutofixApp {
  readonly service: AutofixService;
  readonly source: ErrorSource;
  readonly settings: () => AutofixSettings;
  readonly repoDir: string;
  readonly changeRequests: ChangeRequests;
}

export function composeAutofix(env: Env = process.env): AutofixApp {
  const configPath = env["AUTOFIX_CONFIG"] ?? "config/autofix.yaml";
  const settings = watchedSettings(configPath);
  const s = settings();
  const repoDir = resolve(env["AUTOFIX_REPO"] ?? s.repository.path);
  if (!existsSync(join(repoDir, ".git")) && !existsSync(join(repoDir, "HEAD")))
    throw new Error(
      `AutoFix repository not found at ${repoDir}. Point AUTOFIX_REPO (or repository.path) at a clone of the service, ` +
        "or create the simulated one with: npm run autofix:lab -- --scenario AF-01",
    );
  const target = s.repository.targetBranch;
  const changeRequests: ChangeRequests =
    s.changeRequests.adapter === "github"
      ? new GitHubChangeRequests({
          repository: env["GITHUB_REPOSITORY"] ?? "",
          token: env["GITHUB_TOKEN"] ?? "",
          targetBranch: target,
          ...(env["GITHUB_API_URL"] ? { apiUrl: env["GITHUB_API_URL"] } : {}),
        })
      : new LocalGitChangeRequests(repoDir, target, s.changeRequests.author);
  if (s.changeRequests.adapter === "github" && !env["GITHUB_TOKEN"])
    throw new Error("change_requests.adapter is github but GITHUB_TOKEN is not set");

  const p = s.patcher;
  const apiKey = p.provider === "claude" ? env["ANTHROPIC_API_KEY"] : env["LOCAL_LLM_API_KEY"];
  const patcher = p.enabled
    ? new LlmPatcher({
        provider: p.provider,
        baseUrl: (p.provider === "local" ? env["LOCAL_LLM_BASE_URL"] : undefined) || p.baseUrl,
        model: p.model,
        timeoutMs: p.timeoutMs,
        maxTokens: p.maxTokens,
        ...(apiKey ? { apiKey } : {}),
      })
    : null;

  const agent = s.agent.enabled ? buildRemediationAgent(s.agent, env) : null;

  const src = s.errorSource;
  const source: ErrorSource =
    src.adapter === "loki"
      ? new LokiErrorSource(env["AUTOFIX_LOKI_URL"] ?? src.loki.url, src.loki.query, src.loki.limit)
      : new JsonlErrorSource(env["AUTOFIX_ERRORS_FILE"] ?? src.jsonlPath, src.format);

  const service = new AutofixService({
    store: new FileAutofixStore(env["AUTOFIX_DATA_DIR"] ?? ".data/autofix"),
    repo: new GitRepository(repoDir, target, s.domain.botAuthorPattern),
    sandbox: new ProcessSandbox({
      repoDir,
      setup: s.sandbox.setup,
      setupTimeoutMs: Math.max(s.sandbox.timeoutMs, 300_000),
      linkNodeModules: s.sandbox.linkNodeModules,
      wrapper: s.sandbox.wrapper,
      envPassthrough: s.sandbox.envPassthrough,
    }),
    changeRequests,
    patcher,
    agent,
    clock: new SystemClock(),
    ids: new RandomIds(),
    settings: () => runtimeOf(settings()),
  });
  return { service, source, settings, repoDir, changeRequests };
}

/** The remediation agent from `agent:` settings: Claude via the SDK, or a local OpenAI-compatible server. */
export function buildRemediationAgent(a: AutofixSettings["agent"], env: Env = process.env): RemediationAgent {
  const limits = {
    maxSteps: a.maxSteps,
    maxAttempts: a.maxAttempts,
    maxEdits: a.maxEdits,
    review: a.review,
    regressionTest: a.regressionTest,
    maxTestLines: a.maxTestLines,
  };
  if (a.provider === "claude") {
    // Credentials: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, or an `ant auth login` profile.
    const client = new Anthropic({ timeout: a.timeoutMs, maxRetries: 1 });
    const model = (m: string) =>
      new ClaudeAgentModel(client, {
        model: m,
        effort: a.effort,
        maxTokens: a.maxTokens,
        timeoutMs: a.timeoutMs,
      });
    return new RemediationAgent(model(a.model), limits, a.review ? model(a.reviewerModel ?? a.model) : null);
  }
  const baseUrl = env["LOCAL_LLM_BASE_URL"] || a.baseUrl;
  if (!baseUrl) throw new Error("agent.provider is local but agent.base_url / LOCAL_LLM_BASE_URL is not set");
  const apiKey = env["LOCAL_LLM_API_KEY"];
  const model = (m: string, think: boolean) =>
    new LocalAgentModel({
      baseUrl,
      model: m,
      timeoutMs: a.timeoutMs,
      maxTokens: a.maxTokens,
      think,
      ...(apiKey ? { apiKey } : {}),
    });
  return new RemediationAgent(
    model(a.model, a.think),
    limits,
    a.review ? model(a.reviewerModel ?? a.model, a.reviewerThink) : null,
  );
}
