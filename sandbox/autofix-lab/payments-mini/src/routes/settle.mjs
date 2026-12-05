import { assertAmount, round2 } from "../lib/money.mjs";

export async function settle(input) {
  const items = input.items ?? [];
  const total = round2(items.map((item) => Number(item.amount)).reduce((a, b) => a + b, 0));
  assertAmount(total);
  return { merchantId: input.merchantId, count: items.length, total };
}
