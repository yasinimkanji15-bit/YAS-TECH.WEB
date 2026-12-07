// YAS-TECH — the ONE command.
// Usage: .ping
// Change this file only if you want a different single command:
// rename `name` below and edit the reply text.
module.exports = {
  name: 'ping',
  alias: ['p'],
  async execute(sock, chatId, msg, args, ctx) {
    const start = Date.now();
    const sent = await sock.sendMessage(chatId, {
      text: `⚡ *YAS-TECH is online!*\n\n🏓 Pong! Bot is working.\n⏱️ Speed: ${Date.now() - start}ms\n👤 Hi ${ctx.pushname || 'there'}\n\n_Type .ping anytime to test me._`,
    }, { quoted: msg });
    return sent;
  },
};
