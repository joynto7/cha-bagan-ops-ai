# CHA-BAGAN OPS AI

An AI incident commander for a service mesh. It checks whether an SLO is really burning, traces the failure
to the configuration change behind it, proposes a safe recovery, and holds back when a human or another
controller already owns the fix.

MU CSE Fest 2026 · AI Builders Hackathon · Agentic AI & Autonomous Systems (FinTech). Kolapata Pay and every
service, person and record here are fictional.

## Run it

Needs Node.js ≥ 22, npm and Docker.

```bash
npm ci && npm run ui:install
cp .env.example .env                   # local values only, git-ignored
npm run db:up && npm run db:migrate    # Postgres 16 + schema
npm run api                            # API     → http://127.0.0.1:3000
npm run worker                         # applies and verifies actions (outbox)
npm run ui:dev                         # console → http://127.0.0.1:5173
```

Optional: `ollama pull qwen3.5:4b` for the local model (without it the rules adapter answers) and
`npm run obs:up` for the OpenTelemetry, Prometheus, Loki and Tempo stack (`docs/cp6-infra.md`).

## Use it

1. Open **Incidents**, pick a scenario (A–R) and press **Replay**.
2. Read the SLI, burn ladder and blast radius, then confirm or correct the **Attribution**.
3. Under **Response**, propose a recovery plan and approve or run an action. The worker applies it and verifies
   that both the cause and the symptom are gone.
4. Close the incident. Every step lands in the **Timeline**.

Other views: **Correlate & attribute** (advanced cases), **SLOs · 72 h** and **Platform** (dependencies,
alerts, pipeline). Keys 1–4 switch views. The role switcher (On-Call SRE, Platform Engineer, Service Owner,
Engineering Manager) sends `x-demo-role`; there is no real login.

## Configure

- `config/platform.yaml`: SLO target and window, burn tiers, exclusion rules, 30-min human-recency window,
  `EMERGENCY-` pattern, self-heal interval, agent budgets, autonomy defaults, reasoning model. The API reloads
  it live, and **Recompute** re-evaluates stored data with the new values.
- `.env`: secrets and connection strings only.

## Commands

| Command                                | What it does                                          |
| -------------------------------------- | ----------------------------------------------------- |
| `npm run check`                        | typecheck + lint + tests                              |
| `npm run fixtures -- --seed 7`         | regenerate fixtures with new IDs, same arithmetic     |
| `npm run chaos -- <drill>`             | fault drill (`page`, `worker-stall`, `self-heal`, …)  |
| `npm run autofix:api` / `autofix:lab`  | autofix service and lab (see `AUTOFIX_README.md`)     |
| `npm run db:down`                      | stop Postgres                                         |

## How the AI is used

The default model is **Qwen 3.5 4B**, run locally with Ollama. Claude (`claude-opus-5-5`) is available with
`provider: claude`. Telemetry is passed in as untrusted data, never as instructions. Answers must match a JSON
schema and cite records that exist, or they are rejected. Any failure trips a circuit breaker, and the
deterministic rules adapter answers instead and says so. SLO arithmetic, safety gating and approvals are
decided by rules, never by the model.

## Evidence and fixtures

The organisers' fixtures were not available, so `tools/make-fixtures.ts` generates the scenarios from the
problem statement; results built on them are labelled **simulated**. `fixtures/corrected/` applies the §17
errata. One deviation: scenario D carries an extra `http_requests_total{attempt="retry"}` series (2,400) so the
metric path reproduces 3,600 / 32,400 = 11.1%. Drills and measurements: `docs/evidence/`. Design decisions:
`docs/adr/`.

## Team

| Member                           | GitHub               | Track                         |
| -------------------------------- | -------------------- | ----------------------------- |
| Joynto Ghosh (owner, integrator) | `joynto7`            | T1 Domain core                |
| Sumaiyea Binte Faruque           | `GitBintt`           | T2 App / persistence / safety |
| Azizul Islam                     | `Azizul-Islam-Efath` | T3 Agent / AI / guardrails    |
| Arafat Sany                      | `ArafatSany7`        | T4 UI / API                   |

Task owners and the issue → PR trail are in `PROGRESS.md`.

## Attribution

All application code was written by the team during the event, with AI coding assistance (rulebook §6.1).
Open-source software used under its licences:

- **Runtime:** `zod`, `yaml`, `fastify`, `pg`, `@anthropic-ai/sdk`; Qwen 3.5 4B (Alibaba Qwen team,
  Apache-2.0) served unmodified by Ollama (MIT).
- **Console:** `react`, `react-dom`, `@tanstack/react-query`, `recharts`, `tailwindcss`, `@tailwindcss/vite`,
  `vite`, `@vitejs/plugin-react`, shadcn/ui (copied into `src/ui/src/components/ui`), `shadcn`, `radix-ui`,
  `lucide-react`, `class-variance-authority`, `cn`, `tw-animate-css`, `@fontsource-variable/geist`.
- **Dev:** `typescript`, `tsx`, `vitest`, `eslint`, `typescript-eslint`, `prettier`, `@types/node`,
  `@types/pg`.
- **Infrastructure images:** `postgres:16-alpine`, `otel/opentelemetry-collector-contrib:0.116.1`,
  `prom/prometheus:v3.1.0`, `grafana/loki:3.3.2`, `grafana/tempo:2.6.1`, `haproxy:3.0-alpine`. The platform's
  own OTLP exporter and metrics registry are written in-house (`src/adapters/otel/`).

## Frozen commit

`git tag freeze` → hash recorded here.
