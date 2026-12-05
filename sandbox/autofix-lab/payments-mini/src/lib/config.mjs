// Production reads the ledger endpoint from the environment (no default on purpose).
export function ledgerUrl() {
  return new URL(process.env.LEDGER_BASE_URL);
}
