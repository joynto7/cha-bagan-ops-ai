const MERCHANTS = new Map([
  ["M-1001", { id: "M-1001", name: "Cha Bagan Tea House", country: "BD", profile: { tier: "gold" } }],
  ["M-1002", { id: "M-1002", name: "Sylhet Spices", country: "BD", profile: { tier: "standard" } }],
  // Legacy merchant onboarded before profiles existed.
  ["M-1003", { id: "M-1003", name: "Kolapata Books", country: "BD" }],
  ["M-1004", { id: "M-1004", name: "Padma Electronics", country: "IN", profile: { tier: "platinum" } }],
]);

export function findMerchant(id) {
  const merchant = MERCHANTS.get(id);
  if (!merchant) throw Object.assign(new Error(`unknown merchant ${id}`), { status: 404 });
  return merchant;
}
