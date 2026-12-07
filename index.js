// YAS-TECH multi-user WhatsApp pairing server.
// UI is intentionally preserved: public/pair.html is unchanged.
// Each phone number gets its own whatsapp-web.js Client + LocalAuth profile.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client, LocalAuth } = require('whatsapp-web.js');
const { loadCommands, messageHandler, settings } = require('./bot');

const PORT = Number.parseInt(process.env.PORT || '8080', 10);
const HOST = '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || '/data';
const AUTH_DIR = path.join(DATA_DIR, '.wwebjs_auth');
const REGISTRY_FILE = path.join(DATA_DIR, 'sessions.json');
const CODE_TTL_MS = 60_000;
const INIT_TIMEOUT_MS = 120_000;
const MAX_ACTIVE_SESSIONS = Math.max(1, Number.parseInt(process.env.MAX_ACTIVE_SESSIONS || '3', 10));
const sessions = new Map(); // phone -> { client, status, code, expiresAt, createdAt }
const phoneLocks = new Set();
const ipWindows = new Map();

fs.mkdirSync(AUTH_DIR, { recursive: true });

function normalizePhone(input, countryCode) {
  const cc = String(countryCode || '').replace(/\D/g, '');
  let digits = String(input || '').replace(/\D/g, '');
  if (!digits) return '';
  if (cc && digits.startsWith(cc)) digits = digits.slice(cc.length);
  digits = digits.replace(/^0+/, '');
  return cc ? cc + digits : digits;
}
function isValidPhone(phone) { return /^\d{7,15}$/.test(phone || ''); }
function formatCode(code) { return String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().match(/.{1,4}/g)?.join('-') || ''; }
function clientIdFor(phone) { return crypto.createHash('sha256').update(phone).digest('hex').slice(0, 24); }
function readRegistry() {
  try { const v = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8')); return v && typeof v === 'object' ? v : {}; }
  catch (_) { return {}; }
}
let registry = readRegistry();
function saveRegistry() {
  const tmp = REGISTRY_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, REGISTRY_FILE);
}
function activeCount() { return [...sessions.values()].filter(s => s.status === 'starting' || s.status === 'waiting' || s.status === 'linked').length; }
function rateLimit(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const item = ipWindows.get(ip);
  if (!item || now - item.start > 60_000) { ipWindows.set(ip, { start: now, count: 1 }); return false; }
  item.count += 1;
  return item.count > 8;
}
async function destroyClient(phone, { removeAuth = false, removeRegistry = false } = {}) {
  const entry = sessions.get(phone);
  if (entry) {
    entry.status = 'closing';
    try { await entry.client.destroy(); } catch (_) {}
    sessions.delete(phone);
  }
  if (removeAuth) {
    const dir = path.join(AUTH_DIR, `session-${clientIdFor(phone)}`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  if (removeRegistry) {
    delete registry[clientIdFor(phone)];
    try { saveRegistry(); } catch (_) {}
  }
}
function makeClient(phone, { pairing = false } = {}) {
  const id = clientIdFor(phone);
  const client = new Client({
    authStrategy: new LocalAuth({ clientId: id, dataPath: AUTH_DIR }),
    ...(pairing ? { pairWithPhoneNumber: { phoneNumber: phone, showNotification: true, intervalMs: 180_000 } } : {}),
    puppeteer: {
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-zygote'],
    },
    authTimeoutMs: 60_000,
    takeoverOnConflict: true,
    takeoverTimeoutMs: 10_000,
  });
  client.on('message', async msg => {
    // Log metadata only; never write message contents or pairing credentials to logs.
    const textBody = String(msg?.body || msg?._data?.body || '').trim();
    console.log(`[YAS-TECH] Incoming message event for +${phone}: from=${msg?.from || 'unknown'}, type=${msg?.type || 'unknown'}, text=${Boolean(textBody)}, prefix=${textBody.startsWith(process.env.PREFIX || settings.prefix || '.')}`);
    try {
      const result = await messageHandler(client, msg);
      if (!result?.handled) console.log(`[YAS-TECH] Message ignored for +${phone}: ${result?.reason || 'not-handled'}`);
    } catch (err) {
      console.error(`[YAS-TECH] Message handler failed for +${phone}:`, err.stack || err.message);
      try { await msg.reply('YAS-TECH imepokea ujumbe lakini command imeshindwa. Tafadhali jaribu tena baadaye.'); } catch (_) {}
    }
  });
  client.on('ready', () => {
    const entry = sessions.get(phone);
    if (entry) { entry.status = 'linked'; entry.code = ''; entry.expiresAt = 0; }
    registry[id] = { phone, linkedAt: new Date().toISOString() };
    try { saveRegistry(); } catch (e) { console.error('[YAS-TECH] Could not save session registry:', e.message); }
    console.log(`[YAS-TECH] WhatsApp client ready for +${phone}; message listener active; commands=${global.commands.size}; prefix=${global.botConfig.prefix}`);
  });
  client.on('authenticated', () => console.log(`[YAS-TECH] Authenticated +${phone}`));
  client.on('auth_failure', reason => {
    console.error(`[YAS-TECH] Authentication failure for +${phone}: ${String(reason).slice(0, 180)}`);
    const entry = sessions.get(phone);
    if (entry) entry.status = 'error';
  });
  client.on('disconnected', reason => {
    console.warn(`[YAS-TECH] Client disconnected for +${phone}: ${String(reason).slice(0, 180)}`);
    const entry = sessions.get(phone);
    if (entry && entry.status !== 'closing') entry.status = 'disconnected';
  });
  return client;
}
function waitForCode(entry) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for WhatsApp pairing code. Please retry in a minute.')), INIT_TIMEOUT_MS);
    entry.resolveCode = code => {
      if (entry.status === 'closing' || entry.status === 'error') return;
      entry.code = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      entry.formatted = formatCode(entry.code);
      entry.expiresAt = Date.now() + CODE_TTL_MS;
      entry.status = 'waiting';
      clearTimeout(timeout);
      resolve(entry);
    };
    entry.rejectCode = err => { clearTimeout(timeout); reject(err); };
  });
}
async function requestLiveCode(phone) {
  const existing = sessions.get(phone);
  if (existing?.status === 'linked') {
    const err = new Error('This number is already connected to YAS-TECH.'); err.status = 409; throw err;
  }
  if (existing?.status === 'waiting' && existing.code && Date.now() < existing.expiresAt) return existing;
  if (phoneLocks.has(phone)) { const err = new Error('A pairing request for this number is already running. Wait a moment.'); err.status = 429; throw err; }
  if (activeCount() >= MAX_ACTIVE_SESSIONS) {
    const err = new Error(`The server is currently at its active WhatsApp session limit (${MAX_ACTIVE_SESSIONS}). Please try again later.`); err.status = 503; throw err;
  }
  phoneLocks.add(phone);
  try {
    if (existing) await destroyClient(phone);
    const client = makeClient(phone, { pairing: true });
    const entry = { client, code: '', formatted: '', expiresAt: 0, status: 'starting', createdAt: Date.now() };
    sessions.set(phone, entry);
    client.on('code', code => {
      if (sessions.get(phone) === entry && entry.resolveCode) entry.resolveCode(code);
    });
    const codePromise = waitForCode(entry);
    client.initialize().catch(err => {
      console.error(`[YAS-TECH] Client initialization failed for +${phone}:`, err.message);
      entry.status = 'error';
      entry.rejectCode?.(err);
    });
    const result = await codePromise;
    console.log(`[YAS-TECH] Pairing code generated for +${phone}`);
    return result;
  } catch (err) {
    await destroyClient(phone);
    throw err;
  } finally {
    phoneLocks.delete(phone);
  }
}
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 1e6) { reject(new Error('Request too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (_) { resolve({}); } });
    req.on('error', reject);
  });
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') {
      const html = fs.readFileSync(path.join(__dirname, 'public', 'pair.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html);
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'yas-tech-pairing', bot: 'YAS-TECH', commands: [...global.commands.keys()], sessions: activeCount(), maxSessions: MAX_ACTIVE_SESSIONS, node: process.version, uptimeSeconds: Math.round(process.uptime()) });
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const phone = normalizePhone(url.searchParams.get('phone') || '', '');
      if (!isValidPhone(phone)) return sendJson(res, 400, { error: 'Invalid phone number.' });
      const s = sessions.get(phone);
      if (s?.status === 'linked') return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'linked' });
      if (s?.status === 'waiting') return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'waiting', expiresInSeconds: Math.max(0, Math.ceil((s.expiresAt - Date.now()) / 1000)) });
      if (s?.status === 'starting') return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'starting' });
      if (s?.status === 'disconnected' || s?.status === 'error') return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: 'disconnected' });
      return sendJson(res, 200, { phone, displayPhone: '+' + phone, status: registry[clientIdFor(phone)] ? 'linked' : 'not_found' });
    }
    if (req.method === 'POST' && url.pathname === '/api/pair') {
      if (rateLimit(req)) return sendJson(res, 429, { error: 'Too many requests. Wait one minute before trying again.' });
      const body = await readBody(req);
      const phone = normalizePhone(body.number || body.phone || '', body.countryCode || '');
      if (!isValidPhone(phone)) return sendJson(res, 400, { error: 'Enter a valid WhatsApp number with its country code. Example: +255 then 712345678.' });
      try {
        const entry = await requestLiveCode(phone);
        return sendJson(res, 200, { code: entry.formatted, rawCode: entry.code, phone, displayPhone: '+' + phone, expiresInSeconds: 60, expiresAt: new Date(entry.expiresAt).toISOString(), message: `This code is ONLY for +${phone}. Enter it in WhatsApp on THAT phone within 60 seconds.` });
      } catch (err) { return sendJson(res, err.status || 502, { error: err.message, phone, displayPhone: '+' + phone }); }
    }
    return sendJson(res, 404, { error: 'Not found.' });
  } catch (err) {
    console.error('[YAS-TECH] HTTP error:', err.message);
    return sendJson(res, 500, { error: 'Server error.' });
  }
});

