# YAS-TECH — WhatsApp Bot (1 command only)

Built from scratch. Baileys **7.0.2**, Node **22+**.

- **Bot name:** YAS-TECH
- **Prefix:** `.`
- **The one command:** `.ping` — replies "Pong! Bot is working." (also `.p`)
- **Pairing:** live, from the website. No QR, no owner number, no demo code.

## Files

| File | What it does |
|---|---|
| `index.js` | Single entry point. Web server + live pairing + bot socket. Start: `node index.js` |
| `bot.js` | Loads `commands/` and runs the command |
| `commands/ping.js` | The ONE command |
| `public/pair.html` | The pairing website — Raza-SMD style, 3 steps: 1 Server, 2 Number, 3 Code. Green main colour, red for warnings / expiry |
| `settings.json` | Bot name, owner name, prefix |
| `Dockerfile`, `railway.json`, `.nvmrc`, `Procfile`, `nixpacks.toml` | Railway deploy (Node 22, Docker) |

## Deploy on Railway (free)

1. Push this folder to a **new GitHub repo** (or upload it to Railway).
2. Railway → **New Project → Deploy from GitHub repo** → pick this repo.
3. It must be a **Web Service** (not a Worker) — the pairing website needs a web port.
4. **Settings → Generate Domain** — that domain IS your pairing website.
5. **Add a Volume** mounted at `/app/sessions` — so linked sessions survive restarts.
6. No environment variables are needed. Railway sets `PORT` itself.
7. Wait for **Active**. Check `<your-domain>/health` — it should say `"ok": true`.

## Use it

1. Open your Railway domain.
2. Step 1: Server should say **● Online**.
3. Step 2: pick your country code, type your number **without the leading 0** (e.g. +255 → `712345678`).
4. Step 3: copy the code shown.
5. On **that same phone**, WhatsApp → Settings → Linked Devices → Link a Device → **Link with phone number instead** → enter the code **within 60 seconds**.
6. The bot will message you "YAS-TECH IS CONNECTED!" — then send `.ping` to test it.

## Why the pairing code will not give the "wrong number" trouble

- The page shows the exact number the code was made for, in red: "This code is ONLY for +255…".
- A 2nd request for the same number within 60s returns the **same** code — it never invalidates the first one.
- Numbers are normalised one way: `0712345678 + 255 → 255712345678`.
- If the socket drops **after** a code was issued, the server does **not** reconnect with a new socket (that would kill the code). It ends the session and you get a fresh code.
- Codes expire in 60 seconds — the page counts down and tells you to get a fresh one.

## Change the one command

Edit only `commands/ping.js`:
- change `name: 'ping'` to your command name,
- change the reply text inside `execute()`.

To add a 2nd command later, just drop another file in `commands/` — it loads automatically.
