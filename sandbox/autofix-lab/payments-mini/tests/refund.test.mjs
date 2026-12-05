import assert from "node:assert/strict";
import { test } from "node:test";
import { refund } from "../src/routes/refund.mjs";

process.env.LEDGER_BASE_URL ??= "http://ledger.test:8080";

test("a merchant without payments has nothing to refund (409)", async () => {
  await assert.rejects(refund({ merchantId: "M-1003" }), (err) => err.status === 409);
});
