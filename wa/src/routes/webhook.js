import { Router } from 'express';
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { whatsappApi } from '../services/whatsappService.js';
import { handleMessage } from '../services/agentOrchestrator.js';
import { isDuplicate } from '../utils/deduplicator.js';

export const webhookRouter = Router();

function validSignature(req) {
  const received = Buffer.from(req.get('x-hub-signature-256') ?? '');
  const expected = Buffer.from(
    `sha256=${crypto.createHmac('sha256', env.meta.appSecret).update(req.rawBody ?? '').digest('hex')}`);
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

webhookRouter.get('/', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  if (mode === 'subscribe' && token === env.meta.verifyToken) {
    return res.status(200).type('text/plain').send(String(challenge));
  }
  return res.sendStatus(403);
});

webhookRouter.post('/', (req, res) => {
  if (!validSignature(req)) return res.sendStatus(401);
  res.sendStatus(200); // ack before any slow work

  for (const entry of req.body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      // Delivery statuses have no messages array and are ignored.
      if (value?.metadata?.phone_number_id !== env.meta.phoneNumberId) continue;
      for (const message of value.messages ?? []) {
        if (['reaction', 'system'].includes(message.type) || isDuplicate(message.id)) continue;
        whatsappApi.markAsRead(message.id).catch((e) => console.error(e.message));
        handleMessage(message);
      }
    }
  }
});
