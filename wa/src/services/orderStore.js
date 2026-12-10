// One order per uploaded file. In-memory: move to a database so paid orders survive restarts.
// status: awaiting -> paying -> paid -> delivered (or unverified)
import crypto from 'node:crypto';

const TTL_MS = 24 * 60 * 60 * 1000;
const orders = new Map();

export const orderStore = {
  create(fields) {
    const order = { ...fields, id: crypto.randomUUID(), status: 'awaiting', createdAt: Date.now() };
    orders.set(order.id, order);
    return order;
  },
  get(id) { return orders.get(id); },
  remove(id) { orders.delete(id); },
  latestAwaiting(userId) {
    return [...orders.values()].reverse().find((o) => o.userId === userId && o.status === 'awaiting');
  },
};

setInterval(() => {
  for (const [id, o] of orders) if (Date.now() - o.createdAt > TTL_MS) orders.delete(id);
}, 10 * 60 * 1000).unref();
