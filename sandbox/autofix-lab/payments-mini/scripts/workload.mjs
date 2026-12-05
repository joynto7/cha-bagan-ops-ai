// Production traffic simulator for the AutoFix lab.
//   RELEASE=<sha> node scripts/workload.mjs <spec.json>
// spec = { seed, concurrency, requests: [{ route, input, repeat }] }
// Every 5xx is written to stdout as one pino-style JSON log line (level 50) with the real stack, the
// release and the sanitised input — exactly what a production logger ships to Loki/Elastic/Sentry.
import { readFileSync } from "node:fs";
import { handle } from "../src/app.mjs";

const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
let state = spec.seed ?? 7;
const rand = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32;

const queue = spec.requests.flatMap((r) => Array.from({ length: r.repeat ?? 1 }, () => r));
for (let i = queue.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [queue[i], queue[j]] = [queue[j], queue[i]];
}

const stats = { total: 0, ok: 0, client: 0, server: 0 };
const concurrency = Math.max(1, spec.concurrency ?? 1);
for (let i = 0; i < queue.length; i += concurrency) {
  const batch = queue.slice(i, i + concurrency);
  const results = await Promise.all(batch.map(async (r) => ({ r, res: await handle(r.route, r.input) })));
  for (const { r, res } of results) {
    stats.total++;
    if (res.status < 400) stats.ok++;
    else if (res.status < 500) stats.client++;
    else {
      stats.server++;
      const err = res.error ?? new Error("unknown");
      const who = r.input?.merchantName ?? r.input?.merchantId ?? "unknown";
      process.stdout.write(
        JSON.stringify({
          level: 50,
          time: Date.now(),
          service: "payments-mini",
          env: "production",
          release: process.env.RELEASE ?? null,
          route: r.route,
          status: res.status,
          traceId: Math.floor(rand() * 2 ** 52)
            .toString(16)
            .padStart(16, "0"),
          msg: `${r.route} failed for merchant ${who}`,
          input: r.input,
          err: { type: err.name, message: err.message, stack: err.stack },
        }) + "\n",
      );
    }
  }
}
process.stderr.write(`workload: ${JSON.stringify(stats)}\n`);
