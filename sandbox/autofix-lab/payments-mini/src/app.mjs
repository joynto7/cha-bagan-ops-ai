// Request dispatcher. Errors carrying a 4xx `status` are client errors and answered as such;
// anything else is a 500 — the class of failure that burns the SLO and that AutoFix exists for.
import { payout } from "./routes/payout.mjs";
import { quote } from "./routes/quote.mjs";
import { refund } from "./routes/refund.mjs";
import { settle } from "./routes/settle.mjs";
import { webhook } from "./routes/webhook.mjs";

const ROUTES = { quote, refund, settle, payout, webhook };

export async function handle(route, input) {
  const fn = ROUTES[route];
  if (!fn) return { status: 404, body: { error: `no route ${route}` } };
  try {
    return { status: 200, body: await fn(input ?? {}) };
  } catch (err) {
    const status = Number(err?.status ?? err?.statusCode);
    if (status >= 400 && status < 500) return { status, body: { error: err.message } };
    return { status: 500, body: { error: "internal error" }, error: err };
  }
}
