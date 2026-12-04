# PROGRESS.md — CHA-BAGAN OPS AI

Legend: `[ ]` TODO · `[~]` IN PROGRESS · `[x]` DONE · `[!]` BLOCKED. Times are BST (UTC+6).
Every checkpoint ends with an update here **and** a `CPx-R` review block for the second Claude account
(procedure in `REVIEW.md`). Checkpoints run one after another, each only after the user confirms it.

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
| CP1 Observe + blast radius (R1, R3) | 12:50–14:50 | `[ ]` |
| CP2 Attribute + decide + lifecycle (R2, R4) | 14:50–16:40 | `[ ]` |
| **Judge CP1** | **17:00** | |
| CP3 Safety, execution, verify (R5, R6, R11, R12) | 17:15–20:00 | `[ ]` |
| CP4 Agent + guardrails + UI flows (R15, R16) | 20:00–22:40 | `[ ]` |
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

## CP1 — Observe + blast radius (R1, R3) — 12:50–14:50
- [ ] Config loader (zod) + hot reload; SLO 99.9 → 99 recompute on stored data (T1)
- [ ] Exclusion strategies/specifications with self-explanations; per-rule removed count + SLI without each rule (T1)
- [ ] SLI from request path and metric path; off-edge services on internal metrics (T1)
- [ ] Burn ladder: 4 tiers, two windows + single-window rate, missing-long-window assumption stated (T1)
- [ ] Blast radius: affected services/routes, user-visible vs internal split, retry amplification, no double charge, no namespace widening (T1)
- [ ] Severity from measured impact + burn (E → SEV-2 with pod named) (T1)
- [ ] Canary health and shed rate reported (§17 #9) (T1)
- [ ] Fixture-backed telemetry adapters for MetricsQuery/LogQuery/TraceQuery/ChangeEvent (T2)
- [ ] UI shell: Vite + React + Tailwind + shadcn/ui, role switcher, incident list; API skeleton on IncidentCommand (T4)
- Scenarios: B, C, D, E unit tests; SLO recompute test

### CP1-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Reviewer: _…_ · Time: _…_
- [ ] `npm run check` output pasted · [ ] B/C/D/E behaviours observed · [ ] 99.9→99 recompute without re-ingest · [ ] Standing checks
- Verdict: _…_ · Findings: _…_

---

## CP2 — Attribute + decide + lifecycle (R2, R4) — 14:50–16:40
- [ ] Mechanism-based attribution: response_flags (UO/UC/UT/UH/URX/RL) × reporter, object/field/old/new/change event, ≥1 metric/log/span evidence, ≥1 ruled-out alternative (T1)
- [ ] Decline path: `cause_declined`, NEEDS_REVIEW naming missing evidence; "correlated with" wording (T1)
- [ ] Recovery ladder with idempotency class, reversibility, blast radius; never "restart" first (T1)
- [ ] State machine with exact §9 statuses + history events; Postgres event store + projections (T2)
- [ ] Reasoning port: rules adapter + first LLM adapter (log→failure mode, change intent) (T3)
- [ ] UI: incident detail with evidence links, diff + ruled-out viewer, stepper (T4)
- Scenarios: A, F unit tests; state-transition test asserting history

### CP2-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Reviewer: _…_ · Time: _…_
- [ ] `npm run check` output pasted · [ ] A attribution names DestinationRule/ledger-service maxConnections 200→20 + commit · [ ] decline path works · [ ] Standing checks
- Verdict: _…_ · Findings: _…_

---

## CP3 — Safety, execution, verify (R5, R6, R11, R12) — 17:15–20:00
- [ ] Chain-of-Responsibility safety gate; Command + Saga (simulated cluster + Git PR adapters) with compensations
- [ ] Transactional outbox, separate worker, idempotency + `action_replayed`; §12 validation order + three distinct 409s
- [ ] Split verification (`cause_removed` / `symptom_resolved`) with hold period; closure rules
- Scenarios: F, G, H, M; idempotency test; closure-refusal test

### CP3-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

---

## CP4 — Agent + guardrails + UI flows (R15, R16) — 20:00–22:40
- [ ] Bounded agent loop, typed allowlisted tools, trajectory logging, autonomy L0–L3, kill switch, human checkpoints
- [ ] Input/Tool/Output/Policy/Budget guardrails; fault adapter; circuit breaker → rules fallback
- [ ] UI: scenario runner, approvals, autonomy selector, trajectory replay
- Scenarios: Q, R; guardrail unit tests; L2-held / L3-executed test

### CP4-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

---

## CP5 — Correlation, advanced attribution, SLO depth, learning (R8, R9, R10, R14) — 23:15–02:30
- [ ] 72 h evaluator (resets, gaps + no-data alert, latency SLI, M-1007, low-traffic guard, Occurrences vs Timeslices, OpenSLO/Prom-rule export)
- [ ] Query-based evidence, joins, gap reporting; four change sources, ranking, author/merger/bot separation
- [ ] Calibration metrics, PIR generator, correction reuse
- Scenarios: I, J, K, L, N, O, P; "later decision changed" test

### CP5-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

---

## CP6 — Infra & meta-observability (R7, R13, R17) — 02:30–05:15
- [ ] OTel Collector + live adapters + fault injections + 90 s outage; self-telemetry, own SLO, dead-man's switch, three 14B alerts
- [ ] 2 API instances + nginx + worker; degraded read-only mode; adapter hot-swap by config
- Tests: chaos (worker, Collector, LLM), kill-instance, contract tests per port

### CP6-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

---

## CP7 — Polish, evidence, submission — 05:15–07:30
- [ ] UI polish, 5 ADRs + C4, README per §15 incl. rules-of-evidence labels, 3-minute demo script, contributions, full test run

### CP7-R — Independent review (second Claude account)
- Commit reviewed: _<sha>_ · Verdict: _…_ · Findings: _…_

## Blockers
- None for CP0. Member map confirmed (M1 joynto7, M2 GitBintt, M3 Azizul-Islam-Efath, M4 ArafatSany7).
- Organisers' fixtures unavailable → simulated fixtures generated from the statement (documented).
