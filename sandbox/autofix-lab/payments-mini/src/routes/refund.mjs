import { ledgerUrl } from "../lib/config.mjs";
import { paymentsFor } from "../lib/ledger.mjs";
import { assertAmount, round2 } from "../lib/money.mjs";

export async function refund(input) {
  const payments = paymentsFor(input.merchantId);
  if (payments.length === 0) {
    throw Object.assign(new Error("no payment to refund"), { status: 409 });
  }
  let total = 0;
  for (let i = 0; i < payments.length; i++) {
    total += payments[i].amount;
  }
  total = round2(total);
  assertAmount(total);
  return {
    merchantId: input.merchantId,
    refundable: total,
    count: payments.length,
    ledger: ledgerUrl().host,
  };
}
