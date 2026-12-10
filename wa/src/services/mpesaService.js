import { env } from '../config/env.js';
import { paymentStore } from './paymentStore.js';

const cfg = env.mpesa;
let cached = { token: null, expires: 0 };

export async function getAccessToken() {
  if (cached.token && Date.now() < cached.expires) return cached.token;
  const basic = Buffer.from(`${cfg.consumerKey}:${cfg.consumerSecret}`).toString('base64');
  const res = await fetch(`${cfg.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${basic}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Daraja auth failed: ${res.status}`);
  const { access_token: token } = await res.json();
  cached = { token, expires: Date.now() + 55 * 60 * 1000 };
  return token;
}

export function formatKenyanPhone(input) {
  let phone = String(input ?? '').replace(/[\s\-+]/g, '');
  if (/^0[17]\d{8}$/.test(phone)) phone = `254${phone.slice(1)}`;
  return /^254(7|1)\d{8}$/.test(phone) ? phone : null;
}

/** Daraja expects East Africa Time (UTC+3), YYYYMMDDHHmmss. */
function credentials() {
  const timestamp = new Date(Date.now() + 3 * 3600 * 1000).toISOString().replace(/\D/g, '').slice(0, 14);
  const password = Buffer.from(`${cfg.shortcode}${cfg.passkey}${timestamp}`).toString('base64');
  return { BusinessShortCode: cfg.shortcode, Password: password, Timestamp: timestamp };
}

async function daraja(path, body) {
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await getAccessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 401) cached = { token: null, expires: 0 };
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const sanitize = (value, max, fallback) =>
  String(value ?? '').replace(/[^a-zA-Z0-9 ]/g, '').trim().slice(0, max) || fallback;

export async function triggerStkPush({ phoneNumber, amount, accountReference, transactionDesc, whatsappUserId, orderId }) {
  const phone = formatKenyanPhone(phoneNumber);
  if (!phone) return { error: 'Invalid number. Ask for a Kenyan number like 07XXXXXXXX or 01XXXXXXXX.' };
  const value = Math.round(Number(amount));
  if (!Number.isFinite(value) || value < 1) return { error: 'Amount must be at least KES 1.' };
  if (value > cfg.maxAmount) return { error: `Amount exceeds the KES ${cfg.maxAmount} limit for chat payments.` };
  if (!paymentStore.allowAttempt(whatsappUserId, phone)) {
    return { error: 'Too many payment prompts. Wait 10 minutes before trying again.' };
  }

  const reference = sanitize(accountReference, 12, 'Payment').replace(/ /g, '');
  const description = sanitize(transactionDesc, 13, 'Payment');
  const callback = new URL(cfg.callbackUrl);
  callback.searchParams.set('token', cfg.callbackToken);

  // Never auto-retry: a retry could prompt the customer twice.
  const { ok, status, data } = await daraja('/mpesa/stkpush/v1/processrequest', {
    ...credentials(),
    TransactionType: cfg.transactionType,
    Amount: value,
    PartyA: phone,
    PartyB: cfg.till,
    PhoneNumber: phone,
    CallBackURL: callback.toString(),
    AccountReference: reference,
    TransactionDesc: description,
  });
  if (!ok || data.ResponseCode !== '0') {
    console.error('STK push rejected', status, data);
    return { error: data.errorMessage || data.ResponseDescription || 'M-Pesa could not send the prompt.' };
  }
  paymentStore.save(data.CheckoutRequestID, {
    whatsappUserId, orderId, phoneNumber: phone, amount: value,
    accountReference: reference, transactionDesc: description, createdAt: Date.now(),
  });
  return { ResponseCode: '0', CheckoutRequestID: data.CheckoutRequestID, phone, amount: value };
}

/** Ask Safaricom directly; callbacks are unsigned and can be forged. */
export async function queryStkStatus(checkoutRequestId) {
  const { data } = await daraja('/mpesa/stkpushquery/v1/query', {
    ...credentials(), CheckoutRequestID: checkoutRequestId,
  });
  return data.ResultCode === undefined ? null : String(data.ResultCode);
}
