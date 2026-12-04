# ADR-001 — Language, frameworks and the shared store

- Status: accepted (4 Dec 2026, CP0) · Deciders: team, approved by the user before CP0

## Context
The statement requires a hexagonal core with 10 ports, ≥2 API instances behind a load balancer sharing
idempotency keys and an outbox (R17), a separate worker, event sourcing for history and agent trajectories,
JSON-schema validation of model output (R16), and an operator UI judged for UX. 22 hours, 4 students, every
member must explain their own code.

## Decision
- **TypeScript everywhere** (strict, ESM, Node ≥22): core, ports, adapters, API, worker and UI share types;
  one language for the whole team to explain.
- **Fastify 5** for the REST API (schema validation, `inject` for tests, cheap `/health` and `/ready`).
- **zod** at every boundary: API bodies, fixture ACL, config, LLM output.
- **PostgreSQL 16** (docker compose) via `pg` with plain SQL migrations — one shared store for the event
  log, projections, transactional outbox and idempotency registry, so any API instance can serve any request.
  A per-instance SQLite file would break R17.
- **Worker** = separate Node process claiming outbox rows with `SELECT … FOR UPDATE SKIP LOCKED`; no broker.
- **React 19 + Vite + Tailwind v4 + shadcn/ui** for the operator console; TanStack Query polling.
- **Vitest** for all tests; architecture boundary test uses the TypeScript compiler API to read imports.
- **Reasoning**: Claude `claude-opus-5-5` via `@anthropic-ai/sdk` behind the `Reasoning` port, with a
  deterministic rules adapter and a fault adapter; switched by `config/platform.yaml` only.

## Consequences
- Domain code in `src/core` stays dependency-free and unit-testable; the boundary test fails the build otherwise.
- Postgres must be running for integration tests (`npm run db:up`); unit tests use in-memory adapters.
- Python-only libraries are unavailable; nothing in the requirements needs one.
- Rejected: Python/FastAPI backend (two languages, Python 3.15 wheel risk on the team PC); SQLite (not shared
  across instances); a message broker (not required by §14, more to operate).
