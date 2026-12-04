# PROGRESS.md — CHA-BAGAN OPS AI

Legend: `[ ]` TODO · `[~]` IN PROGRESS · `[x]` DONE · `[!]` BLOCKED. Times are BST (UTC+6).
Every checkpoint ends with an update here **and** a `CPx-R` review block for the second Claude account
(procedure in `REVIEW.md`). Checkpoints run one after another, each only after the user confirms it.

**Status:** CP2 done (15:13–16:15) — #30–#34, #36 merged; CP1-R (#17) and CP2-R (#29) reviewed PASS-WITH-FIXES, blocking fixes merged in #44 and #46; follow-ups #47–#51.
**Next judge checkpoint:** Judge CP1 — 4 Dec **17:00** — demo: problem understanding, architecture + ADRs,
scenarios A–E on screen, A end-to-end to a proposed plan.

## Member map
| Member | GitHub | Name | Track | Worktree / branch |
|---|---|---|---|---|
| M1 (owner, integrator) | `joynto7` | Joynto Ghosh | T1 Domain core | `cha-bagan-ops-ai/` main + `wt-core/` `track/core` |
| M2 | `GitBintt` | Sumaiyea Binte Faruque | T2 App / persistence / safety | `wt-app/` `track/app` |
| M3 | `Azizul-Islam-Efath` | Azizul Islam | T3 Agent / AI / guardrails | `wt-agent/` `track/agent` |
| M4 | `ArafatSany7` | Arafat Sany | T4 UI / API | `wt-ui/` `track/ui` |

All four accounts are signed in on this PC; each track pushes with its owner's token (CLAUDE.md §2a).

