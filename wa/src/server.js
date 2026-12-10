import express from 'express';
import { pathToFileURL } from 'node:url';
import { env } from './config/env.js';
import { webhookRouter } from './routes/webhook.js';
import { mpesaRouter } from './routes/mpesaWebhook.js';

export const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/webhook', webhookRouter);
// The second path is a fallback if Daraja rejects a URL containing "mpesa".
app.use(['/webhooks/mpesa/callback', '/webhooks/pay/callback'], mpesaRouter);

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  app.listen(env.port, () => console.log(`Listening on :${env.port}`));
}
