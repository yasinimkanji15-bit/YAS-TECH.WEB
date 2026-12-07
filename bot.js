// YAS-TECH command loader and whatsapp-web.js message handler.
const fs = require('fs');
const path = require('path');
const settings = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8')); }
  catch (_) { return { botName: 'YAS-TECH', ownerName: 'Yasini', prefix: '.' }; }
})();
const PREFIX = process.env.PREFIX || settings.prefix || '.';
global.botConfig = { prefix: PREFIX, PREFIX, isPublic: true, botName: settings.botName || 'YAS-TECH', ownerName: settings.ownerName || 'Yasini' };
global.commands = new Map();
global.aliases = new Map();
function loadCommands() {
  const dir = path.join(__dirname, 'commands');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  global.commands.clear(); global.aliases.clear();
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    try {
      const full = path.join(dir, file); delete require.cache[require.resolve(full)];
      const command = require(full);
      if (!command?.name) continue;
      global.commands.set(String(command.name).toLowerCase(), command);
      for (const alias of command.alias || []) global.aliases.set(String(alias).toLowerCase(), String(command.name).toLowerCase());
    } catch (err) { console.error(`[YAS-TECH] Could not load ${file}: ${err.message}`); }
  }
  console.log(`[YAS-TECH] Loaded ${global.commands.size} command(s): ${[...global.commands.keys()].join(', ')}`);
  return global.commands.size;
}
async function messageHandler(client, msg) {
  if (!msg) return { handled: false, reason: 'empty-message' };
  if (msg.fromMe) return { handled: false, reason: 'from-me' };

  // whatsapp-web.js normally exposes incoming text as msg.body. Keep a
  // fallback for message objects whose serialized data contains the body.
  const body = String(msg.body || msg._data?.body || '').trim();
  if (!body) return { handled: false, reason: 'empty-body' };

  const prefix = global.botConfig.prefix;
  if (!body.startsWith(prefix)) return { handled: false, reason: 'no-prefix' };

  const parts = body.slice(prefix.length).trim().split(/\s+/);
  const requested = (parts.shift() || '').toLowerCase();
  if (!requested) return { handled: false, reason: 'empty-command' };

  const name = global.aliases.get(requested) || requested;
  const command = global.commands.get(name);
  if (!command) {
    console.log(`[YAS-TECH] Unknown command "${requested}" from ${msg.from || 'unknown'}`);
    return { handled: false, reason: 'unknown-command' };
  }

  const ctx = {
    pushname: msg._data?.notifyName || msg._data?.pushname || msg.author || 'User',
    sender: msg.author || msg.from,
    body,
    prefix,
    footer: 'YAS-TECH',
  };
  console.log(`[YAS-TECH] Running .${name} for ${msg.from || 'unknown'}`);
  await command.execute(client, msg, parts, ctx);
  console.log(`[YAS-TECH] Command .${name} completed for ${msg.from || 'unknown'}`);
  return { handled: true, command: name };
}
module.exports = { loadCommands, messageHandler, settings, PREFIX };
