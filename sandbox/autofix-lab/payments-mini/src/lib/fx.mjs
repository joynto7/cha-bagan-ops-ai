const RATES = { "BDT:USD": 0.0084, "USD:BDT": 119.5, "BDT:INR": 0.71, "INR:BDT": 1.41 };

export function getRate(from, to) {
  if (from === to) return 1;
  const rate = RATES[`${from}:${to}`];
  if (rate === undefined) {
    throw Object.assign(new Error(`unsupported currency pair ${from}/${to}`), { status: 422 });
  }
  return rate;
}
