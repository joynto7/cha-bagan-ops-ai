import assert from "node:assert/strict";
import { test } from "node:test";
import { settle } from "../src/routes/settle.mjs";

test("an empty settlement totals zero", async () => {
  assert.deepEqual(await settle({ merchantId: "M-1001", items: [] }), {
    merchantId: "M-1001",
    count: 0,
    total: 0,
  });
});
