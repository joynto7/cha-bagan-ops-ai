import assert from "node:assert/strict";
import { test } from "node:test";
import { quote } from "../src/routes/quote.mjs";

test("quotes a standard-tier merchant in its own currency", async () => {
  const q = await quote({ merchantId: "M-1002", amount: 1000 });
  assert.deepEqual(q, {
    merchantId: "M-1002",
    currency: "BDT",
    amount: 1000,
    fee: 18,
    total: 1018,
    risk: null,
  });
});

test("rejects a non-positive amount as a client error", async () => {
  await assert.rejects(quote({ merchantId: "M-1002", amount: 0 }), (err) => err.status === 400);
});

test("unknown merchant is a 404", async () => {
  await assert.rejects(quote({ merchantId: "M-9999", amount: 10 }), (err) => err.status === 404);
});
