import { contentJson, OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { AppContext } from "../types";

const DISCORD_API = "https://discord.com/api/v10";
const GUILD_TEXT_CHANNEL = 0;
const GUILD_ANNOUNCEMENT_CHANNEL = 5;
const snowflake = z.string().regex(/^\d{17,20}$/, "Must be a Discord ID");

type DiscordChannel = { id: string; type: number; position: number };
type DiscordInvite = { code: string; expires_at?: string | null };
type DiscordMessage = { id: string };
type DiscordError = { message?: string; code?: number };

export class InviteCreate extends OpenAPIRoute {
	public schema = {
		tags: ["Invites"],
		summary: "Create a one-time-use invite for a guild",
		description:
			"Creates a single-use invite and posts an audit message to auditChannelId. If channelId is omitted, the guild's first text channel is used.",
		operationId: "create-invite",
		security: [{ apiKey: [] }],
		request: {
			params: z.object({ guildId: snowflake }),
			query: z.object({
				channelId: snowflake.optional(),
				// Text channel in the same guild where the audit message is posted
				auditChannelId: snowflake,
				// Who the invite is for; written into the audit message
				auditUser: z.string().trim().min(1).max(100),
				// Seconds until the invite expires; 0 = never (Discord max is 7 days)
				maxAge: z.coerce.number().int().min(0).max(604800).default(86400),
			}),
		},
		responses: {
			"200": {
				description: "Invite created",
				...contentJson({
					success: z.boolean(),
					result: z.object({
						code: z.string(),
						url: z.string(),
						channelId: z.string(),
						expiresAt: z.string().nullable(),
						auditMessageId: z.string(),
					}),
				}),
			},
			"401": { description: "Missing or invalid API key" },
			"403": { description: "Bot lacks the Create Invite permission" },
			"404": { description: "Guild or channel not found, or bot not in guild" },
			"429": { description: "Rate limited by Discord" },
			"502": {
				description:
					"Unexpected Discord API error, or the audit message could not be posted (the invite code is then withheld)",
			},
		},
	};

	public async handle(c: AppContext) {
		const { params, query } = await this.getValidatedData<typeof this.schema>();
		const headers = {
			Authorization: `Bot ${c.env.DISCORD_BOT_TOKEN}`,
			"Content-Type": "application/json",
		};

		// Look up the guild's channels to pick (or validate) the invite channel
		const channelsRes = await fetch(`${DISCORD_API}/guilds/${params.guildId}/channels`, { headers });
		if (!channelsRes.ok) return discordError(c, channelsRes);
		const channels = await channelsRes.json<DiscordChannel[]>();

		const channel = query.channelId
			? channels.find((ch) => ch.id === query.channelId)
			: channels
					.filter((ch) => ch.type === GUILD_TEXT_CHANNEL)
					.sort((a, b) => a.position - b.position)[0];

		const auditChannel = channels.find((ch) => ch.id === query.auditChannelId);
		if (
			!auditChannel ||
			(auditChannel.type !== GUILD_TEXT_CHANNEL && auditChannel.type !== GUILD_ANNOUNCEMENT_CHANNEL)
		) {
			return c.json(
				{
					success: false,
					errors: [{ code: 4005, message: "Audit channel not found in this guild, or not a text channel" }],
				},
				404,
			);
		}

		if (!channel) {
			return c.json(
				{
					success: false,
					errors: [
						{
							code: 4004,
							message: query.channelId
								? "Channel not found in this guild"
								: "Guild has no text channel to create an invite in",
						},
					],
				},
				404,
			);
		}

		const inviteRes = await fetch(`${DISCORD_API}/channels/${channel.id}/invites`, {
			method: "POST",
			headers: { ...headers, "X-Audit-Log-Reason": "Created via invite API" },
			body: JSON.stringify({
				max_uses: 1,
				max_age: query.maxAge,
				unique: true, // always mint a new code instead of reusing a matching one
				temporary: false,
			}),
		});
		if (!inviteRes.ok) return discordError(c, inviteRes);
		const invite = await inviteRes.json<DiscordInvite>();

		// Write the audit entry. <t:unix:F> renders in each viewer's own time zone.
		const unix = Math.floor(Date.now() / 1000);
		const auditRes = await fetch(`${DISCORD_API}/channels/${auditChannel.id}/messages`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				content: `Invite created for ${query.auditUser} at <t:${unix}:F>.`,
				allowed_mentions: { parse: [] }, // never ping anyone, whatever auditUser contains
			}),
		});
		if (!auditRes.ok) {
			// The invite exists but is never handed out, so no unaudited invite can be used.
			console.error("Audit message failed; withholding invite", invite.code);
			const res = await discordError(c, auditRes);
			return c.json(
				{
					success: false,
					errors: [
						{
							code: 4006,
							message: "Invite was created but the audit message could not be posted, so the invite was withheld",
						},
						...((await res.json<{ errors: unknown[] }>()).errors ?? []),
					],
				},
				502,
			);
		}
		const auditMessage = await auditRes.json<DiscordMessage>();

		return {
			success: true,
			result: {
				code: invite.code,
				url: `https://discord.gg/${invite.code}`,
				channelId: channel.id,
				expiresAt: invite.expires_at ?? null,
				auditMessageId: auditMessage.id,
			},
		};
	}
}

async function discordError(c: AppContext, res: Response) {
	const body = await res.json<DiscordError>().catch((): DiscordError => ({}));
	console.error("Discord API error", res.status, body);

	// 403 = missing permission, 404 = unknown guild/channel (or bot not in guild), 429 = rate limited
	const status = res.status === 403 || res.status === 404 || res.status === 429 ? res.status : 502;
	return c.json(
		{
			success: false,
			errors: [{ code: body.code ?? status, message: body.message ?? "Discord API error" }],
		},
		status,
	);
}
