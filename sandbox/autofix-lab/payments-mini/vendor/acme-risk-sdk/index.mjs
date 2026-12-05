// Vendored third-party SDK (fictional). Not our code: AutoFix must not patch it.
export class RiskSdkError extends Error {
  constructor(message) {
    super(message);
    this.name = "RiskSdkError";
  }
}

export function score(txn) {
  return { score: txn.amount > 50000 ? 0.7 : 0.1, version: "1.4.2" };
}
