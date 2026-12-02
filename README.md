# vvebcore Discord Bot

A Cloudflare Worker (Hono + [chanfana](https://chanfana.com)) that creates **one-time-use Discord server invites** on request, logs each one to an audit channel, and returns the invite as JSON. The bot only uses Discord's REST API, so it never connects to the gateway and won't show as "online".

## API

`POST /guilds/{guildId}/invites`

| Where  | Name        | Required | Notes |
|--------|-------------|----------|-------|
| header | `X-API-Key` | yes      | Must match the `API_KEY` secret |
| query  | `auditChannelId` | yes | Text channel in the same server where the audit message is posted. |
| query  | `auditUser` | yes      | Who the invite is for (1–100 chars). Written into the audit message; mentions never ping. |
| query  | `channelId` | no       | Channel to create the invite in. Defaults to the guild's first text channel. |
| query  | `maxAge`    | no       | Seconds until expiry, `0`–`604800` (`0` = never). Default `86400` (24 h). |

```bash
curl -X POST "https://<your-worker>.workers.dev/guilds/<guildId>/invites?auditChannelId=<channelId>&auditUser=jane%40example.com&maxAge=3600" \
  -H "X-API-Key: <API_KEY>"
```

```json
{
  "success": true,
  "result": {
    "code": "aBcD1234",
    "url": "https://discord.gg/aBcD1234",
    "channelId": "222222222222222222",
    "expiresAt": "2026-12-02T03:00:00+00:00",
    "auditMessageId": "1234567890123456789"
  }
}
```

Each successful call posts `Invite created for {auditUser} at {timestamp}.` to the audit channel. The timestamp is a Discord timestamp, so it shows in each reader's own time zone. If the audit message can't be posted, the call returns `502` and **withholds the invite code**, so an invite can never be used without being logged.

Errors: `401` bad or missing API key · `400` invalid input · `403` bot lacks **Create Invite** in that channel · `404` unknown guild/channel, audit channel not in the guild or not a text channel, or the bot isn't in the guild · `429` Discord rate limit · `502` other Discord errors.

Interactive OpenAPI docs are served at `/`.

## Discord setup

1. Go to <https://discord.com/developers/applications> and click **New Application**.
2. On the **Bot** tab, click **Reset Token** and copy the token (it's shown only once). Turn off **Public Bot**. Leave the privileged intents off.
3. Under **OAuth2 → URL Generator**, set **Integration Type** to **Guild Install**, select the **`bot`** scope and the **View Channels**, **Create Instant Invite** and **Send Messages** permissions (`permissions=3073`). Open the generated URL and add the bot to your server.
4. If channels have permission overrides, make sure the bot's role can still **View Channel** and **Create Invite** in the invite channel, and **View Channel** and **Send Messages** in the audit channel.
5. In Discord, go to **User Settings → Advanced** and turn on **Developer Mode**. Then right-click the server → **Copy Server ID** (and a channel → **Copy Channel ID** if needed).

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in DISCORD_BOT_TOKEN and API_KEY
npm run dev                      # http://localhost:8787
```

After adding or renaming secrets/bindings, run `npm run cf-typegen` to regenerate `worker-configuration.d.ts`.

## Deploy

```bash
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put API_KEY
npm run deploy
npx wrangler tail   # live logs
```

## Tests

```bash
npm test
```

Integration tests in `tests/integration/` stub `fetch`, so they never call Discord.
