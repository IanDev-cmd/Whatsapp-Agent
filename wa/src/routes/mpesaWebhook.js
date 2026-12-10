import { Router } from 'express';
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { paymentStore } from '../services/paymentStore.js';
import { queryStkStatus } from '../services/mpesaService.js';
import { whatsappApi } from '../services/whatsappService.js';
import { memory } from '../services/memoryService.js';
import { sleep } from '../utils/text.js';
import { orderStore } from '../services/orderStore.js';
import { deliverOrder } from '../services/agentOrchestrator.js';

export const mpesaRouter = Router();

const hash = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest();

mpesaRouter.post('/', (req, res) => {
  if (!crypto.timingSafeEqual(hash(req.query.token), hash(env.mpesa.callbackToken))) {
    return res.sendStatus(403);
  }
  res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  handleCallback(req.body?.Body?.stkCallback).catch((e) => console.error('M-Pesa callback failed:', e));
});

async function confirmed(checkoutId) {
  for (const delay of [0, 5000, 10000]) {
    await sleep(delay);
    const code = await queryStkStatus(checkoutId).catch(() => null);
    if (code !== null) return code === '0';
  }
  return false;
}

async function handleCallback(callback) {
  const id = callback?.CheckoutRequestID;
  const record = id && paymentStore.claim(id);
  if (!record) return console.warn('Ignored unknown or repeat callback', id);
  const user = record.whatsappUserId;
  const order = record.orderId && orderStore.get(record.orderId);
  // Ignore the order link if a newer prompt has replaced this one and it failed.
  const current = order && order.checkoutId === id;

  if (Number(callback.ResultCode) !== 0) {
    paymentStore.setStatus(id, 'failed');
    if (current && order.status === 'paying') order.status = 'awaiting';
    const reasons = {
      1: 'Insufficient M-Pesa balance.',
      1032: 'The request was cancelled.',
      1037: 'The phone could not be reached or the prompt timed out.',
      2001: 'The M-Pesa PIN was incorrect.',
    };
    const reason = reasons[callback.ResultCode] ?? callback.ResultDesc;
    await memory.append(user, 'user', `[SYSTEM EVENT] Payment of KES ${record.amount} failed: ${reason}`);
    await memory.append(user, 'model', 'Noted.');
    return whatsappApi.sendButtons(user, `❌ *Payment not completed*\n${reason}`,
      [{ id: order ? `pay:${order.id}` : `retry:${id}`, title: 'Retry Payment' }]);
  }

  const items = Object.fromEntries((callback.CallbackMetadata?.Item ?? []).map((i) => [i.Name, i.Value]));
  const matches = Number(items.Amount) === record.amount && items.MpesaReceiptNumber;
  if (!matches || !(await confirmed(id))) {
    paymentStore.setStatus(id, 'unverified');
    if (current) order.status = 'unverified';
    console.error('Unverified success callback, reconcile manually:', id, items);
    return whatsappApi.sendText(user, '⏳ We are still confirming your payment. Please do not pay again yet.');
  }

  paymentStore.setStatus(id, 'paid');
  paymentStore.clearAttempts(user, record.phoneNumber);
  const deliver = order && ['awaiting', 'paying', 'unverified'].includes(order.status);
  if (deliver) order.status = 'paid';
  await memory.append(user, 'user',
    `[SYSTEM EVENT] Payment succeeded: KES ${items.Amount}, receipt ${items.MpesaReceiptNumber}, ref ${record.accountReference}, date ${items.TransactionDate}`);
  await memory.append(user, 'model', 'Payment confirmed.');
  await whatsappApi.sendText(user,
    `✅ *Payment Confirmed!*\n• *Amount:* KES ${items.Amount}\n• *Receipt:* ${items.MpesaReceiptNumber}\n• *Phone:* ${items.PhoneNumber ?? record.phoneNumber}\nThank you!`);
  if (deliver) await deliverOrder(order);
}
