# HANDOFF — AutoFix "advanced AI workflow" (remediation agent)

> For the next Claude Code session (any account). Read `CLAUDE.md` first, then `AUTOFIX_README.md`, then this.
> Written 2026-12-05 ~08:20 BST by the M3 (Azizul-Islam-Efath) session.

## 0. Rules you must respect

- **The code freeze passed at 08:00 BST on 5 Dec** (`CLAUDE.md` §0). This work is a **separate demo branch**, NOT
  part of the hackathon submission. Do **not** merge it into `main`, do not open a PR to `main`, do not push it
  over the submission. The user chose this explicitly.
- Work only in the worktree `../wt-agent` (M3's), identity `Azizul-Islam-Efath` /
  `196968518+Azizul-Islam-Efath@users.noreply.github.com` — check with `git config user.email` before committing.
- **Nothing is committed yet.** Ask the user before committing or pushing (commit messages: conventional, ≤60 chars).
- No secrets in YAML; no new dependencies (none were added).

## 1. Where things are

| What | Where |
|---|---|
| Demo branch | `demo/autofix-agentic` in `/Users/azizulislam/Desktop/Hackathon/wt-agent` (created from `origin/main` @ `5c0b5a2`, upstream unset) |
| Base AutoFix feature (from the claude.ai chat zip) | copied onto the branch, uncommitted: see `AUTOFIX_README.md` |
| Same base AutoFix copy, also uncommitted | in the main repo working tree `cha-bagan-ops-ai/` on `main` (user asked to "add it and run it"); leave it or ask the user |
| Source zip | `~/Downloads/cha-bagan-ops-ai-main-autofix.zip` |

## 2. What the base AutoFix does (already worked before this session)

Live error logs → group → triage (code bug vs dependency/config/third-party → hand off) → localise the line at the
deployed revision → **rule-based** fix candidates → prove in a sandbox (failing production request fails before,
passes after, test suite green) → gate (autonomy L0–L3, human approval) → PR → monitor → auto-revert if errors
continue. 13 simulated scenarios (`sandbox/autofix-lab/scenarios/AF-01..13`). The AI model was **off** and only
used one-shot.

## 3. What THIS session added: the remediation agent

A bounded, model-driven loop used **only when no rule fix is proven**:

1. **Investigate** with read-only tools: `read_file`, `list_files`, `show_suspect_diff`, `show_samples`.
2. **Fix**: `propose_fix` with search/replace edits (only on files it read).
3. **Verify** in the same sandbox as rule fixes; on failure the evidence goes back to the model → retry.
4. **Review**: a second, independent model call; must quote concrete diff lines; a rejection is fed back and
   removes that candidate (`policy.violations: review_rejected`).
5. **Regression test**: the agent writes a NEW test file; it is proven to **fail without the fix and pass with
   it** (`regression-test-before/after` sandbox runs) and then ships in the PR as a new file.
6. Gate unchanged: a model-written fix (`source: "llm"`) **always needs a human**, even at L3.

Guardrails are code: step/attempt/sandbox/wall-clock budgets, patch policy (no test/config/CI edits, no empty
catch/suppressions), untrusted-data envelope (`<untrusted_production_data>`, `<command_output>`, closing tags
neutralised), the agent cannot merge.

### Files

| File | Change |
|---|---|
| `src/core/autofix/agent.ts` | NEW — pure: parse/validate actions, edits, review, regression test; trace types |
| `src/core/autofix/{index,run,lifecycle}.ts` | export; `run.agent?: AgentTrace`; events `agent_step`, `agent_reviewed`, `regression_test_checked` |
| `src/ports/autofix.ts` | NEW port `AgentModel` (+ `AgentTurn`, `AgentReply`) |
| `src/adapters/autofix/agent-models.ts` | NEW — `ClaudeAgentModel` (@anthropic-ai/sdk, beta `fallbacks: "default"`, raw assistant blocks sent back unchanged) and `LocalAgentModel` (OpenAI-compatible / Ollama) |
| `src/app/autofix/remediation-agent.ts` | NEW — the loop, prompts, reviewer, regression test |
| `src/app/autofix/autofix-service.ts` | `deps.agent`; runs agent in `analyze()`; `proveRegressionTest()`; PR includes proven test + "Remediation agent" section |
| `src/adapters/autofix/config.ts`, `config/autofix.yaml` | new `agent:` section (off by default); budget raised to 40 sandbox runs / 10 min |
| `src/api/autofix/{compose,routes,console}.ts` | `buildRemediationAgent()`; `/autofix/config` shows agent; console shows the agent trace (steps, thoughts, review, test) |
| `tools/autofix-sim.ts` | `--agent` flag; per-scenario `agent` expectation block; evidence → `docs/evidence/autofix-agent/` |
| `sandbox/autofix-lab/scenarios/AF-12.json` | `agent` block: with the agent → fixed, approved, RESOLVED, regression test proven |
| `tests/autofix/agent.test.ts` | NEW — 13 tests (pure checks, loop with a scripted model, service integration) |
| `tests/autofix/helpers.ts` | `FakeSandbox` takes an optional output function |
| `AUTOFIX_AGENT_HANDOFF.md` | this file |

## 4. Verified results (on this branch, before handoff)

- `npm run check` → **green: 355 tests / 40 files**, typecheck, ESLint, Prettier.
- `npx tsx tools/autofix-sim.ts` (rules only) → **13/13** (unchanged behaviour).
- `npx tsx tools/autofix-sim.ts --agent` with local **Ollama `qwen3.5:4b`** → **13/13**, ~4 min. On AF-12 (no rule
  fits) the agent fixed `src/routes/payout.mjs`, the reviewer approved, the regression test
  `tests/payout-string-amount.test.mjs` was proven, human approved, 5xx 5 → 0, RESOLVED.
- Lessons from tuning (keep them): a 4B reviewer **without thinking** rejected correct fixes at random →
  `reviewer_think: true` fixed it. The test-writing prompt must show the fixed code and say "import the fixed
  module directly". The 4B model sometimes answers with a missing key on the first turn (it recovers).
- **Claude path is NOT run live**: no `ANTHROPIC_API_KEY` and no `ant` CLI on this machine. It typechecks and
  follows the SDK; to try it: `ant auth login` (or set `ANTHROPIC_API_KEY`), then set `agent.provider: claude`,
  `agent.model: claude-opus-5-5` in `config/autofix.yaml`.

## 5. How to run it

```bash
cd /Users/azizulislam/Desktop/Hackathon/wt-agent
npm run check                                   # everything green
npx tsx tools/autofix-sim.ts --agent --scenario AF-12   # one agent scenario (~1–4 min, needs Ollama up)
npx tsx tools/autofix-sim.ts --agent            # all 13 with the agent
# interactive: set agent.enabled: true in config/autofix.yaml, then
npm run autofix:lab -- --scenario AF-12
AUTOFIX_PORT=3101 npm run autofix:api           # http://127.0.0.1:3101/autofix  (3100 is Loki in Docker)
#   console: Poll error source → Analyze → see "AI remediation agent" section → Approve & merge
```
Ollama must serve `qwen3.5:4b` at `http://localhost:11434/v1` (`curl localhost:11434/v1/models`).

## 6. Running processes at handoff (main repo, started by the previous session)

Docker stack (db, loki, tempo, prometheus, otelcol-a/b, lb:8080), API instances on :3001/:3002, worker,
UI on :5173 (`API_URL=http://127.0.0.1:8080`), base AutoFix console on :3101 — all from `cha-bagan-ops-ai/`.
They may have been stopped when the session ended; restart per `README.md` if needed.

## 7. What is left (suggested order)

1. Ask the user whether to **commit** on `demo/autofix-agentic` (suggested split: `feat(core): add remediation
   agent answer checks`, `feat(app): add bounded remediation agent loop`, `feat(api): wire agent and show trace`,
   `test(autofix): cover remediation agent`, `docs: add agent handoff`). Never to `main` (freeze).
2. Add an "AI remediation agent" section to `AUTOFIX_README.md` (how it works, guardrails, config, honest limits).
3. Optional: a harder scenario **AF-14** where the deploy also changes a test (so `revert_suspect_change` is
   refused by the patch policy) and the cause is in a different file than the stack top → only the agent can fix.
4. Optional: try the Claude provider once credentials exist; compare rules-only vs rules+agent in the scorecard.
5. Optional: run the agent several times on AF-12 to report a success rate for the 4B model (it varies run to run).
