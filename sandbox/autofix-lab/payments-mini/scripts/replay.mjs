// Replay harness (resource R4 in AUTOFIX.md): re-runs ONE captured production request in isolation.
//   node scripts/replay.mjs <event.json>      event = { route, input }
// Exit 0: the request was answered (2xx–4xx). Exit 1: it failed with a 5xx / uncaught error (defect).
// Exit 2: the harness itself could not run (bad input file) — never counted as reproduced.
import { readFileSync } from "node:fs";

process.env.LEDGER_BASE_URL ??= "http://ledger.replay.internal:8080";

let event;
try {
  event = JSON.parse(readFileSync(process.argv[2], "utf8"));
} catch (err) {
  console.error(`replay: cannot read event file: ${err.message}`);
  process.exit(2);
}
const { handle } = await import("../src/app.mjs");
const res = await handle(event.route, event.input);
if (res.status >= 500) {
  console.error(`replay: ${event.route} -> ${res.status}`);
  if (res.error) console.error(res.error.stack ?? String(res.error));
  process.exit(1);
}
console.log(`replay: ${event.route} -> ${res.status}`);
