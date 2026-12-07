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
  if (!msg || msg.fromMe || !msg.body) return;
  const body = String(msg.body).trim();
  const prefix = global.botConfig.prefix;
  if (!body.startsWith(prefix)) return;
  const parts = body.slice(prefix.length).trim().split(/\s+/);
  const requested = (parts.shift() || '').toLowerCase();
  if (!requested) return;
  const name = global.aliases.get(requested) || requested;
  const command = global.commands.get(name);
  if (!command) return;
  const ctx = { pushname: msg._data?.notifyName || msg.author || 'User', sender: msg.author || msg.from, body, prefix, footer: 'YAS-TECH' };
  await command.execute(client, msg, parts, ctx);
}
module.exports = { loadCommands, messageHandler, settings, PREFIX };
