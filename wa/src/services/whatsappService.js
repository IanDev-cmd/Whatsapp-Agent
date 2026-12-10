import { env } from '../config/env.js';
import { chunkText, toWhatsAppFormat, clip, sleep } from '../utils/text.js';

const GRAPH = `https://graph.facebook.com/${env.meta.apiVersion}`;
const auth = { Authorization: `Bearer ${env.meta.accessToken}` };
const MAX_MEDIA_BYTES = 16 * 1024 * 1024; // WhatsApp's audio and video limit

async function post(payload, attempt = 1) {
  const res = await fetch(`${GRAPH}/${env.meta.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.ok) return res.json();
  const detail = await res.text();
  // Only retry rate limits: after a 5xx the message may already have been sent.
  if (res.status === 429 && attempt < 3) {
    await sleep(1000 * attempt);
    return post(payload, attempt + 1);
  }
  throw new Error(`WhatsApp API ${res.status}: ${detail}`);
}

const send = (to, type, body) => post({ recipient_type: 'individual', to, type, [type]: body });
const interactive = (to, body) => send(to, 'interactive', body);

export const whatsappApi = {
  async sendText(to, text) {
    for (const body of chunkText(toWhatsAppFormat(text))) {
      await send(to, 'text', { body, preview_url: false });
    }
  },

  /** Blue ticks plus the typing indicator while Gemini thinks. */
  markAsRead(messageId) {
    return post({ status: 'read', message_id: messageId, typing_indicator: { type: 'text' } });
  },

  sendButtons(to, text, buttons) {
    return interactive(to, {
      type: 'button',
      body: { text: clip(text, 1024) },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: 'reply', reply: { id: clip(b.id, 256), title: clip(b.title, 20) },
        })),
      },
    });
  },

  sendList(to, text, buttonLabel, rows) {
    return interactive(to, {
      type: 'list',
      body: { text: clip(text, 1024) },
      action: {
        button: clip(buttonLabel, 20),
        sections: [{
          title: 'Options',
          rows: rows.slice(0, 10).map((r, i) => ({
            id: clip(r.id || `row_${i}`, 200),
            title: clip(r.title, 24),
            ...(r.description && { description: clip(r.description, 72) }),
          })),
        }],
      },
    });
  },

  sendFlow(to, text, cta) {
    return interactive(to, {
      type: 'flow',
      body: { text: clip(text, 1024) },
      action: {
        name: 'flow',
        parameters: {
          flow_message_version: '3',
          flow_id: env.flow.id,
          flow_cta: clip(cta, 20),
          flow_token: `${to}:${Date.now()}`,
          ...(env.flow.screen
            ? { flow_action: 'navigate', flow_action_payload: { screen: env.flow.screen } }
            : { flow_action: 'data_exchange' }),
        },
      },
    });
  },

  /** Type and size only, so unreadable files are refused before anyone pays. */
  async mediaInfo(mediaId) {
    const res = await fetch(`${GRAPH}/${mediaId}`, { headers: auth, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Media lookup failed: ${res.status}`);
    const meta = await res.json();
    return {
      url: meta.url,
      mimeType: String(meta.mime_type).split(';')[0].trim(),
      tooLarge: Number(meta.file_size) > MAX_MEDIA_BYTES,
    };
  },

  async downloadMedia(mediaId) {
    const { url, mimeType } = await this.mediaInfo(mediaId);
    const res = await fetch(url, { headers: auth, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`Media download failed: ${res.status}`);
    return { data: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType };
  },
};
