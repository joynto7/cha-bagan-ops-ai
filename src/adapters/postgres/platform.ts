/**
 * Platform state in the shared store (R13/R17): worker heartbeats and outbox health. Every API
 * instance reads the same rows, so any instance can report worker and queue state.
 */
import type { Db } from "./db.js";

export interface WorkerHeartbeat {
  readonly workerId: string;
  readonly startedAt: string;
  readonly beatAt: string;
  readonly ageSeconds: number;
  readonly processed: number;
}

export interface OutboxStats {
  readonly depth: number;
  readonly oldestAgeSeconds: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly retrying: number;
}

export class PgPlatformState {
  constructor(private readonly db: Db) {}

  async beat(workerId: string, processed: number, pid: number) {
    await this.db.query(
      `INSERT INTO worker_heartbeats (worker_id, started_at, beat_at, processed, pid)
       VALUES ($1, now(), now(), $2, $3)
       ON CONFLICT (worker_id) DO UPDATE SET beat_at = now(), processed = $2, pid = $3`,
      [workerId, processed, pid],
    );
  }

  /** The freshest heartbeat of any worker (null when no worker has ever run). */
  async latestHeartbeat(): Promise<WorkerHeartbeat | null> {
    const { rows } = await this.db.query<{
      worker_id: string;
      started_at: Date;
      beat_at: Date;
      age: string;
      processed: string;
    }>(
      `SELECT worker_id, started_at, beat_at, EXTRACT(EPOCH FROM now() - beat_at) AS age, processed
       FROM worker_heartbeats ORDER BY beat_at DESC LIMIT 1`,
    );
    const r = rows[0];
    return r
      ? {
          workerId: r.worker_id,
          startedAt: r.started_at.toISOString(),
          beatAt: r.beat_at.toISOString(),
          ageSeconds: Number(r.age),
          processed: Number(r.processed),
        }
      : null;
  }

  async outboxStats(): Promise<OutboxStats> {
    const { rows } = await this.db.query<{
      depth: string;
      oldest: string | null;
      succeeded: string;
      failed: string;
      retrying: string;
    }>(
      `SELECT
         count(*) FILTER (WHERE processed_at IS NULL) AS depth,
         EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE processed_at IS NULL)) AS oldest,
         count(*) FILTER (WHERE processed_at IS NOT NULL AND last_error IS NULL) AS succeeded,
         count(*) FILTER (WHERE processed_at IS NOT NULL AND last_error IS NOT NULL) AS failed,
         count(*) FILTER (WHERE processed_at IS NULL AND attempts > 0) AS retrying
       FROM outbox`,
    );
    const r = rows[0]!;
    return {
      depth: Number(r.depth),
      oldestAgeSeconds: r.oldest === null ? 0 : Number(r.oldest),
      succeeded: Number(r.succeeded),
      failed: Number(r.failed),
      retrying: Number(r.retrying),
    };
  }
}
