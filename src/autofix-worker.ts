/**
 * AutoFix worker process — `npm run autofix:worker`. Polls the configured error source (log file or
 * Loki), analyses new signatures, and judges the monitor window of merged fixes.
 */
import { composeAutofix } from "./api/autofix/compose.js";
import { startWorker } from "./app/autofix/worker-loop.js";

const app = composeAutofix();
const s = app.settings();
console.log(
  `AutoFix worker: source ${app.source.name}, every ${s.errorSource.pollIntervalMs / 1000}s, autonomy ${s.domain.autonomy}`,
);
const worker = startWorker(
  app.service,
  app.source,
  () => app.settings().errorSource.pollIntervalMs,
  (m) => console.log(m),
);
const stop = () => {
  worker.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
