# Apiram Automated WhatsApp Gateway (Baileys API)

Standalone Node.js + Express microservice using `@whiskeysockets/baileys` so you can send automated WhatsApp messages from **Apiram Enterprise OS** or any of your websites via a single REST API.

> **Hosting Note:** Because WhatsApp Web uses a persistent WebSocket session, host this service on a **24/7 Node.js host** (Railway, Render, Fly.io, DigitalOcean/VPS, or your PC) — **not** Vercel serverless.

---

## 1. Local Setup & First QR Scan

```bash
cd services/whatsapp-gateway
cp .env.example .env
# Edit .env and set a strong API_KEY
npm install
npm start
```

1. Open `http://localhost:4000/qr?key=YOUR_API_KEY` in your browser (or scan the terminal QR).
2. In WhatsApp on your phone: **Settings → Linked Devices → Link a Device**.
3. Once connected, `GET /status` returns `connected: true`.

---

## 2. Push to Your Own GitHub Repository

```bash
cd services/whatsapp-gateway
git init
git add .
git commit -m "Initial Apiram WhatsApp Gateway"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/apiram-whatsapp-gateway.git
git push -u origin main
```

Deploy that GitHub repository to **Railway** or **Render** (Web Service, `npm start`, attach a persistent volume for `/app/auth_info` if supported, and set `API_KEY` + `DEFAULT_COUNTRY_CODE`).

---

## 3. API Usage from Any Site

### Send a Message (`POST /send`)

```bash
curl -X POST https://your-gateway-url/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{"to":"94771234567","message":"Hello from Apiram Enterprise OS!"}'
```

### Connect to Apiram Enterprise OS (Vercel)
Add these 3 Environment Variables in **Vercel → `apiram-life-os` → Settings → Environments (Production)**:
- `WHATSAPP_GATEWAY_URL` = `https://your-gateway-url`
- `WHATSAPP_GATEWAY_API_KEY` = `YOUR_API_KEY`
- `WHATSAPP_TO_NUMBER` = `94771234567`
