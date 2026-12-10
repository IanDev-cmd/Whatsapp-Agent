import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

Object.assign(process.env, {
  META_VERIFY_TOKEN: 'verify', META_ACCESS_TOKEN: 't', META_PHONE_NUMBER_ID: '111', META_APP_SECRET: 'secret',
  GEMINI_API_KEY: 'k', MPESA_CONSUMER_KEY: 'k', MPESA_CONSUMER_SECRET: 's',
  MPESA_SHORTCODE: '600000', MPESA_TILL_NUMBER: '500000', MPESA_PASSKEY: 'p',
  MPESA_CALLBACK_URL: 'https://example.com/webhooks/mpesa/callback', MPESA_CALLBACK_TOKEN: 'cb',
});

// All outbound calls (Meta, Daraja, Gemini) are faked.
const realFetch = globalThis.fetch;
const sent = [];
const pushes = [];
let answerWithText = false;
const json = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, options) => {
  const u = String(url?.url ?? url);
  if (u.startsWith('http://127.0.0.1')) return realFetch(url, options);
  if (u.endsWith('/media1')) return json({ url: 'https://cdn.test/file', mime_type: 'image/jpeg', file_size: 10 });
  if (u === 'https://cdn.test/file') return new Response('img');
  if (u.includes('graph.facebook.com')) { sent.push(JSON.parse(options.body)); return json({}); }
  if (u.includes('/oauth/')) return json({ access_token: 'x' });
  if (u.includes('processrequest')) {
    pushes.push(JSON.parse(options.body));
    return json({ ResponseCode: '0', CheckoutRequestID: `ws_${pushes.length}` });
  }
  if (answerWithText) return u.includes('stkpushquery') ? json({ ResultCode: '0' })
    : json({ candidates: [{ content: { role: 'model', parts: [{ text: 'It is a cat.' }] } }] });
  if (u.includes('stkpushquery')) return json({ ResultCode: '0' });
  return json({ candidates: [{ content: { role: 'model', parts: [{ functionCall: {
    name: 'initiate_mpesa_stk_push', args: { phone_number: '0712345678', amount: 500 } } }] } }] });
};

const { app } = await import('../src/server.js');
const settle = () => new Promise((r) => setTimeout(r, 300));

test('verify, pay, receipt, duplicates', async (t) => {
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const ok = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=42`);
  assert.equal(await ok.text(), '42');

  const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '111' },
    messages: [{ from: '254700000000', id: 'wamid.1', type: 'text', text: { body: 'Pay 500 to 0712345678' } }] } }] }] });
  const sig = `sha256=${crypto.createHmac('sha256', 'secret').update(body).digest('hex')}`;
  const post = (s) => fetch(`${base}/webhook`, { method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': s } });
  assert.equal((await post('sha256=bad')).status, 401);
  await post(sig); await post(sig); await settle();
  assert.equal(sent.filter((m) => m.text?.body.includes('prompt sent')).length, 1);

  const callback = (token) => fetch(`${base}/webhooks/mpesa/callback?token=${token}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ Body: { stkCallback: { CheckoutRequestID: 'ws_1', ResultCode: 0,
      CallbackMetadata: { Item: [{ Name: 'Amount', Value: 500 }, { Name: 'MpesaReceiptNumber', Value: 'ABC123' }] } } } }) });
  assert.equal((await callback('wrong')).status, 403);
  await callback('cb'); await callback('cb'); await settle();
  assert.equal(sent.filter((m) => m.text?.body.includes('Payment Confirmed')).length, 1);
});

test('upload is answered only after payment', async (t) => {
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  answerWithText = true;
  sent.length = 0;
  const from = '254711111111';
  const message = async (m) => {
    const body = JSON.stringify({ entry: [{ changes: [{ value: {
      metadata: { phone_number_id: '111' }, messages: [{ from, ...m }] } }] }] });
    const sig = `sha256=${crypto.createHmac('sha256', 'secret').update(body).digest('hex')}`;
    await fetch(`${base}/webhook`, { method: 'POST', body,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig } });
    await settle();
  };
  const answered = () => sent.filter((m) => m.text?.body === 'It is a cat.').length;

  await message({ id: 'wamid.img', type: 'image', image: { id: 'media1' } });
  const quote = sent.find((m) => m.interactive);
  const pay = quote.interactive.action.buttons[0].reply;
  assert.equal(pay.title, 'Pay KES 50');
  assert.equal(answered(), 0);

  await message({ id: 'wamid.tap', type: 'interactive', interactive: { button_reply: pay } });
  assert.equal(pushes.at(-1).Amount, 50);
  assert.equal(answered(), 0);

  await fetch(`${base}/webhooks/mpesa/callback?token=cb`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ Body: { stkCallback: { CheckoutRequestID: `ws_${pushes.length}`, ResultCode: 0,
      CallbackMetadata: { Item: [{ Name: 'Amount', Value: 50 }, { Name: 'MpesaReceiptNumber', Value: 'XYZ' }] } } } }) });
  await settle();
  assert.equal(answered(), 1);
});
