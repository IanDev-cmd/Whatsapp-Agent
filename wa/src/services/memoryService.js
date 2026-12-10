// Async interface so it can be swapped for Redis or a database without touching callers.
const MAX_TURNS = 20;
const TTL_MS = 60 * 60 * 1000;
const HANDOVER_MS = 30 * 60 * 1000;
const sessions = new Map();
const handovers = new Map();

export const memory = {
  async getHistory(userId) {
    const session = sessions.get(userId);
    if (!session || session.expires < Date.now()) return [];
    return [...session.turns];
  },
  async append(userId, role, text) {
    const turns = await this.getHistory(userId);
    turns.push({ role, parts: [{ text }] });
    let recent = turns.slice(-MAX_TURNS);
    while (recent.length && recent[0].role !== 'user') recent = recent.slice(1);
    sessions.set(userId, { turns: recent, expires: Date.now() + TTL_MS });
  },
  async setHandover(userId, on) {
    if (on) handovers.set(userId, Date.now() + HANDOVER_MS);
    else handovers.delete(userId);
  },
  async inHandover(userId) {
    return (handovers.get(userId) ?? 0) > Date.now();
  },
};

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expires < now) sessions.delete(id);
  for (const [id, expires] of handovers) if (expires < now) handovers.delete(id);
}, 5 * 60 * 1000).unref();
