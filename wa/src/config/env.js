import 'dotenv/config';

const required = [
  'META_VERIFY_TOKEN', 'META_ACCESS_TOKEN', 'META_PHONE_NUMBER_ID', 'META_APP_SECRET',
  'GEMINI_API_KEY', 'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_SHORTCODE',
  'MPESA_PASSKEY', 'MPESA_CALLBACK_URL', 'MPESA_CALLBACK_TOKEN',
];
const e = process.env;
// On Render the callback URL is derived from the service's own address.
if (!e.MPESA_CALLBACK_URL && e.RENDER_EXTERNAL_URL) {
  e.MPESA_CALLBACK_URL = `${e.RENDER_EXTERNAL_URL}/webhooks/pay/callback`;
}
const missing = required.filter((k) => !e[k]?.trim());
if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);

function oneOf(name, fallback, allowed) {
  const value = e[name] || fallback;
  if (!allowed.includes(value)) throw new Error(`${name} must be one of: ${allowed.join(', ')}`);
  return value;
}

const transactionType = oneOf('MPESA_TRANSACTION_TYPE', 'CustomerBuyGoodsOnline',
  ['CustomerBuyGoodsOnline', 'CustomerPayBillOnline']);
if (!e.MPESA_CALLBACK_URL.startsWith('https://')) throw new Error('MPESA_CALLBACK_URL must be HTTPS');
if (transactionType === 'CustomerBuyGoodsOnline' && !e.MPESA_TILL_NUMBER) {
  throw new Error('MPESA_TILL_NUMBER is required for CustomerBuyGoodsOnline');
}

export const env = {
  port: Number(e.PORT) || 3000,
  meta: {
    verifyToken: e.META_VERIFY_TOKEN,
    accessToken: e.META_ACCESS_TOKEN,
    phoneNumberId: e.META_PHONE_NUMBER_ID,
    appSecret: e.META_APP_SECRET,
    apiVersion: e.META_API_VERSION || 'v23.0',
  },
  gemini: {
    apiKey: e.GEMINI_API_KEY,
    model: e.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    fallbackModel: e.GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash',
  },
  mpesa: {
    baseUrl: 'https://api.safaricom.co.ke',
    consumerKey: e.MPESA_CONSUMER_KEY,
    consumerSecret: e.MPESA_CONSUMER_SECRET,
    shortcode: e.MPESA_SHORTCODE,
    till: e.MPESA_TILL_NUMBER || e.MPESA_SHORTCODE,
    transactionType,
    passkey: e.MPESA_PASSKEY,
    callbackUrl: e.MPESA_CALLBACK_URL,
    callbackToken: e.MPESA_CALLBACK_TOKEN,
    maxAmount: Number(e.MPESA_MAX_AMOUNT) || 10000,
  },
  // KES per upload. Text questions are free.
  prices: { image: 50, document: 150, audio: 200, video: 200 },
  humanAgent: e.HUMAN_AGENT_WA_ID || '',
  flow: { id: e.WHATSAPP_FLOW_ID || '', screen: e.WHATSAPP_FLOW_SCREEN || '' },
};
