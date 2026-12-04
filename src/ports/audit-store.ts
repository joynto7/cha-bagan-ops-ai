/** Driven: append-only event store + outbox (Postgres in production, in-memory in tests). */
import type { HistoryEvent } from "../core/index.js";

export interface AuditStore {
  /** Append events atomically; the outbox rows are written in the same transaction (CP3). */
  append(events: readonly HistoryEvent[]): Promise<void>;
  history(entityId: string): Promise<readonly HistoryEvent[]>;
  /** Idempotency registry shared by every API instance (R17). */
  recallIdempotent(key: string): Promise<unknown | null>;
  rememberIdempotent(key: string, outcome: unknown): Promise<void>;
}
