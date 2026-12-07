// YAS-TECH — index.js (built from scratch, 2026-12-07)
// SINGLE entry point. Railway runs ONLY this file: node index.js
// Baileys 7.0.2 — needs Node 22+ (see .nvmrc / Dockerfile).
//
// What it does:
//  1. Serves the pairing website at GET /  (public/pair.html, Raza-SMD style)
//  2. POST /api/pair -> live WhatsApp pairing code for the VISITOR's number
//  3. After a visitor links, that WhatsApp account runs the ONE command: .ping
//
// Pairing lessons built in (from MORIDO BOT):
//  a) The page shows back the exact number the code was made for:
//     "This code is ONLY for +255712345678". The code works ONLY on that phone.
//  b) A 2nd request for the same number within 60s returns the SAME code —
//     it never creates a 2nd socket that would invalidate the first code.
//  c) Numbers are normalised ONE way: digits only, leading 0 stripped,
//     country code added once. 0712345678 + 255 -> 255712345678.
//  d) Codes expire in ~60 seconds. The page counts down from 60.
//  e) Pairing code is requested once, only after the WebSocket is open.
//     A failed socket is discarded; a retry starts a fresh session.
//  f) No owner number needed. Each visitor pairs their OWN number.
const http = require('http');
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');
const { loadCommands, messageHandler, settings } = require('./bot');

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = '0.0.0.0';
const SESSIONS_DIR = path.join(__dirname, 'sessions');
const CODE_TTL_MS = 60 * 1000;

if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function normalizePhone(input, countryCode) {
  const cc = String(countryCode || '').replace(/\D/g, '');
  let digits = String(input || '').replace(/\D/g, '');
  if (!digits) return '';

  // Strip an already-entered country code first, then remove the national
  // trunk prefix (e.g. 0 in 0712...) and add the country code exactly once.
  if (cc && digits.startsWith(cc)) digits = digits.slice(cc.length);
  digits = digits.replace(/^0+/, '');
  return cc ? cc + digits : digits;
}

function isValidPhone(normalized) {
  return /^[0-9]{7,15}$/.test(normalized || '');
}

function formatCode(code) {
  const raw = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return raw.match(/.{1,4}/g)?.join('-') || raw;
}

const sessions = new Map(); // phone -> { sock, code, formatted, expiresAt, status }

function sessionDir(phone) {
  return path.join(SESSIONS_DIR, phone);
}

function isLinkedOnDisk(phone) {
  try {
    return fs.existsSync(path.join(sessionDir(phone), 'linked.json'));
  } catch (_) {
    return false;
  }
}

function closeSession(phone, { deleteFolder = false } = {}) {
  const s = sessions.get(phone);
  if (s) {
    try { s.sock?.end?.(); } catch (_) {}
    try { s.sock?.ws?.close?.(); } catch (_) {}
    sessions.delete(phone);
  }
  if (deleteFolder) {
    try { fs.rmSync(sessionDir(phone), { recursive: true, force: true }); } catch (_) {}
  }
}

function waitForSocketOpen(sock, entry, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (entry.status === 'closed' || sessions.get(entry.phone) !== entry) {
        clearInterval(timer);
        return reject(new Error('Connection closed before pairing was ready'));
      }
      const readyState = sock.ws && sock.ws.readyState;
      // Baileys uses the ws WebSocket; OPEN is 1. Do not request a code on a
      // socket that is still connecting or has already closed.
      if (readyState === 1) {
        clearInterval(timer);
        return resolve();
      }
      if (readyState === 3) {
        clearInterval(timer);
        return reject(new Error('WhatsApp WebSocket closed before pairing was ready'));
      }
      if (Date.now() - started >= timeoutMs) {
        clearInterval(timer);
        return reject(new Error('Timed out waiting for WhatsApp connection'));
      }
    }, 200);
  });
}

