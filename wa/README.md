# WhatsApp + Gemini + M-Pesa STK Push

## Run
    npm install
    cp .env.example .env      # fill in values
    npm test                  # offline smoke test, all APIs faked
    npm start

Needs Node 20+. Generate random tokens with `openssl rand -hex 24`.

## Expose localhost
    cloudflared tunnel --url http://localhost:3000
    # or: ngrok http 3000

Set `MPESA_CALLBACK_URL=https://<host>/webhooks/mpesa/callback` and restart.
If Daraja rejects the URL, use `/webhooks/pay/callback` and a domain you control.

## Meta setup
1. At developers.facebook.com create a Business app and add WhatsApp.
2. Register your business number in WhatsApp > API Setup and copy its Phone Number ID.
3. App Settings > Basic: copy the App Secret.
4. WhatsApp > Configuration: callback `https://<host>/webhook`, verify token = `META_VERIFY_TOKEN`.
5. Subscribe to the `messages` field.
6. For production use a permanent System User token with `whatsapp_business_messaging`.

## Upload pricing
Text is free. Photos KES 50, PDFs KES 150, audio and video KES 200 each (`prices` in `src/config/env.js`).
The file is processed only after Safaricom confirms payment. Unsupported or oversized files are refused before charging.

## Test with curl
    curl "http://localhost:3000/webhook?hub.mode=subscribe&hub.verify_token=$META_VERIFY_TOKEN&hub.challenge=123"

Simulate an incoming message (replace the IDs with yours):

    BODY='{"entry":[{"changes":[{"value":{"metadata":{"phone_number_id":"'$META_PHONE_NUMBER_ID'"},"messages":[{"from":"2547XXXXXXXX","id":"wamid.test1","type":"text","text":{"body":"Pay 1 to 07XXXXXXXX"}}]}}]}]}'
    SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$META_APP_SECRET" | awk '{print $NF}')
    curl -X POST http://localhost:3000/webhook -H "Content-Type: application/json" \
      -H "X-Hub-Signature-256: sha256=$SIG" -d "$BODY"

## M-Pesa (live)
1. Complete Go Live on developer.safaricom.co.ke for your Till or PayBill.
2. Put the production consumer key, secret, shortcode, till and passkey in `.env`.
3. Deploy on a stable HTTPS domain and set `MPESA_CALLBACK_URL`.
4. Test with real money: send `Pay 1 to 07XXXXXXXX`, then upload one photo (KES 50).

## Before production
- Replace the in-memory memory, payment, order and dedup stores with Redis or a database. A restart loses pending and paid-but-unanswered uploads, and multiple instances will not share state.
- Take amounts from your own orders or invoices, not from chat text.
- Alert on `unverified` payments and reconcile them.
