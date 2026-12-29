import "dotenv/config";
import express from "express";
import cors from "cors";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import pino from "pino";
import QRCode from "qrcode";
import qrcodeTerminal from "qrcode-terminal";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";

const PORT = Number(process.env.PORT || 4000);
const API_KEY = (process.env.API_KEY || "").trim();
const AUTH_DIR = path.resolve(process.env.AUTH_DIR || "./auth_info");
const DEFAULT_COUNTRY_CODE = (process.env.DEFAULT_COUNTRY_CODE || "94").replace(/\D/g, "");
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

if (!API_KEY) {
  console.error("FATAL: API_KEY must be set in .env before starting the WhatsApp Gateway.");
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: "256kb" }));
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(origin)) {
        return cb(null, true);
      }
      return cb(new Error("CORS origin denied"));
    },
  })
);

let sock = null;
let connectionStatus = "initializing"; // initializing | qr | open | close
let latestQrString = null;
let connectedUser = null;
let reconnectTimer = null;

// Simple in-memory rate limit: max 20 messages/minute
const sendTimestamps = [];
function allowSendRate() {
  const now = Date.now();
  while (sendTimestamps.length && now - sendTimestamps[0] > 60_000) {
    sendTimestamps.shift();
  }
  if (sendTimestamps.length >= 20) return false;
  sendTimestamps.push(now);
  return true;
}

function constantTimeEquals(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireApiKey(req, res, next) {
  const headerKey =
    req.header("x-api-key") ||
    (req.header("authorization")?.startsWith("Bearer ")
      ? req.header("authorization").slice(7).trim()
      : "") ||
    (typeof req.query.key === "string" ? req.query.key.trim() : "");

  if (!headerKey || !constantTimeEquals(headerKey, API_KEY)) {
    return res.status(401).json({ success: false, error: "Unauthorized: Invalid API key" });
  }
  next();
}

function normalizeJid(rawTo) {
  const str = String(rawTo || "").trim();
  if (!str) return null;
  if (str.endsWith("@s.whatsapp.net") || str.endsWith("@g.us")) return str;

  let digits = str.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("0") && DEFAULT_COUNTRY_CODE) {
    digits = DEFAULT_COUNTRY_CODE + digits.slice(1);
  }
  return `${digits}@s.whatsapp.net`;
}

async function startWhatsAppSocket() {
  if (!fs.existsSync(AUTH_DIR)) {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  }

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  connectionStatus = "connecting";
  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    browser: ["Apiram Gateway", "Chrome", "1.0.0"],
    printQRInTerminal: false,
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      latestQrString = qr;
      connectionStatus = "qr";
      console.log("\n[WhatsApp] Scan this QR code (or open /qr?key=YOUR_API_KEY):");
      qrcodeTerminal.generate(qr, { small: true });
    }

    if (connection === "open") {
      connectionStatus = "open";
      latestQrString = null;
      connectedUser = sock.user || null;
      console.log(`[WhatsApp] Connected as ${connectedUser?.id || "owner"}`);
    }

    if (connection === "close") {
      connectionStatus = "close";
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      console.warn(`[WhatsApp] Connection closed (code=${statusCode}, loggedOut=${loggedOut})`);

      if (!loggedOut) {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          startWhatsAppSocket().catch((e) => console.error("[WhatsApp] Reconnect error:", e));
        }, 3000);
      } else {
        connectedUser = null;
        latestQrString = null;
      }
    }
  });
}

// Public health check
app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    status: connectionStatus,
    connected: connectionStatus === "open",
    uptimeSeconds: Math.round(process.uptime()),
  });
});

// Protected status
app.get("/status", requireApiKey, (_req, res) => {
  res.json({
    success: true,
    status: connectionStatus,
    connected: connectionStatus === "open",
    user: connectedUser
      ? { id: connectedUser.id, lid: connectedUser.lid || null, name: connectedUser.name || null }
      : null,
    hasQr: Boolean(latestQrString),
  });
});

