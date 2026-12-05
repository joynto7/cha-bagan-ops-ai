import { score } from "../../vendor/acme-risk-sdk/index.mjs";
import { getRate } from "../lib/fx.mjs";
import { findMerchant } from "../lib/merchants.mjs";
import { assertAmount, round2 } from "../lib/money.mjs";

const FEE_BPS = { standard: 180, gold: 150, platinum: 120 };

export async function quote(input) {
  const merchant = findMerchant(input.merchantId);
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw Object.assign(new Error("amount must be a positive number"), { status: 400 });
  }
  const currency = input.currency ?? "BDT";
  const target = input.targetCurrency ?? currency;
  const rate = target === currency ? 1 : getRate(currency, target);
  const converted = round2(amount * rate);
  assertAmount(converted);
  const feeBps = FEE_BPS.standard;
  const fee = round2((converted * feeBps) / 10000);
  const risk = input.riskCheck ? score({ amount: converted, device: input.device }) : null;
  return {
    merchantId: merchant.id,
    currency: target,
    amount: converted,
    fee,
    total: round2(converted + fee),
    risk,
  };
}