async function createPairingSession(phone, entry) {
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir(phone));

  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (e) {
    console.error('[YAS-TECH] Could not fetch latest Baileys version:', e.message);
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    auth: state,
    browser: ['YAS-TECH', 'Chrome', '1.0.0'],
    markOnlineOnConnect: false,
    connectTimeoutMs: 30000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 20000,
  });

  entry.sock = sock;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'open') {
      console.log(`[YAS-TECH] Linked: +${phone}`);
      if (sessions.get(phone) === entry) entry.status = 'linked';
      try {
        fs.writeFileSync(path.join(sessionDir(phone), 'linked.json'), JSON.stringify({
          phone,
          linkedAt: new Date().toISOString(),
        }));
      } catch (e) {
        console.error('[YAS-TECH] Could not write linked marker:', e.message);
      }
      try {
        const botJid = sock.user.id.split(':')[0] + '@s.whatsapp.net';
        await sock.sendMessage(botJid, {
          text: `⚡ *YAS-TECH IS CONNECTED!*\n\n👤 Owner: ${settings.ownerName || 'Yasini'}\n⚙️ Prefix: [ ${settings.prefix || '.'} ]\n🗂️ Commands: 1 — .ping\n\nTry .ping`,
        });
      } catch (_) {}
    } else if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
      console.log(`[YAS-TECH] Socket closed for +${phone} (status ${statusCode}, loggedOut=${loggedOut})`);
      entry.status = 'closed';
      entry.code = '';
      entry.formatted = '';
      if (sessions.get(phone) === entry) sessions.delete(phone);
      if (loggedOut) {
        // A logged-out auth state cannot be reused for another pairing attempt.
        try { fs.rmSync(sessionDir(phone), { recursive: true, force: true }); } catch (_) {}
      }
    }
  });

  sock.ev.on('messages.upsert', async (chatUpdate) => {
    try { await messageHandler(sock, chatUpdate); } catch (_) {}
  });

  return sock;
}