// Protected QR Pairing HTML page
app.get("/qr", requireApiKey, async (_req, res) => {
  if (connectionStatus === "open") {
    return res.send(
      `<html><body style="font-family:sans-serif;background:#101112;color:#f5f5f5;display:grid;place-items:center;min-height:100vh">
        <div style="text-align:center"><h2>WhatsApp Connected</h2><p>${connectedUser?.id || "Active session"}</p></div>
      </body></html>`
    );
  }
  if (!latestQrString) {
    return res.send(
      `<html><head><meta http-equiv="refresh" content="3"></head><body style="font-family:sans-serif;background:#101112;color:#f5f5f5;display:grid;place-items:center;min-height:100vh">
        <p>Generating QR code... refreshing in 3s</p>
      </body></html>`
    );
  }
  const qrDataUrl = await QRCode.toDataURL(latestQrString, { width: 300, margin: 2 });
  res.send(
    `<html><head><meta http-equiv="refresh" content="20"></head><body style="font-family:sans-serif;background:#101112;color:#f5f5f5;display:grid;place-items:center;min-height:100vh">
      <div style="background:#191B1D;padding:24px;border-radius:16px;border:1px solid #2D3033;text-align:center">
        <h2 style="margin-top:0">Scan with WhatsApp</h2>
        <img src="${qrDataUrl}" alt="WhatsApp QR" style="border-radius:12px" />
        <p style="color:#A1A1AA;font-size:13px">WhatsApp → Linked Devices → Link a Device</p>
      </div>
    </body></html>`
  );
});

// Protected single message send
app.post("/send", requireApiKey, async (req, res) => {
  try {
    if (connectionStatus !== "open" || !sock) {
      return res.status(503).json({
        success: false,
        error: `WhatsApp is not connected (status=${connectionStatus}). Scan /qr first.`,
      });
    }
    if (!allowSendRate()) {
      return res.status(429).json({
        success: false,
        error: "Rate limit exceeded (max 20 messages/minute).",
      });
    }

    const { to, message } = req.body || {};
    let jid = normalizeJid(to);
    if (!jid || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        success: false,
        error: "Valid 'to' phone number and non-empty 'message' are required.",
      });
    }

    if (!jid.endsWith("@g.us")) {
      const myJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : null;
      if (myJid && jid === myJid) {
        jid = myJid;
      } else {
        const lookup = await sock.onWhatsApp(jid).catch(() => []);
        if (Array.isArray(lookup) && lookup[0]?.exists && lookup[0]?.jid) {
          jid = lookup[0].jid;
        }
      }
    }

    let result;
    try {
      result = await sock.sendMessage(jid, { text: message.trim() });
    } catch (firstErr) {
      const myJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : null;
      const myLid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : null;
      if (myLid && myJid && jid === myJid) {
        result = await sock.sendMessage(myLid, { text: message.trim() });
        jid = myLid;
      } else {
        throw firstErr;
      }
    }
    return res.json({
      success: true,
      messageId: result?.key?.id || null,
      to: jid,
    });
  } catch (err) {
    console.error("[WhatsApp] Send failed:", err);
    return res.status(500).json({ success: false, error: err?.message || "Failed to send message" });
  }
});

// Protected logout & session reset
app.post("/logout", requireApiKey, async (_req, res) => {
  try {
    if (sock) {
      await sock.logout().catch(() => {});
    }
    if (fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
    connectionStatus = "close";
    connectedUser = null;
    latestQrString = null;
    setTimeout(() => startWhatsAppSocket().catch(() => {}), 1000);
    return res.json({ success: true, message: "Logged out and cleared session." });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Logout failed" });
  }
});

app.listen(PORT, () => {
  console.log(`[WhatsApp Gateway] Listening on port ${PORT}`);
  startWhatsAppSocket().catch((err) => {
    console.error("[WhatsApp Gateway] Startup error:", err);
  });
});
