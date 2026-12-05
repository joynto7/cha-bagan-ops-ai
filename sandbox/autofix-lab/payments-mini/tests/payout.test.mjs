import assert from "node:assert/strict";
import { test } from "node:test";
import { payout } from "../src/routes/payout.mjs";

test("queues a payout and formats the receipt", async () => {
  assert.deepEqual(await payout({ merchantId: "M-1002", amount: 1500, receipt: true }), {
    merchantId: "M-1002",
    amount: 1500,
    status: "queued",
    receipt: "1500.00",
  });
});
