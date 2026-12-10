import { env } from '../config/env.js';
import { whatsappApi } from './whatsappService.js';
import { memory } from './memoryService.js';
import { runConversation } from './geminiService.js';
import { triggerStkPush, queryStkStatus, formatKenyanPhone } from './mpesaService.js';
import { orderStore } from './orderStore.js';
import { paymentStore } from './paymentStore.js';

const queues = new Map();
const MEDIA = { image: 'photo', document: 'PDF', audio: 'audio', video: 'video' };
const SUPPORTED = {
  image: /^image\/(jpeg|png)$/,
  document: /^application\/pdf$/,
  audio: /^audio\/(ogg|mpeg|mp4|aac)$/,
  video: /^video\/(mp4|3gpp)$/,
};
const UNSUPPORTED = 'I can read text, JPG/PNG photos, PDFs, audio and MP4/3GP video.';
const PROMPT_WAIT_MS = 2 * 60 * 1000;

/** Run one user's work in order. */
function enqueue(userId, task) {
  const next = (queues.get(userId) ?? Promise.resolve())
    .then(task)
    .catch(async (err) => {
      console.error('Processing failed:', err);
      await whatsappApi.sendText(userId, 'Sorry, something went wrong. Please try again shortly.')
        .catch((e) => console.error(e.message));
    })
    .finally(() => { if (queues.get(userId) === next) queues.delete(userId); });
  queues.set(userId, next);
  return next;
}

export const handleMessage = (message) => enqueue(message.from, () => processMessage(message));
export const deliverOrder = (order) => enqueue(order.userId, () => fulfil(order));

