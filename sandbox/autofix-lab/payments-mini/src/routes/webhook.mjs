export async function webhook(input) {
  const event = input.body && typeof input.body === "object" ? input.body : {};
  return { accepted: true, type: event.type ?? "unknown" };
}
