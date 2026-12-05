import { ledgerUrl } from "./config.mjs";

const PAYMENTS = {
  "M-1001": [
    { id: "P-1", amount: 1200 },
    { id: "P-2", amount: 300.5 },
  ],
  "M-1002": [{ id: "P-3", amount: 75 }],
  "M-1003": [],
  "M-1004": [
    { id: "P-4", amount: 999.99 },
    { id: "P-5", amount: 10 },
    { id: "P-6", amount: 45.25 },
  ],
};

export function paymentsFor(merchantId) {
  const url = ledgerUrl();
  if (process.env.LEDGER_DOWN === "1") {
    throw Object.assign(new Error(`connect ECONNREFUSED 10.0.3.7:5432 (${url.host})`), {
      code: "ECONNREFUSED",
    });
  }
  return PAYMENTS[merchantId] ?? [];
}
