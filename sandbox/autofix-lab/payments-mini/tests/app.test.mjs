import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/app.mjs";

test("client errors keep their status, unknown routes are 404", async () => {
  assert.equal((await handle("quote", { merchantId: "M-1002", amount: -1 })).status, 400);
  assert.equal((await handle("nope", {})).status, 404);
});
