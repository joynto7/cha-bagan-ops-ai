/**
 * The AutoFix worker loop: poll the error source → analyse new signatures above the noise floor →
 * check the monitor window of merged fixes. One tick at a time (no overlap); a failing tick is logged
 * and retried on the next interval, never in a tight loop.
 */
import type { ErrorSource } from "../../ports/autofix.js";
import type { AutofixService } from "./autofix-service.js";

export interface WorkerHandle {
  stop(): void;
  tick(): Promise<void>;
}

export function startWorker(
  service: AutofixService,
  source: ErrorSource,
  intervalMs: () => number,
  log: (m: string) => void,
  lookbackMs = 60 * 60_000,
): WorkerHandle {
  let cursor = Date.now() - lookbackMs;
  let running = false;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const until = Date.now();
      // Overlap one interval: events are de-duplicated by id, late log lines are not lost.
      const polled = await service.poll(source, new Date(cursor - intervalMs()), new Date(until));
      cursor = until;
      if (polled.added > 0) log(`autofix: ${polled.added} new error event(s) from ${source.name}`);
      for (const run of await service.analyzePending())
        log(
          `autofix: ${run.id} ${run.status} — ${run.decision?.outcome ?? ""}${run.decision?.code ? ` (${run.decision.code})` : ""}`,
        );
      for (const run of await service.list())
        if (run.status === "MONITORING") {
          const r = await service.monitor(run.id);
          if (r.status !== "MONITORING") log(`autofix: ${r.id} ${r.status}`);
        }
    } catch (err) {
      log(`autofix worker tick failed: ${(err as Error).message}`);
    } finally {
      running = false;
    }
  };

  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, intervalMs());
  };
  void tick().then(schedule);
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    tick,
  };
}
