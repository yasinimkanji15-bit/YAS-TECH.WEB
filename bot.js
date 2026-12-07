// YAS-TECH — bot.js
// Only job: load commands/ (just 1: ping) and run it.
// No owner lock, no extra features. Public: anyone who pairs can use .ping.
const fs = require('fs');
const path = require('path');

const settings = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8'));
  } catch (_) {
    return { botName: 'YAS-TECH', ownerName: 'Yasini', ownerNumber: '', prefix: '.' };
  }
})();

const PREFIX = process.env.PREFIX || settings.prefix || '.';

global.botConfig = {
  prefix: PREFIX,
  PREFIX,
  isPublic: true,
  botName: settings.botName || 'YAS-TECH',
  ownerName: settings.ownerName || 'Yasini',
};
global.commands = new Map();
global.aliases = new Map();

function loadCommands() {
  const dir = path.join(__dirname, 'commands');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
  global.commands.clear();
  global.aliases.clear();
  for (const file of files) {
    try {
      const full = path.join(dir, file);
      delete require.cache[require.resolve(full)];
      const mod = require(full);
      if (mod && mod.name) {
        global.commands.set(String(mod.name).toLowerCase(), mod);
        if (Array.isArray(mod.alias)) {
          for (const a of mod.alias) global.aliases.set(String(a).toLowerCase(), String(mod.name).toLowerCase());
        }
      }
    } catch (e) {
      console.log(`[YAS-TECH] Skipped ${file}: ${e.message}`);
    }
  }
  console.log(`[YAS-TECH] Loaded ${global.commands.size} command(s): ${[...global.commands.keys()].join(', ')}`);
  return global.commands.size;
}

function extractBody(msg) {
  if (!msg || !msg.message) return '';
  const m = msg.message;
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage?.caption) return m.imageMessage.caption;
  if (m.videoMessage?.caption) return m.videoMessage.caption;
  return '';
}

async function messageHandler(sock, chatUpdate) {
  try {
    const msg = chatUpdate?.messages?.[0];
    if (!msg || !msg.message) return;
    if (msg.key?.remoteJid === 'status@broadcast') return;
    if (msg.key?.fromMe) return;

    const chatId = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid || '';
    const body = extractBody(msg);
    if (!body) return;

    const prefix = global.botConfig.prefix || '.';
    if (!body.startsWith(prefix)) return;

    const parts = body.slice(prefix.length).trim().split(/ +/);
    const cmdName = (parts.shift() || '').toLowerCase();
    if (!cmdName) return;
    const args = parts;
    const finalName = global.aliases.get(cmdName) || cmdName;
    const command = global.commands.get(finalName);
    if (!command) return;

    const ctx = { pushname: msg.pushName || 'User', sender, body, prefix, footer: 'YAS-TECH' };
    await command.execute(sock, chatId, msg, args, ctx);
  } catch (e) {
    console.error('[YAS-TECH] messageHandler error:', e.message);
  }
}

module.exports = { loadCommands, messageHandler, settings, PREFIX };
