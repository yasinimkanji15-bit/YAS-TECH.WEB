// YAS-TECH public command: .ping
module.exports = {
  name: 'ping',
  alias: ['p'],
  async execute(client, msg, args, ctx) {
    const started = Date.now();
    await msg.reply(`⚡ *YAS-TECH is online!*\n\n🏓 Pong! Bot is working.\n⏱️ Speed: ${Date.now() - started}ms\n👤 Hi ${ctx.pushname || 'there'}\n\n_Type .ping anytime to test me._`);
  },
};
