import assert from "node:assert/strict";
import { test } from "node:test";
import { webhook } from "../src/routes/webhook.mjs";

test("accepts a structured provider event", async () => {
  assert.deepEqual(await webhook({ body: { type: "charge.succeeded" } }), {
    accepted: true,
    type: "charge.succeeded",
  });
});
