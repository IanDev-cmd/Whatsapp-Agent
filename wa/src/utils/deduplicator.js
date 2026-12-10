const TTL_MS = 10 * 60 * 1000;
const seen = new Map();

/** Returns true if this id was already processed; otherwise records it. */
export function isDuplicate(id) {
  const now = Date.now();
  // Map keeps insertion order, so expired entries are always at the front.
  for (const [key, expires] of seen) {
    if (expires > now) break;
    seen.delete(key);
  }
  if (seen.has(id)) return true;
  seen.set(id, now + TTL_MS);
  return false;
}