/** Called only after payment. A failure leaves the order paid, so retrying is free. */
async function fulfil(order) {
  if (order.status !== 'paid') return;
  const label = MEDIA[order.type];
  const text = (order.caption || `Please respond to this ${label}.`).replace(/\[\s*SYSTEM/gi, '(user typed: system');
  try {
    const file = await whatsappApi.downloadMedia(order.mediaId);
    const history = await memory.getHistory(order.userId);
    const reply = await runConversation(history, [{ inlineData: file }, { text }]);
    await whatsappApi.sendText(order.userId, reply.text);
    order.status = 'delivered';
    await memory.append(order.userId, 'user', `[sent a ${label}] ${text}`);
    await memory.append(order.userId, 'model', reply.text);
  } catch (err) {
    console.error('Paid upload failed:', order.id, err);
    await whatsappApi.sendButtons(order.userId,
      `I received your payment but couldn't process your ${label}. Tap below to try again at no extra cost.`,
      [{ id: `pay:${order.id}`, title: 'Try again' }]);
  }
}

async function quoteUpload(message) {
  const { type, from: userId } = message;
  const media = message[type];
  const info = await whatsappApi.mediaInfo(media.id);
  if (!SUPPORTED[type].test(info.mimeType)) return whatsappApi.sendText(userId, UNSUPPORTED);
  if (info.tooLarge) return whatsappApi.sendText(userId, 'That file is too large. Please send one under 16 MB.');
  const price = env.prices[type];
  const order = orderStore.create({ userId, type, mediaId: media.id, caption: media.caption, price });
  return whatsappApi.sendButtons(userId,
    `Your ${MEDIA[type]} costs *KES ${price}*. Tap *Pay* for an M-Pesa prompt on this number, or reply with another Safaricom number. Text questions are free.`,
    [{ id: `pay:${order.id}`, title: `Pay KES ${price}` }, { id: `cancel:${order.id}`, title: 'Cancel' }]);
}

async function payOrder(userId, orderId, phone = userId) {
  const say = (text) => whatsappApi.sendText(userId, text);
  const order = orderStore.get(orderId);
  if (!order || order.userId !== userId) return say('That upload has expired. Please send the file again.');
  if (order.status === 'paid') return fulfil(order);
  if (order.status === 'delivered') return say('That upload is already paid for and answered.');
  if (order.status === 'unverified') return say('We are still confirming that payment. Please do not pay again.');
  if (order.status === 'paying') {
    if (Date.now() - order.promptedAt < PROMPT_WAIT_MS) return say('A prompt is already on its way. Check your phone.');
    // The callback may have been lost: ask Safaricom before charging again.
    const code = await queryStkStatus(order.checkoutId).catch(() => null);
    if (code === null) return say('We are still confirming the last prompt. Please try again in a minute.');
    if (code === '0') {
      order.status = 'paid';
      paymentStore.setStatus(order.checkoutId, 'paid');
      return fulfil(order);
    }
    paymentStore.setStatus(order.checkoutId, 'failed');
    order.status = 'awaiting';
  }
  if (!formatKenyanPhone(phone)) return say('Reply with the Safaricom number to charge, e.g. 07XXXXXXXX.');
  const result = await triggerStkPush({
    phoneNumber: phone, amount: order.price, accountReference: `UP${order.id.slice(0, 8)}`,
    transactionDesc: 'Upload', whatsappUserId: userId, orderId,
  });
  if (result.error) return say(`⚠️ ${result.error}`);
  Object.assign(order, { status: 'paying', checkoutId: result.CheckoutRequestID, promptedAt: Date.now() });
  return say(promptSentText(result));
}

const promptSentText = (r) =>
  `📲 M-Pesa prompt sent to *${r.phone}* for *KES ${r.amount}*. Please enter your M-Pesa PIN on your phone to complete payment.`;

async function toParts(message) {
  const { type } = message;
  if (type === 'text') return { text: message.text.body };
  if (type === 'interactive') {
    const i = message.interactive;
    const reply = i.button_reply ?? i.list_reply;
    if (reply) return { text: `${reply.title} (option id: ${reply.id})` };
    if (i.nfm_reply) return { text: `Submitted form: ${i.nfm_reply.response_json}` };
  }
  return { refuse: UNSUPPORTED };
}

function toolRunner(userId) {
  const done = (historyText) => ({ done: true, historyText });
  return async (name, args) => {
    switch (name) {
      case 'reply_with_buttons':
        await whatsappApi.sendButtons(userId, args.body, args.buttons);
        return done(`${args.body} [buttons: ${args.buttons.map((b) => b.title).join(', ')}]`);
      case 'reply_with_list':
        await whatsappApi.sendList(userId, args.body, args.button_label, args.rows);
        return done(`${args.body} [options: ${args.rows.map((r) => r.title).join(', ')}]`);
      case 'launch_whatsapp_flow':
        await whatsappApi.sendFlow(userId, args.body, args.button_label);
        return done(`${args.body} [form sent]`);
      case 'escalate_to_human': {
        const text = "I'm connecting you to a human agent. They'll follow up here. Send *bot* to return to me.";
        await memory.setHandover(userId, true);
        await whatsappApi.sendText(userId, text);
        console.log(`Handover requested by ${userId}: ${args.reason}`);
        if (env.humanAgent) {
          // Free-form sends only work if the agent messaged this number in the last 24h.
          await whatsappApi.sendText(env.humanAgent, `🙋 Handover from +${userId}: ${args.reason}`)
            .catch((e) => console.error('Agent notification failed:', e.message));
        }
        return done(text);
      }
      case 'initiate_mpesa_stk_push': {
        const result = await triggerStkPush({
          phoneNumber: args.phone_number, amount: args.amount,
          accountReference: args.account_reference, transactionDesc: args.transaction_desc,
          whatsappUserId: userId,
        });
        if (result.error) return { done: false, result };
        const text = promptSentText(result);
        await whatsappApi.sendText(userId, text);
        return done(text);
      }
      default:
        return { done: false, result: { error: `Unknown tool ${name}` } };
    }
  };
}

async function retryPayment(userId, checkoutId) {
  const old = paymentStore.get(checkoutId);
  if (!old || old.whatsappUserId !== userId || old.status !== 'failed') {
    return whatsappApi.sendText(userId, 'That payment can no longer be retried. Tell me the amount and phone number to start again.');
  }
  paymentStore.setStatus(checkoutId, 'retried');
  const result = await triggerStkPush({ ...old, whatsappUserId: userId });
  if (result.error) paymentStore.setStatus(checkoutId, 'failed');
  const text = result.error ? `⚠️ ${result.error}` : promptSentText(result);
  await memory.append(userId, 'user', 'Retry Payment');
  await memory.append(userId, 'model', text);
  return whatsappApi.sendText(userId, text);
}

async function processMessage(message) {
  const userId = message.from;
  if (await memory.inHandover(userId)) {
    if (message.text?.body.trim().toLowerCase() !== 'bot') return;
    await memory.setHandover(userId, false);
    return whatsappApi.sendText(userId, "I'm back. How can I help?");
  }

  const buttonId = message.interactive?.button_reply?.id;
  if (buttonId?.startsWith('retry:')) return retryPayment(userId, buttonId.slice(6));

  if (buttonId?.startsWith('pay:')) return payOrder(userId, buttonId.slice(4));
  if (buttonId?.startsWith('cancel:')) {
    const order = orderStore.get(buttonId.slice(7));
    if (order?.userId !== userId || order.status !== 'awaiting') {
      return whatsappApi.sendText(userId, 'That upload can no longer be cancelled.');
    }
    orderStore.remove(order.id);
    return whatsappApi.sendText(userId, 'Cancelled. You have not been charged.');
  }

  if (MEDIA[message.type]) return quoteUpload(message);

  // A bare phone number while an upload is unpaid means "charge this number".
  const waiting = message.type === 'text' && orderStore.latestAwaiting(userId);
  if (waiting && formatKenyanPhone(message.text.body)) return payOrder(userId, waiting.id, message.text.body);

  const input = await toParts(message);
  if (input.refuse) return whatsappApi.sendText(userId, input.refuse);

  // Users must not be able to type a fake payment event.
  const text = input.text.replace(/\[\s*SYSTEM/gi, '(user typed: system');
  const history = await memory.getHistory(userId);
  const reply = await runConversation(history, [{ text }], toolRunner(userId));

  await memory.append(userId, 'user', text);
  await memory.append(userId, 'model', reply.text);
  if (reply.send) await whatsappApi.sendText(userId, reply.text);
}
