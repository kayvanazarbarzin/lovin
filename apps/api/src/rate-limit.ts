// Per-process request limit per client address for public routes (recording links, short links,
// lead forms). Counts reset each minute; a flood of new addresses is refused once `maxClients`
// are counted in the minute, so the map stays bounded.
export function clientRateLimit(options: { perMinute: number; maxClients?: number }) {
  const maxClients = options.maxClients ?? 10_000;
  const counts = new Map<string, number>();
  let minute = 0;
  return (address: string) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) {
      minute = now;
      counts.clear();
    }
    const requests = (counts.get(address) ?? 0) + 1;
    if (requests > options.perMinute || (!counts.has(address) && counts.size >= maxClients))
      return false;
    counts.set(address, requests);
    return true;
  };
}
