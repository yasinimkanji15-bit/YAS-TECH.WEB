# YAS-TECH BOT — Multi-user WhatsApp Web edition

The existing `public/pair.html` interface is preserved. Each visitor can request a pairing code for their own WhatsApp number. Each linked number has a separate `whatsapp-web.js` Client and `LocalAuth` profile.

## Railway deployment

1. Deploy this repository using the included Dockerfile.
2. Add a Railway Volume mounted at `/data`. This is required to preserve linked WhatsApp sessions across redeploys/restarts.
3. Set `DATA_DIR=/data` and optionally `MAX_ACTIVE_SESSIONS=3` in Variables.
4. Ensure the Railway service has enough RAM/CPU. Each active WhatsApp Web client runs its own Chromium browser and uses significant memory. Increase `MAX_ACTIVE_SESSIONS` only after checking resource usage.
5. Redeploy.

## Notes

- `MAX_ACTIVE_SESSIONS` limits simultaneous browser sessions to protect the Railway service; default is 3. When full, the website returns a capacity message rather than crashing.
- Pairing codes are personal and must only be entered on the WhatsApp account whose number was submitted.
- Session data is sensitive. Keep `/data` private and never publish or share it.
- This project uses the unofficial WhatsApp Web interface through whatsapp-web.js. WhatsApp Web changes can temporarily break compatibility; this is not an official WhatsApp Business API integration.
