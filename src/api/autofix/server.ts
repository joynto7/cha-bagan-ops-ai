/**
 * AutoFix API process — `npm run autofix:api` (default http://127.0.0.1:3100/autofix).
 * Runs beside the incident API (`npm run api`, port 3000) and shares nothing but the config folder.
 * With AUTOFIX_WATCH=1 it also runs the worker loop in-process (handy for a one-terminal demo).
 */
import { createServer } from "node:http";
import { composeAutofix } from "./compose.js";
import { autofixHandler } from "./routes.js";
import { startWorker } from "../../app/autofix/worker-loop.js";

const app = composeAutofix();
const server = createServer(
  autofixHandler({ service: app.service, source: app.source, settings: app.settings }),
);
const port = Number(process.env["AUTOFIX_PORT"] ?? 3100);
const host = process.env["HOST"] ?? "127.0.0.1";
server.listen(port, host, () => {
  const s = app.settings();
  console.log(
    `AutoFix API on http://${host}:${port}/autofix — repo ${app.repoDir}, autonomy ${s.domain.autonomy}, source ${app.source.name}, PRs ${app.changeRequests.name}`,
  );
});

const worker =
  process.env["AUTOFIX_WATCH"] === "1"
    ? startWorker(
        app.service,
        app.source,
        () => app.settings().errorSource.pollIntervalMs,
        (m) => console.log(m),
      )
    : null;

const shutdown = () => {
  worker?.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
