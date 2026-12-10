// In-memory: pending payments are lost on restart. Use a database in production.
const TTL_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 3;
const payments = new Map();
const attempts = new Map();

export const paymentStore = {
  save(id, record) { payments.set(id, { ...record, status: 'pending' }); },
  get(id) { return payments.get(id); },
  /** Atomically take a pending payment so repeat callbacks are ignored. */
  claim(id) {
    const record = payments.get(id);
    if (!record || record.status !== 'pending') return null;
    record.status = 'processing';
    return record;
  },
  setStatus(id, status) {
    const record = payments.get(id);
    if (record) record.status = status;
  },
  /** A completed payment should not count against the spam limit. */
  clearAttempts(userId, phone) {
    attempts.delete(`user:${userId}`);
    attempts.delete(`phone:${phone}`);
  },
  /** Limits prompts per WhatsApp user and per target phone, so the bot can't be used to spam. */
  allowAttempt(userId, phone) {
    const now = Date.now();
    const keys = [`user:${userId}`, `phone:${phone}`];
    const recent = keys.map((k) => (attempts.get(k) ?? []).filter((t) => now - t < WINDOW_MS));
    if (recent.some((list) => list.length >= MAX_PER_WINDOW)) return false;
    keys.forEach((k, i) => attempts.set(k, [...recent[i], now]));
    return true;
  },
};

setInterval(() => {
  const now = Date.now();
  for (const [id, p] of payments) if (now - p.createdAt > TTL_MS) payments.delete(id);
  for (const [k, list] of attempts) if (list.every((t) => now - t >= WINDOW_MS)) attempts.delete(k);
}, WINDOW_MS).unref();
