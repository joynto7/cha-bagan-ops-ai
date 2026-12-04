# CHA-BAGAN OPS AI

Agentic AI incident commander for a service mesh — it decides whether an SLO is actually burning, attributes
the failure to a specific configuration change, proposes a safe recovery, and refuses to act when a human or a
second controller already owns the outcome. Built for the MU CSE Fest 2026 AI Builders Hackathon (Agentic AI &
Autonomous Systems · FinTech). Kolapata Pay and every service, person and record here are fictional.

> Status: **CP1 Observe + blast radius**. Sections marked _(CPx)_ are filled in as checkpoints land — see `PROGRESS.md`.

## Setup
Requirements: Node.js ≥ 22, npm, Docker (for Postgres).
```bash
npm ci
cp .env.example .env        # local values only; .env is git-ignored
npm run db:up               # Postgres 16 on localhost:5432
npm run check               # typecheck + lint + tests
ollama pull qwen3.5:4b      # local reasoning model (~4 GB); without it the rules adapter answers
```

## Configuration
- `config/platform.yaml` — every judge-tunable value: SLO objective and window, the four burn tiers,
  exclusion rules, 30-minute human-recency window, `EMERGENCY-` pattern, self-heal interval, agent budgets,
  autonomy defaults, reasoning adapter. `config/platform.example.yaml` is the placeholder copy.
- `.env` — secrets and connection strings only (see `.env.example`).

## Startup commands
```bash
npm run db:up && npm run db:migrate   # Postgres 16 + schema
npm run api                           # REST API on http://127.0.0.1:3000 (hot-reloads config/platform.yaml)
npm run ui:install && npm run ui:dev  # operator console on http://localhost:5173 (proxies /api)
```
_(CP3)_ worker.

## Demo roles
On-Call SRE · Platform Engineer · Service Owner · Engineering Manager — chosen in the console's role switcher
and sent as `x-demo-role`. There is no real authentication; the `agent` and `system` roles cannot be claimed by
a client.

## Data reset / seed
```bash
npm run fixtures                    # regenerate fixtures/ and fixtures/corrected/ (default seed)
npm run fixtures -- --seed 7        # different IDs/SHAs, same arithmetic (anti-hardcoding check)
```
_(CP2+)_ database reset and scenario replay commands.

## AI approach
Model: **Qwen 3.5 4B** (open weights, run locally with Ollama), reached through its OpenAI-compatible API
(`reasoning.llm.provider: local`, `base_url`, `model` in `config/platform.yaml`). Claude (`claude-opus-5-5`) stays
available with `provider: claude`. Both share one guardrail layer (`src/adapters/reasoning/llm-reasoning.ts`):
telemetry goes in as untrusted data, answers are constrained by a JSON schema and validated with zod against the
input (cited IDs must exist, owners must be listed services) — never repaired. The local adapter asks once more
for an answer that is not valid JSON. Any failure trips a circuit breaker and the deterministic rules adapter
answers instead, saying so. Rules, not the model, decide SLO arithmetic, safety gating and approval. Thinking is off for the local model
(`think: false`): on Qwen 3.5 4B it made each answer take 30–150 s. Observed limitation: without an explicit
Envoy flag → failure-mode map in the prompt the 4B model labelled UO as `upstream_error`; with the map its
replays match the rules adapter on 9 of 11 scenarios.

## Fixtures (rules of evidence: **simulated**)
The organisers' `fixtures/` package was not available to the team, so `tools/make-fixtures.ts` generates the
eight baseline scenarios from the statement's own specification (Appendix A format and record counts, §13
behaviour, Appendix B signals). `fixtures/corrected/` applies the §17 errata (Part II reading). The platform
never imports the generator and hard-codes nothing from it; the loader reads the official compact format, so
the organisers' files can replace these unchanged.
One documented deviation: scenario D carries a sixth metric series, `http_requests_total{attempt="retry"}`
(2,400), so the metric path can reproduce the corrected 3,600 / 32,400 = 11.1% (§17) that the request
rows already show.

## External dependencies
Runtime: `zod`, `yaml`, `fastify`, `pg`, `@anthropic-ai/sdk` (Claude reasoning adapter). Model: Qwen 3.5 4B
(Alibaba Qwen team, Apache-2.0) served by Ollama (MIT), used unmodified over HTTP. Dev: `typescript`, `tsx`, `vitest`, `eslint`, `typescript-eslint`,
`prettier`, `@types/node`, `@types/pg`. Console (`src/ui`): `react`, `react-dom`, `@tanstack/react-query`,
`recharts`, `tailwindcss`, `@tailwindcss/vite`, `vite`, `@vitejs/plugin-react`, shadcn/ui components (copied into
`src/ui/src/components/ui`) with `shadcn`, `radix-ui`, `lucide-react`, `class-variance-authority`,
`cn`, `tw-animate-css`, `@fontsource-variable/geist`. Infrastructure (docker images): `postgres:16-alpine`,
`otel/opentelemetry-collector-contrib:0.116.1`, `prom/prometheus:v3.1.0`, `grafana/loki:3.3.2`,
`grafana/tempo:2.6.1`, `haproxy:3.0-alpine` (CP6; see `docs/cp6-infra.md`). The OTLP exporter and metrics
registry for the platform's own telemetry are written in-house (`src/adapters/otel/`).

## Attribution
All application code written by the team during the event with AI coding assistance (allowed by rulebook §6.1).
Open-source libraries listed above are used under their respective licences. _(Updated per checkpoint.)_

## Known limitations
_(CP7)_

## Rules of evidence (§14D)
_(CP7)_ Environment, workload, steps, expected vs observed, logs/metrics, limitations — each result labelled
implemented / simulated / measured / proposed.

## Team and contributions
| Member | GitHub | Track |
|---|---|---|
| Joynto Ghosh (owner, integrator) | `joynto7` | T1 Domain core |
| Sumaiyea Binte Faruque | `GitBintt` | T2 App / persistence / safety |
| Azizul Islam | `Azizul-Islam-Efath` | T3 Agent / AI / guardrails |
| Arafat Sany | `ArafatSany7` | T4 UI / API |

Owner per task and the issue → PR trail: `PROGRESS.md`.

## Frozen commit
_(08:00, 5 Dec)_ `git tag freeze` → hash recorded here.