async function requestLiveCode(phone) {
  if (isLinkedOnDisk(phone)) {
    const err = new Error('This number is already linked. Disconnect it in WhatsApp > Linked Devices first, then request a new code.');
    err.status = 409;
    throw err;
  }

  const existing = sessions.get(phone);
  if (existing && existing.status === 'waiting' && Date.now() < existing.expiresAt - 5000) {
    if (existing.code) return existing;
    if (existing.promise) return existing.promise;
  }
  if (existing) closeSession(phone);

  const entry = {
    phone,
    sock: null,
    code: '',
    formatted: '',
    expiresAt: Date.now() + CODE_TTL_MS,
    status: 'waiting',
    createdAt: Date.now(),
    promise: null,
  };
  // Register before creating the socket so an early connection.update event
  // cannot be lost before the session exists in the map.
  sessions.set(phone, entry);

  entry.promise = (async () => {
    try {
      const sock = await createPairingSession(phone, entry);
      await waitForSocketOpen(sock, entry, 15000);
      // A short settling period avoids racing the initial WebSocket handshake.
      await new Promise(resolve => setTimeout(resolve, 750));
      if (entry.status !== 'waiting' || sessions.get(phone) !== entry || !sock.ws || sock.ws.readyState !== 1) {
        throw new Error('WhatsApp connection closed before a pairing code could be issued');
      }

      // Request exactly once per socket. Retrying on the same socket after
      // Connection Closed can produce a code that WhatsApp immediately rejects.
      const raw = await sock.requestPairingCode(phone);
      if (entry.status !== 'waiting' || sessions.get(phone) !== entry || sock.ws.readyState !== 1) {
        throw new Error('WhatsApp connection closed while generating the pairing code');
      }
      entry.code = String(raw || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      entry.formatted = formatCode(entry.code);
      entry.expiresAt = Date.now() + CODE_TTL_MS;
      if (!entry.code) throw new Error('WhatsApp returned an empty pairing code');

      // Confirm the socket survived the code request before returning it.
      await new Promise(resolve => setTimeout(resolve, 500));
      if (entry.status !== 'waiting' || sessions.get(phone) !== entry || sock.ws.readyState !== 1) {
        entry.code = '';
        entry.formatted = '';
        throw new Error('WhatsApp closed the connection immediately after issuing the code. Request a fresh code.');
      }

      console.log(`[YAS-TECH] Pairing code issued for +${phone}`);
      return entry;
    } catch (e) {
      console.error(`[YAS-TECH] Pairing request failed for +${phone}:`, e.message);
      if (sessions.get(phone) === entry) sessions.delete(phone);
      entry.status = 'closed';
      entry.code = '';
      entry.formatted = '';
      try { entry.sock?.end?.(new Error('Pairing request failed')); } catch (_) {}
      const err = new Error('Could not create a stable WhatsApp pairing connection: ' + e.message + '. Wait briefly and try again.');
      err.status = 502;
      throw err;
    } finally {
      entry.promise = null;
    }
  })();

  return entry.promise;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch (_) { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/') {
      const file = path.join(__dirname, 'public', 'pair.html');
      const html = fs.readFileSync(file, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'yas-tech-pairing',
        bot: 'YAS-TECH',
        commands: global.commands ? global.commands.size : 0,
        sessions: sessions.size,
        node: process.version,
        uptimeSeconds: Math.round(process.uptime()),
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const phone = normalizePhone(url.searchParams.get('phone') || '', url.searchParams.get('countryCode') || '');
      if (!isValidPhone(phone)) return sendJson(res, 400, { error: 'Invalid phone number.' });
      const s = sessions.get(phone);
      if (s && s.status === 'linked') return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'linked' });
      if (s && s.status === 'waiting') return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'waiting', expiresInSeconds: Math.max(0, Math.round((s.expiresAt - Date.now()) / 1000)) });
      if (isLinkedOnDisk(phone)) return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'linked' });
      return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'not_found' });
    }

    if (req.method === 'POST' && url.pathname === '/api/pair') {
      const body = await readBody(req);
      const countryCode = body.countryCode || '';
      const rawInput = body.number || body.phone || '';
      const phone = normalizePhone(rawInput, countryCode);
      if (!isValidPhone(phone)) {
        return sendJson(res, 400, {
          error: 'Enter a valid WhatsApp number. Use your country code, then your number without a leading 0. Example: +255 then 712345678.',
          received: String(rawInput || ''),
          normalized: phone || null,
        });
      }
      try {
        const entry = await requestLiveCode(phone);
        return sendJson(res, 200, {
          code: entry.formatted,
          rawCode: entry.code,
          phone,
          displayPhone: '+' + phone,
          expiresInSeconds: 60,
          expiresAt: new Date(entry.expiresAt).toISOString(),
          message: `This code is ONLY for +${phone}. Enter it in WhatsApp on THAT phone within 60 seconds.`,
        });
      } catch (e) {
        return sendJson(res, e.status || 500, { error: e.message, phone, displayPhone: '+' + phone });
      }
    }

    return sendJson(res, 404, { error: 'Not found. Use GET / for the pairing page, GET /health, or POST /api/pair.' });
  } catch (e) {
    console.error('[YAS-TECH] HTTP error:', e.message);
    return sendJson(res, 500, { error: 'Server error: ' + e.message });
  }
});

setInterval(() => {
  for (const [phone, s] of sessions) {
    if (s.status === 'waiting' && Date.now() > s.expiresAt) closeSession(phone);
  }
}, 30000);

const commandCount = loadCommands();
server.listen(PORT, HOST, () => {
  console.log(`[YAS-TECH] Pairing server listening on ${HOST}:${PORT} — ${commandCount} command loaded — prefix ${settings.prefix || '.'}`);
  console.log('[YAS-TECH] Open the Railway domain to get a live pairing code. No owner number is needed.');
});

module.exports = { normalizePhone, isValidPhone, formatCode, sessions };