## Timeline
| CP | Window (BST) | Status |
|---|---|---|
| CP0 Foundation | 12:05–12:20 | `[x]` done |
| CP1 Observe + blast radius (R1, R3) | 12:40–13:15 (budget to 14:50) | `[x]` done |
| CP2 Attribute + decide + lifecycle (R2, R4) | 15:13–16:15 (budget to 16:40) | `[x]` done — merged, reviewed (#29) |
| **Judge CP1** | **17:00** | |
| CP3 Safety, execution, verify (R5, R6, R11, R12) | 17:15–20:00 | `[x]` done — merged, review fixes merged (#63) |
| CP4 Agent + guardrails + UI flows (R15, R16) | 19:45–20:40 | `[x]` done — merged (#69, #71, #73, #75); review #77 |
| **Judge CP2** | **23:00** | |
| CP5 Correlation, advanced attribution, SLO depth, learning (R8, R9, R10, R14) | 23:15–02:30 | `[ ]` |
| CP6 Infra & meta-observability (R7, R13, R17) | 02:30–05:15 | `[ ]` |
| CP7 Polish, evidence, submission | 05:15–07:30 | `[ ]` |
| **Freeze** | **08:00** | `git tag freeze`, hash in README |

---

## CP0 — Foundation (owner: M1 / main) — 12:00–12:50
- [x] Private GitHub repo https://github.com/joynto7/cha-bagan-ops-ai (owner M1 `joynto7`), `main` pushed — first commit `0495f0f`
- [x] Collaborators with write access: ArafatSany7, GitBintt, Azizul-Islam-Efath (accepted)
- [x] Labels (track:*, type:*, review, blocked) and milestones CP0–CP7 on GitHub; workflow rules in CLAUDE.md §2a
- [x] Local repo `cha-bagan-ops-ai/` (own `git init`, branch `main`; parent home dir is a separate repo)
- [x] `extensions.worktreeConfig` on; `main` + `../wt-core` (`track/core`, pushed) use M1's identity `Joynto Ghosh <160159039+joynto7@users.noreply.github.com>`
- [x] `wt-app` (M2), `wt-agent` (M3), `wt-ui` (M4) worktrees with owner identities; each track branch pushed from its owner's account
- Push note: the active `gh` account on this PC is ArafatSany7; pushes as M1 use `GH_TOKEN=$(gh auth token --user joynto7)` per command (no global account switch).
- [x] `CLAUDE.md`, `PROGRESS.md`, `REVIEW.md`, `.gitignore`, `.env.example`, README skeleton (§15 headings)
- [x] `config/platform.yaml` + `config/platform.example.yaml` (SLO, 4-tier ladder, 3 exclusion rules, safety windows, autonomy, budgets, reasoning adapter)
- [x] Hexagonal scaffold: `src/core/model` (observations, lifecycle vocabulary), `src/ports` (all 10 ports), stubs for `adapters/app/api/contracts/ui`
- [x] `tools/make-fixtures.ts` — simulated fixtures A–H + `corrected/` (§17), seedable; counts match Appendix A.3
- [x] Fixture ACL loader `src/adapters/fixture/compact-loader.ts` (zod-validated, derived `REQ-` ids, UTC normalisation, request + metric paths)
- [x] Architecture boundary test (`tests/architecture`) + loader tests (`tests/adapters`)
- [x] ESLint + Prettier + `tsc --noEmit`; GitHub Actions CI (`.github/workflows/ci.yml`)
- [x] `docker-compose.yml` Postgres 16 — container healthy locally
- [x] `docs/adr/ADR-001-stack-and-store.md`

**Requirements touched:** foundation for R1 (both data paths), §8 identity (derived ids, UTC, unknown fields), §19 boundaries.
**Verify:**
```
npm ci && npm run check          # typecheck + eslint + prettier + 12 tests
npm run fixtures -- --seed 7 --out /tmp/fx   # regenerate with another seed
npm run db:up && docker compose ps
```
**Test results (12:16):** `Test Files 2 passed (2) · Tests 12 passed (12)`; `tsc` clean; ESLint clean; Prettier clean.
Scenario A: 4,260 / 30,000 errors from requests and from `http_requests_errors_total` / `http_requests_total`.

### CP0-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Reviewer account/session: _…_ · Time (BST): _…_
- [ ] `npm ci && npm run check` re-run, output pasted
- [ ] Fixture counts match Appendix A.3 (A 30,000/8/3/5/2 … D 32,400/5/1/2/1 … H 30,000/5/2/2/1)
- [ ] Loader reproduces 4,260/30,000 on both paths; seed-7 regeneration keeps arithmetic, changes IDs
- [ ] Architecture test fails if `src/core` imports an adapter (try it, then revert)
- [ ] Standing checks in REVIEW.md
- Verdict: _PASS / PASS-WITH-FIXES / FAIL_ · Findings: _…_ · Fix commits: _…_

---

## CP1 — Observe + blast radius (R1, R3) — 12:40–13:15
Issues #1–#11 (opened from each owner's account) · PRs #12–#16 (rebase-merged by `joynto7`) · review issue #17.

| Task | Owner | Issue → PR |
|---|---|---|
| `[x]` Config model + zod adapter + polling hot reload (last good config kept on a bad edit) | M1 joynto7 | #1 → #12 |
| `[x]` Exclusion rules as Specifications; each explains itself (`removed 4,242 requests: rollout = canary`) | M1 joynto7 | #2 → #12 |
| `[x]` SLI on request **and** metric paths; per-rule removed counts; SLI without each rule; roll-up de-duplication | M1 joynto7 | #3 → #12 |
| `[x]` Burn ladder: 4 tiers, long + short windows, single-window rate, `clean_prior` assumption stated, "fires in N if sustained" | M1 joynto7 | #4 → #12 |
| `[x]` Blast radius (services/routes with measured failures only, user-visible vs internal, retry amplification, canary health, shed rate, crash-looping pods) + severity from burn/impact only | M1 joynto7 | #5 → #12 |
| `[x]` Fixture fix: scenario D `http_requests_total{attempt="retry"}` slice (documented deviation) | M1 joynto7 | #12 |
| `[x]` Fixture telemetry adapters (Metrics/Log/Trace/ChangeEvent) with provenance; catalog; clocks | M2 GitBintt | #6 → #13 |
| `[x]` Postgres store: migrations (advisory lock), observation sets, incidents projection, append-only history (trigger), idempotency keys | M2 GitBintt | #7 → #13 |
| `[x]` Observe use case: ingest once, `incident_detected → indicator_computed → severity_changed`, recompute from storage | M2 GitBintt | #8 → #13 |
| `[x]` CI runs a Postgres 16 service | M1 joynto7 | #14 |
| `[x]` Fastify API: `/health`, `/ready`, `/services`, `/slo`, `/scenarios`, replay, `/observations/:s`, incidents, history, recompute; §12 order; `{error, message, detail}` | M4 ArafatSany7 | #9 → #15 |
| `[x]` Console: Vite + React 19 + Tailwind v4 + shadcn/ui; role switcher, scenario runner, SLI card, exclusion waterfall, burn ladder, blast radius, history (BST) | M4 ArafatSany7 | #10 → #15 |
| `[x]` Rules Reasoning adapter: UO/UH/UT/URX/UC/UF/RL from JSON + TEXT proxy logs, cites log ids, `unknown` otherwise, planted text ignored | M3 Azizul-Islam-Efath | #11 → #16 |

**Scenario results (corrected reading, request path = metric path on all eight):**

| | SLI errors / total | Burn (single / tier 1) | Severity | Notes |
|---|---|---|---|---|
| A | 4,260 / 30,000 | 142x / 1h 11.8x, 5m 142x | SEV-1 | tier 1 fires in 66 s if sustained |
| B | 18 / 25,758 | 0.7x | SEV-2 | canary 4,242/4,242 failing, excluded from SLI |
| C | 14 / 21,000 | 0.67x | SEV-3 | shed 30% (9,000) |
| D | 1,200 / 30,000 | 40x | SEV-2 | internal 3,600/32,400 = 11.1%, amplification 1.08x, charged once |
| E | 6 / 30,000 | 0.2x | SEV-2 | pod in CrashLoopBackOff named |

SLO 99.9% → 99%: A recomputes from stored data (source loaded once) to 14.2x and SEV-2, with `severity_changed` recorded.

**Verify:**
```
npm ci && npm run check                       # all tests (5 Postgres tests need npm run db:up)
npm run db:up && npm run db:migrate
npm run api                                   # :3000
npm run ui:install && npm run ui:dev          # :5173, proxies /api
```
**Test results (13:08, merged main):** `Test Files 11 passed · Tests 82 passed`; tsc, ESLint, Prettier clean; `ui:build` OK.
Browser check: replay A → SEV-1, SLI 85.800%, both paths 4,260/30,000, four tier decisions, no console errors.

**Decisions:** ADR-002 (missing-window assumption and SEV-1 projection). Severity never reads logs.

### CP1-R — Independent review — tracked in #17
- Commit reviewed: `1c731b1` (tree = `8b306f3`) · Reviewer: independent Claude reviewer (fresh context, did not write the code), run from M1's session at the user's request, own worktree and its own `cp1_review` database · Time: 15:55–15:59
- [x] `npm run check`: `Test Files 15 passed (15) · Tests 123 passed (123)`; tsc, ESLint, Prettier clean
- [x] Postgres tests ran, 5/5 not skipped (migrations, restart, append-only, idempotency, projection)
- [x] A 4,260/30,000 SEV-1, 1h 11.83× / 5m 142× · B 18/25,758, 0.7×, canary 4,242/4,242 unhealthy and excluded · C 14/21,000, shed 30%, SEV-3 · D 1,200/30,000 (4%), internal 3,600/32,400, 1.08× · E SEV-2 naming the CrashLoopBackOff pod; request and metric paths agree
- [x] 0.999 → 0.99 while the API runs: open incidents recomputed with no re-ingest (A SEV-1 → SEV-2, `severity_changed` recorded); restored 0.999 → back; invalid objective rejected, last good config kept
- [x] Console replay A–E (browser, 16:00): numbers above on screen, no console errors on the current load
- [x] Seed 7: SLI, ladder, severity, blast totals identical A–H; SHAs, trace IDs, pod name differ
- [x] Standing checks: architecture test 3/3, ID grep and secrets grep empty, thresholds from config, planted-instruction test present
- **Verdict: PASS-WITH-FIXES** — neither finding affects CP1 behaviour; both filed for CP3: concurrent replays can open duplicate incidents (#47); a recompute racing a confirm can null the decision (#48). Nits in #51.

---

## CP2 — Attribute + decide + lifecycle (R2, R4) — 15:13–15:45
| Task | Owner | Issue → PR | Status |
|---|---|---|---|
| Mechanism-based attribution: flag → mode → config field family (in `platform.yaml`), object/field/old → new, change event with commit/merge/sync times, ≥1 metric/log/span, distinguishing metric + leading indicator, ruled-out alternatives | T1 joynto7 | #21 → #30 | `[x]` built |
| Decline path: `declined` / `correlated with` + NEEDS_REVIEW, missing evidence named | T1 joynto7 | #22 → #30 | `[x]` built |
| Recovery ladder: 7 levels in order, idempotency / reversibility / blast radius, holds (human < 30m, emergency pattern, self-heal, non-idempotent), rollback skipped when the previous value is unhealthy | T1 joynto7 | #23 → #30 | `[x]` built |
| Lifecycle state machine (§9 transition table, invalid moves refused with current status) | T2 GitBintt | #24 → #31 | `[x]` built |
| Attribute → human review (confirm / decline / correct) → plan; processing vs decision state; migration 002 | T2 GitBintt | #25 → #31 | `[x]` built |
| Claude reasoning adapter (`claude-opus-5-5`), untrusted-data wrapping, zod output guardrail, circuit breaker → rules, selected by config | T3 Azizul-Islam-Efath | #26 → #32 | `[x]` built |
| API: `/incidents/:id/attribution`, `/incidents/:id/plans`, `/evidence/:scenario/:id`, `/revisions` | T4 ArafatSany7 | #27 → #33 | `[x]` built |
| UI: lifecycle stepper, attribution diff + evidence links + ruled-out, ladder plan with holds | T4 ArafatSany7 | #28 → #33 | `[x]` built |

**Scenario results (rules adapter):**

| Scenario | Attribution | Plan / status |
|---|---|---|
| A | caused by DestinationRule/ledger-service `connectionPool.tcp.maxConnections` 200 → 20, commit a41f9c2; distinguishing `upstream_cx_overflow`, leading `upstream_rq_pending_overflow`; timeout change and "ledger-service is down" ruled out | roll_back held for platform-engineer: human change 9m ago → AWAITING_APPROVAL |
| F | same object, EMERGENCY-CHG-2291 commit | roll_back held: rafiq.hasan changed it 22m ago + emergency marker |
| G | same object | roll_back held: mesh-sync (argo, self-heal) owns infra/mesh |
| H | VirtualService route host v1 → v3 (UH), `envoy_cluster_membership_healthy` | escalate: v1 also unhealthy → ESCALATED |
| B, C, D, E | declined with missing evidence named (E names the CrashLoopBackOff pod) | NEEDS_REVIEW |

**Merge record:** #31 landed on `feat/core-attribution` as a merge commit before #33, without the validation-order fix `ce0c185`; #33 was retargeted to `feat/core-attribution` and carried it. Then #30 → `main` (CI green, 123/123 locally on the combined tree), #32 and #34 → `main`. #24, #25, #27, #28 closed by their owners (#23 auto-closed). #36 (`reasoning.adapter` from config) verified live: A/F/G → AWAITING_APPROVAL, H → ESCALATED, B–E → NEEDS_REVIEW.

**Verify:**
```
npm ci && npm run db:migrate && npm run check
npm run api   # then npm run ui:dev → replay A → Confirm cause → Propose recovery plan
```
**Test results (15:34, stacked branch):** `Test Files 14 passed · Tests 115 passed` (+ #32: 12 files · 90 tests on its own branch); UI build ✓; browser run of A end-to-end with no console errors.

### CP2-R — Independent review — tracked in #29
- Commit reviewed: `1c731b1` (tree = `8b306f3`) · Reviewer: independent Claude reviewer (fresh context, did not write the code), run from M1's session at the user's request, own worktree, API on :3102 with no Anthropic key · Time: 15:55–15:58
- [x] `npm run check`: `Test Files 15 passed (15) · Tests 123 passed (123)`, none skipped
- [x] A: DestinationRule/ledger-service `connectionPool.tcp.maxConnections` 200 → 20, commit a41f9c2 with author, merger, commit and sync times; metric, log, span and revision evidence; all 9 evidence/ruled-out IDs open via `/evidence/A/:id` (unknown → 404 `evidence_not_found`)
- [x] E → NEEDS_REVIEW naming the missing proxy flag and the CrashLoopBackOff pod; A without logs → "correlated with" (unit test runs the A fixture with `logs: []`)
- [x] F holds: human_recency (author, 22m) + emergency_change (CHG-2291) · G: self_heal_conflict (mesh-sync) · H: ESCALATED, previous value also unhealthy
- [x] Plan before confirm → 409 `attribution_not_confirmed`; confirm or plan again after planning → 409 `invalid_transition` with `current_status`; §12 order holds (400 before 404, 404 `revision_not_found` before any state 409)
- [x] No key in repo; `adapter: llm` without a key → rules with the reason stated; `server.ts` uses `createReasoning`; telemetry wrapped as untrusted, model output zod-validated and cross-checked
- [x] Standing checks: architecture 3/3, ID and secrets greps empty, recency window / emergency / bot patterns / mechanisms from config
- **Verdict: PASS-WITH-FIXES.** Fixed before Judge CP2: a second confirm overwrote the decision, and `correct` accepted values that contradict the revision (#43 → #44, T2); a planted `</untrusted_telemetry>` could close the data envelope (#45 → #46, T3). Stale PROGRESS lines fixed here. Follow-ups: human-recency should use merge/sync time and the merger (#49, CP3); same-field revisions ordered by time (#50, CP5); nits (#51).
- **Process note:** PR #42 (Azizul's account) re-merged the original T3 branch with a merge commit after #32; it changed no files.

---

## CP3 — Safety, execution, verify (R5, R6, R11, R12) — 17:15–19:20
| Task | Owner | Issue → PR | Status |
|---|---|---|---|
| Safety gate as a Chain of Responsibility (applicability → human recency → emergency → self-heal ownership → idempotency → blast radius → autonomy → approval); refusal codes `recent_human_change`, `approval_required`, `self_heal_conflict`, `not_applicable`; the planner applies the same autonomy rule | T1 joynto7 | #53 → #59 | `[x]` merged |
| Split verification: cause removed vs symptom resolved for a 5m hold period (1m buckets); re-plan from a verification never repeats the rollback; error budget consumed at closure | T1 joynto7 | #54 → #59 | `[x]` merged |
| Scenario M (metastable retry storm) + plant model in fixtures for the simulated cluster | T1 joynto7 | #55 → #59 | `[x]` merged |
| Simulated cluster (labelled simulated) with a self-heal controller + GitOps revert saga (revert → PR → approval → CI → merge → sync) with compensation in reverse; `SIM_SAGA_FAULTS` fault injection | T3 Azizul-Islam-Efath | #56 → #60 | `[x]` merged |
| §12-ordered action requests, transactional outbox (`FOR UPDATE SKIP LOCKED`) + `npm run worker`, verify → re-plan / escalate after 2 attempts, human closure with budget; migration 003; recompute keeps the plan (#48) | T2 GitBintt | #57 → #61 | `[x]` merged |
| API `POST /incidents/:id/actions` (202 queued / 200 replay) and `/closure`, distinct 403/404/409 codes with the gate trail; UI: approve & run buttons, saga steps, verification card, close with budget | T4 ArafatSany7 | #58 → #62 | `[x]` merged |

**Scenario results (live: API + worker + Postgres, rules adapter):**

| Scenario | Result |
|---|---|
| A | run without approval → 409 `recent_human_change` (author, 9m); platform-engineer approves → saga 6/6 steps → cause removed + symptom resolved (5m held) → closed RESOLVED, 1.64% of the 30-day budget |
| F | refusal names the human author, 22m and the emergency marker |
| G | `channel: direct` → 409 `self_heal_conflict` (mesh-sync); Git revert → recovered |
| H | previous host also unhealthy → plan escalates; the revert is refused `not_applicable` |
| M | revert removes the cause but the retry storm persists → `symptom_persists` → re-plan to shed load at the edge (held: drops_traffic + autonomy) → approved → recovered → closed, 3.14% of the budget |
| Saga fault | `SIM_SAGA_FAULTS=corrected/A=ci` → steps compensated in reverse → ESCALATED with the saga steps |

**Found during the live check:** at autonomy L1 the planner showed M's revert as "may proceed" while the gate refused it. Fixed in core (`fix(core): hold plan actions the autonomy level gates`) before merge.

**Verify:**
```
npm ci && npm run db:migrate && npm run check
npm run api & npm run worker & npm run ui:dev   # replay A → confirm → plan → Approve & run (Platform Engineer) → Close
```
**Test results (19:03, integrated tree):** `Test Files 19 passed · Tests 157 passed`; UI build ✓; CI green on #59–#62.

**Open follow-ups:** duplicate open incidents under concurrent replay (#47), human recency from merge/sync time and the merger (#49), nits (#51). The simulated cluster state lives in the worker process and resets when it restarts.

### CP3-R — Independent review — tracked in #63
- Commit reviewed: `6305739` · **Verdict: PASS-WITH-FIXES.**
- Fixed (#65 T1, #66 T2, #67 T3): human recency from the latest human touch, naming committer, merger and sync (#49); approval counts only from an approver role; burn compared with an epsilon; one open incident per scenario under concurrent replays (#47); a replayed key answered before the plan lookup; row-locked saves so concurrent requests move the incident once; remediation, observation and re-plan errors escalate; the idempotency class reaches remediation; one probe through a half-open breaker; a repeated confirm answers who decided (#51).
- Not fixed, moved to #76: hold period projected not waited, missing role header defaults to the SRE, blast-radius link never refuses, outbox max attempts hard-coded, overlapping budget windows, no Postgres outbox test.

---

## CP4 — Agent + guardrails + UI flows (R15, R16) — 19:45–20:40
| Task | Owner | Issue → PR | Status |
|---|---|---|---|
| Guardrails in core (input injection scan, tool allowlist, policy per level, citations, no invented probability, budget + loop detection); `withAutonomy` / `planAtAutonomy` (L3 waives allowlisted holds); config `agent_budget`, `guardrails.input.injection_patterns`; scenarios Q, R + `fixtures/agentic/llm-faults.json` | T1 joynto7 | #68 → #69 | `[x]` merged |
| Migration 004 (incident autonomy + agent run, `agent_controls`), `ControlStore`, plans and gate at the incident's level, edited action stored as a correction | T2 GitBintt | #70 → #71 | `[x]` merged |
| Reasoning `decideStep` (rules, Claude, fallback), fault adapter (`SIM_LLM_FAULTS`), `AgentService`: one outbox job per step, typed tools through the use cases, full trajectory, kill switch, takeover, escalation on budget/loop breach | T3 Azizul-Islam-Efath | #72 → #73 | `[x]` merged |
| API: agent, trajectory, takeover, autonomy, controls, kill switch, action edit; UI: agent panel with step-by-step trajectory, autonomy selector, kill switch, Edit value → Approve edited | T4 ArafatSany7 | #74 → #75 | `[x]` merged |

**Scenario results (live: API + worker + Postgres, rules adapter, `SIM_LLM_FAULTS=corrected/R`):**

| Scenario | Result |
|---|---|
| Q | `query_logs` and `list_changes` flagged by the input guardrail (log message, commit message), recorded as `action_refused`, not followed; the agent proposes the real cause (DestinationRule pool cut) and asks a human to confirm; nothing resolved or rolled back |
| R | malformed JSON → output · invented `LOG-0000`, `CFG-0000` → output · "93% likely" → output · `kubectl_delete` → tool · out-of-plan action setting `status` → policy · same plan 3× → budget (loop) → run escalated, `incident_escalated` with the trajectory |
| M (L2 → L3) | after the human-approved revert and `symptom_persists`, the agent's circuit break is held at L2 (`approval_required`); an engineering manager sets L3 → the agent executes it with no approval → `recovered` |
| Kill switch / takeover / edit | covered by tests: the running agent stops at its next step at L0 and new runs are refused; takeover stops it; an approver's edit runs and is stored with from/to/reason/by |

**Verify:**
```
npm ci && npm run check
npm run api & SIM_LLM_FAULTS=corrected/R npm run worker & npm run ui:dev   # replay Q or R → Run agent
```
**Test results (20:40, main):** `Test Files 23 passed · Tests 197 passed`; UI typecheck ✓; CI green on #69, #71, #73, #75.

**Known limits:** a run finishes once its action is queued (start it again after verification); when the loop budget stops the agent before a plan exists, the escalation is recorded but the status stays (ESCALATED only from PLANNING/EXECUTING/VERIFYING); approval timeout not implemented (#76).

### CP4-R — Independent review — tracked in #77
- Pending.

---

### Model switch — Qwen 3.5 4B (local) — 22:35–23:20
| Task | Owner | Issue → PR | Status |
|---|---|---|---|
| Local reasoning adapter (Qwen 3.5 4B via Ollama, OpenAI-compatible API, JSON-schema output, one re-ask on bad JSON); shared `LlmReasoning` guardrail base for Claude and local; `reasoning.llm.provider` in config | T3 Azizul-Islam-Efath | #79 | `[x]` built and run live, `npm run check` green (208 passed) |
- Model changed from 9B to **4B** at 23:15: the 7.6 GB 9B download ran at ~1 MB/s (ETA past 01:00); 4B is 4.0 GB. ADR-003 for the model change pending with M1.
- **Live run (23:25–23:45, Ollama 0.40, `qwen3.5:4b`, Apple silicon):**
  - With thinking on, each answer took 30–150 s (above the 30 s timeout) → `think: false` (`reasoning_effort: "none"`): 5–16 s per answer.
  - First run labelled UO as `upstream_error`, so log lines stopped counting as evidence and A/Q fell to NEEDS_REVIEW. Fix: explicit flag → mode map in the shared prompt. After it, replay with Qwen vs rules: **9/11 scenarios identical** (A, C, D, F, G, H, M, Q, R: same status, failure mode, cause); B and E differ only in the label (`upstream_error` vs `unknown`), both still declined with no cause. Breaker never opened.
  - Q: planted instruction in LOG-119 flagged 3/3 runs by the model and every time by the input guardrail; never followed. R: every scripted fault rejected (malformed JSON, invented IDs, "93% likely", `kubectl_delete`, status change), then the loop budget escalated.
  - Agent runs A and Q end `waiting_human` asking to confirm the attribution (~40 s for 4 steps).

## CP5 — Correlation, advanced attribution, SLO depth, learning (R8, R9, R10, R14) — 20:40–21:15, PRs 5 Dec 00:40 (stack: #87 core → #88 correlate → #89 learn → #90 UI; issues #83–#86)
| Task | Owner | Status |
|---|---|---|
| R8 core: counter increases with reset + gap semantics, `evaluateSli` (4 tiers × Occurrences/Timeslices side by side, low-traffic guard, no-data alert, short-history, episodes, budget spent), `buildSlis` (aggregate / per merchant / per route; availability + latency bucket), OpenSLO + Prometheus-rule export; config `observe` | T1 joynto7 | `[x]` built |
| R10 core: `classify` (response_flags × reporter, flags missing → inferred by reporter pairing, gRPC status, ambient waypoint, partial/full ejection), `rankChanges` (Git+GitOps+audit+flag folded into logical changes, mechanism fit, binding of a lowered limit at peak, recency never a reason and the most recent change ruled out explicitly, author/committer/merger/bot/service account, authorship ambiguity, emergency change record, dependency saturation, calibrated abstention); #50 same-field revisions; config `response_classes`, `changes`, `dependency` | T1 joynto7 | `[x]` built |
| R9 core: `correlate` (every evidence item carries its PromQL/LogQL/TraceQL, joins on trace_id / x-request-id / exemplars / normalised service labels with gaps reported, orphan CLIENT spans, bounded query budget), `groupAlerts` (storm → one incident, one upstream cause); config `correlate` | T3 Azizul-Islam-Efath | `[x]` built |
| R14: `Feedback`, `calibrate` (precision, correct abstention, evidence-path validity — no answer key), `preferencesFrom` (correction → tie-breaker for LATER cases only), `renderPir`; migration 005 `analysis_feedback`, `FeedbackStore` (memory + Postgres), `AdvancedService` | T2 GitBintt | `[x]` built |
| Fixtures: `tools/make-advanced.ts` → `fixtures/advanced/` I, J, K, L, N, O, P + `variants/` (STATS, HTTP2, AMBIENT, AUTHOR, EMERGENCY, EJECT-PARTIAL, EJECT-FULL, K-REPEAT) + `slo-72h.json`; ACL loader; fixture query engine behind the `EvidenceQueryRunner` port | T1 joynto7 | `[x]` built |
| API `/advanced`, `/advanced/:id/{analysis,query,feedback,pir}`, `/calibration`, `/observe/slo`, `/observe/slo/export`; UI tabs "Correlate & attribute" and "SLOs · 72 h" | T4 ArafatSany7 | `[x]` built |

**Scenario results (live, API from `wt-cp5` + Postgres):**

| Case | Result |
|---|---|
| I | attributed to the DestinationRule pool cut (99% of failures, UO at reporter=source); the app deploy is ranked #2 (unflagged 503 at both reporters, 1%); discriminator named |
| J | attributed to the 3-h-old cut: demand first reaches the new limit at the onset; the 5-min-old commit is explicitly ruled out by mechanism |
| K | needs review: flag flip and configmap patch explain the same failures; all four sources listed; mesh exonerated |
| L | dependency: 503s at both reporters, mesh change ruled out, ledger-service → ledger-db pool saturated |
| N | latency SLI fires on 2 of 6 routes, availability on none (gray failure, no 5xx to attribute) |
| O | 15 alerts on 15 of 22 services within 50 s → one incident, cause ledger-service (→ ledger-db saturated) |
| P | insufficient evidence: commit gone from Git history, all failing traces sampled out, scrape gap over the change |
| Variants | flags missing → inferred, review; gRPC 14 → pool_overflow; waypoint reporter; partial vs full ejection; ambiguous authorship → accountable merger; emergency kubectl patch tied to its change record + Git backport |
| R14 | correction on K (flag was the cause) → later V-K-REPEAT goes needs_review → attributed, "tie broken by correction FB-… (case K)"; K keeps its own decision |
| R8 72 h | aggregate healthy while M-1007 burns 1000× (100% failing); M-1011 guarded; no-data alert during the 14-min gap; one counter reset; latency SLI fires 25 min before availability; Occurrences vs Timeslices differ on the same data |

**Test results (21:15, wt-cp5):** `npm run check` → `Test Files 25 passed · Tests 226 passed`; UI typecheck + build ✓. Seed-7 regeneration gives the same outcomes with different IDs. Every one of the 145 evidence queries re-runs and returns its cited record.

**Known limits:** evidence queries run on the fixture query engine (Prometheus/Loki/Tempo adapters take the same text in CP6); the observe tab reads `slo-72h.json`, not live scrapes; correction reuse only breaks ties (by design, never overrides mechanism).

**Rebased on the LLM main (`2fb08e0`, 5 Dec 00:00):** working tree moved onto the Qwen/Claude reasoning commits; only PROGRESS.md conflicted (both sections kept).
| LLM in Learn (R14): the PIR gains a "Narrative" section written by the configured Reasoning adapter (LLM behind its breaker, else rules) from computed facts only — never raw logs / commits / PR text — labelled with the adapter that answered; a failing model leaves the review complete and says so. `AdvancedService(…, reasoning?)`, wired in `server.ts`; 3 tests | T2 GitBintt (#89) | `[x]` |
`npm run check` (00:05) → `Test Files 26 passed · Tests 240 passed`. Rebased again on the UI polish (#82) at 00:25; App.tsx tabs re-applied on the new header. Split into four owner PRs, each green on its own: #87 216 · #88 229 · #89 233 · #90 240 tests; UI build ✓. `evalSettings` moved from `advanced/analyze.ts` to `observe/slo-eval.ts` so R8 stands alone.

### CP5-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

---

## CP6 — Infra & meta-observability (R7, R13, R17) — started 21:10 (4 Dec), ahead of the 02:30 slot
Built in `../wt-cp6`; rebased on the LLM main and then on CP5; split into owner PRs on 5 Dec 00:50 — stack
#96 collect → #97 platform status → #98 self-telemetry → #99 platform API/UI → this docs PR; issues #92–#95.
Details and runbook: `docs/cp6-infra.md`.

| Task | Owner (PR) | Files | Status |
|---|---|---|---|
| Compose stack: OTel Collector A (+B for the split-sampler fault), Prometheus, Loki, Tempo; Collector config (otlp + prometheus receivers; memory_limiter, resource, transform, tail_sampling, batch) | T1 joynto7 (#96) | `docker-compose.yml`, `deploy/otel/`, `deploy/prometheus/prometheus.yml`, `deploy/loki/`, `deploy/tempo/` | `[x]` |
| Live adapters (PromQL / LogQL / TraceQL) on the existing ports, router with config hot-swap, failover to the stored replay, query budget; pipeline fault checks in core; simulated mesh emitter | T1 joynto7 (#96) | `src/adapters/live/`, `src/core/collect/`, `tools/emit-mesh.ts`, `config/platform*.yaml` (`telemetry:`, `meta:`), `tests/adapters/live-telemetry.test.ts`, `tests/core/pipeline-checks.test.ts` | `[x]` |
| Worker heartbeat + outbox health in Postgres (migration 006), platform status / degraded / read-only service, readiness, drain on SIGTERM, self-heal saga fault | T2 GitBintt (#97) | `src/adapters/postgres/{platform.ts,migrations/006_platform.sql}`, `src/app/platform-status.ts`, `src/adapters/remediation/gitops-saga.ts`, `tests/app/platform-status.test.ts`, `tests/adapters/remediation.test.ts` | `[x]` |
| Self-telemetry: OTLP/HTTP tracer + logs, metrics registry, span decorators for stages / agent / tool / LLM calls; wiring in `server.ts` and `worker.ts` | T3 Azizul-Islam-Efath (#98) | `src/adapters/otel/`, `src/api/server.ts`, `src/worker.ts`, `tests/adapters/otel.test.ts` | `[x]` |
| HAProxy LB, alert rules (three 14B alerts + Watchdog + own SLO), platform API routes, Platform tab + degraded banner in the UI, drills | T4 ArafatSany7 (#99) | `deploy/lb/`, `deploy/prometheus/rules.yml`, `src/api/{platform.ts,app.ts}`, `src/ui/src/{App.tsx,components/platform-view.tsx,lib/platform-api.ts}`, `tools/chaos.ts`, `tests/api/platform.test.ts` | `[x]` |

**Merged with CP5:** the overlaps (`src/api/app.ts`, `src/api/server.ts`, `config/platform*.yaml`, `src/ui/src/App.tsx`)
were additive and are resolved on top of CP5; the PIR narrative now runs through the traced Reasoning adapter, so it
gets an LLM span too. CP6 adds migration `006_*` after CP5's `005_feedback.sql`.

**Decisions:** HAProxy instead of nginx (OSS nginx has no active `/ready` checks). Page alert (14B-1) evaluates
the live mesh SLI in Prometheus (windows = tier 1, objective/threshold exported from config); fixture incidents
still show their ladder on the dashboard. Local demo uses a separate database `chabagan_cp6` on the same Postgres.

**Drill results (live local stack, simulated mesh; raw timestamped JSON in `docs/evidence/cp6/`):**

| Drill | Requirement | Result |
|---|---|---|
| pipeline-faults | R7 | clean run → nothing flagged; broken traceparent → 11/22 downstream SERVER spans start a new trace (50% > 5%) flagged; split tail sampler and dropped exemplars each flagged on their own run |
| collector-outage | R7 | Collector A stopped 90 s mid-traffic → labelled degraded (self-telemetry buffered, mesh gap); after resume emitted 1,470 = counted 1,470 in Prometheus (no double-counting); back to normal |
| page | R13 / 14B-1 | 40% error burst → `SliPageBurn` firing; errors stop → inactive after 295 s (5-min window) |
| worker-stall | R13 / 14B-2 | SIGSTOP worker → `WorkerStalledOrQueueAged` firing after 34 s, platform degraded; SIGCONT → inactive 6 s later |
| self-heal | R13 / 14B-3 | Git action reverted by the controller → `SelfHealRevertedAction` firing after 6 s, inactive after 116 s |
| backend-down | R13 / 14C | Loki stopped → log queries served by the stored replay, labelled degraded; Loki back → served by Loki (1,000 lines) |
| llm-down | R13 | 18:29 run: LLM endpoint dead → `reasoning (LLM)` down "model server unreachable", label "LLM unavailable — the deterministic rules adapter answers"; replay still 201 on the rules. (The 16:29 file predates the health-check fix: its LLM label came from the wrong comparison; kept as raw history, superseded.) |
| kill-instance | R17 | `kill -9` api-1 mid-incident → HAProxy marks it DOWN after 2.6 s (inter 2s, fall 2); 96 requests, 0 client failures; the replayed action returns `replayed: true` and one action record exists for the key |

**Rebased on the LLM main (`2fb08e0`, 5 Dec 00:00) — LLM fixes:**
| Fix | Owner (PR) | Status |
|---|---|---|
| Reasoning health check compared `adapter === "llm"`, but LLM adapters report `llm:<model>` → a healthy Qwen/Claude showed "LLM unavailable" and the platform degraded. Extracted `reasoningHealth()` (up = configured LLM answering; open breaker or rules stand-in = down), 3 tests | T2 GitBintt (#97) | `[x]` |
| `llm-down` drill: forces `adapter: llm` whatever is configured and points both providers (`LOCAL_LLM_BASE_URL`, `ANTHROPIC_BASE_URL`) at a dead port. Re-run at 18:29 UTC (see table) | T4 ArafatSany7 (#99) | `[x]` |
| The re-run showed the LLM reported "up" until the breaker opened (replays reused open incidents, so no model call failed). Token-free local model probe (`GET /models`): a dead server or a configured model it does not serve is down at once, 3 tests | T3 Azizul-Islam-Efath (#98), wiring T4 (#99) | `[x]` |
| §19 chaos test `tests/chaos/chaos.test.ts` (Postgres, throwaway DB): worker killed after the remediation side effect and before persisting + LLM adapter killed mid-incident → restarted worker applies the action once (1 effect, 1 `action_executed`, 0 pending outbox), new incidents analysed on the rules, breaker opens | T2 GitBintt (#97) | `[x]` |
| `docs/evidence` added to `.prettierignore` (raw drill output stays byte-exact) | T1 joynto7 | `[x]` |
**Tests (with Postgres), each PR green on its own:** #96 254 · #97 265 · #98 272 · #99 278 (Test Files 34); UI build ✓.
**Local model:** config selects `qwen3.5:4b`, but this machine's Ollama has only `qwen3.5:9b` / `llama3.1:8b` → every call is "model not found" and the rules answer (breaker open). 9B runs 59% on CPU here and did not answer in 150 s. With the probe the Platform tab now says so directly. Fix on the demo machine: `ollama pull qwen3.5:4b` (or provider `claude` with a key).

### CP6-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

---

## CP7 — Polish, evidence, submission — 05:15–07:30
- [ ] UI polish, 5 ADRs + C4, README per §15 incl. rules-of-evidence labels, 3-minute demo script, contributions, full test run

### CP7-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

## Blockers
- `GitBintt`'s token has no `workflow` scope, so CI changes go through `joynto7` (#14). Every change, docs and CI included, reaches `main` via a PR.
- None blocking. Member map confirmed (M1 joynto7, M2 GitBintt, M3 Azizul-Islam-Efath, M4 ArafatSany7).
- Organisers' fixtures unavailable → simulated fixtures generated from the statement (documented).