// Remove unpaired browser profiles after their code expires; keep linked sessions running.
setInterval(() => {
  for (const [phone, entry] of sessions) {
    if (entry.status === 'waiting' && Date.now() > entry.expiresAt) {
      destroyClient(phone, { removeAuth: true }).catch(() => {});
      console.log(`[YAS-TECH] Unpaired session expired for +${phone}`);
    }
  }
}, 10_000);

async function restoreSessions() {
  const items = Object.entries(registry);
  for (const [id, info] of items) {
    if (!info?.phone || !isValidPhone(info.phone)) continue;
    if (activeCount() >= MAX_ACTIVE_SESSIONS) {
      console.warn(`[YAS-TECH] Session restore paused at MAX_ACTIVE_SESSIONS=${MAX_ACTIVE_SESSIONS}`); break;
    }
    const phone = info.phone;
    if (sessions.has(phone)) continue;
    const client = makeClient(phone, { pairing: false });
    const entry = { client, code: '', formatted: '', expiresAt: 0, status: 'starting', createdAt: Date.now() };
    sessions.set(phone, entry);
    client.initialize().catch(err => {
      console.error(`[YAS-TECH] Restore failed for +${phone}:`, err.message);
      entry.status = 'error';
    });
  }
}
loadCommands();
server.listen(PORT, HOST, () => {
  console.log(`[YAS-TECH] Multi-user pairing server listening on ${HOST}:${PORT}`);
  console.log(`[YAS-TECH] Active WhatsApp session limit: ${MAX_ACTIVE_SESSIONS}`);
  console.log(`[YAS-TECH] Persistent session directory: ${AUTH_DIR}`);
  restoreSessions().catch(err => console.error('[YAS-TECH] Restore error:', err.message));
});
