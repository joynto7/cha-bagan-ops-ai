import { findMerchant } from "../lib/merchants.mjs";
import { assertAmount, formatAmount, round2 } from "../lib/money.mjs";

export async function payout(input) {
  const merchant = findMerchant(input.merchantId);
  const amount = round2(Number(input.amount));
  assertAmount(amount);
  const receipt = input.receipt ? formatAmount(input.amount) : null;
  return { merchantId: merchant.id, amount, status: "queued", receipt };
}
