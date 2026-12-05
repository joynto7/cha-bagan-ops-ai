# payments-mini (AutoFix lab service — fictional)

A deliberately small Kolapata Pay service used to *simulate live code errors*. The AutoFix simulator
(`npm run autofix:sim` at the repo root) copies it into a scratch git repository, ships a "bad deploy"
from `../scenarios/*.json`, drives production-like traffic with `scripts/workload.mjs`, and feeds the
resulting error logs (real V8 stack traces) to AutoFix.

It provides the three resources AutoFix needs from any real service:
- `npm test` — the regression suite (`node --test`, zero dependencies)
- `scripts/replay.mjs <event.json>` — the replay harness: exit 1 = the request still fails with a 5xx
- structured error logs with `release`, `route`, sanitised `input` and `err.stack` (`scripts/workload.mjs`)
