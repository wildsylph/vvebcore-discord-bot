import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../../src/index";

const GUILD_ID = "111111111111111111";
const GENERAL_ID = "222222222222222222";
const RULES_ID = "333333333333333333";
const VOICE_ID = "444444444444444444";
const AUDIT_ID = "555555555555555555";
const AUDIT = `auditChannelId=${AUDIT_ID}&auditUser=${encodeURIComponent("jane@example.com")}`;

const channels = [
	{ id: VOICE_ID, type: 2, position: 0 },
	{ id: RULES_ID, type: 0, position: 1 },
	{ id: GENERAL_ID, type: 0, position: 0 },
	{ id: AUDIT_ID, type: 0, position: 2 },
];

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

/** Stub fetch so outbound Discord calls hit a fake API. */
function mockDiscord(
	opts: { channelsStatus?: number; inviteStatus?: number; auditStatus?: number } = {},
) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const fetchMock = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
		const url = input.toString();
		calls.push({ url, init });
		if (url.endsWith(`/guilds/${GUILD_ID}/channels`)) {
			return opts.channelsStatus
				? json({ message: "Unknown Guild", code: 10004 }, opts.channelsStatus)
				: json(channels);
		}
		if (/\/channels\/\d+\/invites$/.test(url)) {
			return opts.inviteStatus
				? json({ message: "Missing Permissions", code: 50013 }, opts.inviteStatus)
				: json({ code: "abc123", expires_at: "2030-01-01T00:00:00+00:00" });
		}
		if (url.endsWith(`/channels/${AUDIT_ID}/messages`)) {
			return opts.auditStatus
				? json({ message: "Missing Permissions", code: 50013 }, opts.auditStatus)
				: json({ id: "666666666666666666" });
		}
		return json({ message: "unexpected" }, 500);
	});
	vi.stubGlobal("fetch", fetchMock);
	return calls;
}

function createInvite(query = "", apiKey: string | null = "test-api-key", audit = AUDIT) {
	const qs = [query.replace(/^\?/, ""), audit].filter(Boolean).join("&");
	const headers: Record<string, string> = {};
	if (apiKey !== null) headers["X-API-Key"] = apiKey;
	return app.fetch(
		new Request(`http://local.test/guilds/${GUILD_ID}/invites${qs ? `?${qs}` : ""}`, {
			method: "POST",
			headers,
		}),
		env,
	);
}

describe("POST /guilds/{guildId}/invites", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("rejects requests without a valid API key", async () => {
		const calls = mockDiscord();
		expect((await createInvite("", null)).status).toBe(401);
		expect((await createInvite("", "wrong-key")).status).toBe(401);
		expect(calls).toHaveLength(0);
	});

	it("creates a single-use invite in the first text channel", async () => {
		const calls = mockDiscord();
		const res = await createInvite();
		const body = await res.json<any>();

		expect(res.status).toBe(200);
		expect(body).toEqual({
			success: true,
			result: {
				code: "abc123",
				url: "https://discord.gg/abc123",
				channelId: GENERAL_ID,
				expiresAt: "2030-01-01T00:00:00+00:00",
				auditMessageId: "666666666666666666",
			},
		});

		const inviteCall = calls[1];
		expect(inviteCall.url).toBe(`https://discord.com/api/v10/channels/${GENERAL_ID}/invites`);
		expect(new Headers(inviteCall.init?.headers).get("Authorization")).toBe("Bot test-bot-token");
		expect(JSON.parse(inviteCall.init?.body as string)).toEqual({
			max_uses: 1,
			max_age: 86400,
			unique: true,
			temporary: false,
		});
	});

	it("posts the audit message without allowing mentions", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
		try {
			const calls = mockDiscord();
			const res = await createInvite("", "test-api-key", `auditChannelId=${AUDIT_ID}&auditUser=${encodeURIComponent("@everyone")}`);
			expect(res.status).toBe(200);

			const auditCall = calls[2];
			expect(auditCall.url).toBe(`https://discord.com/api/v10/channels/${AUDIT_ID}/messages`);
			expect(JSON.parse(auditCall.init?.body as string)).toEqual({
				content: "Invite created for @everyone at <t:1796126400:F>.",
				allowed_mentions: { parse: [] },
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("requires auditChannelId and auditUser", async () => {
		const calls = mockDiscord();
		expect((await createInvite("", "test-api-key", "")).status).toBe(400);
		expect((await createInvite("", "test-api-key", `auditChannelId=${AUDIT_ID}`)).status).toBe(400);
		expect((await createInvite("", "test-api-key", "auditUser=jane")).status).toBe(400);
		expect((await createInvite("", "test-api-key", `auditChannelId=${AUDIT_ID}&auditUser=%20%20`)).status).toBe(400);
		expect(calls).toHaveLength(0);
	});

	it("rejects an audit channel outside the guild or that isn't text", async () => {
		const calls = mockDiscord();
		expect((await createInvite("", "test-api-key", "auditChannelId=999999999999999999&auditUser=jane")).status).toBe(404);
		expect((await createInvite("", "test-api-key", `auditChannelId=${VOICE_ID}&auditUser=jane`)).status).toBe(404);
		expect(calls.some((call) => call.url.endsWith("/invites"))).toBe(false);
	});

	it("withholds the invite when the audit message fails", async () => {
		mockDiscord({ auditStatus: 403 });
		const res = await createInvite();
		const body = await res.json<any>();

		expect(res.status).toBe(502);
		expect(body.success).toBe(false);
		expect(body.result).toBeUndefined();
		expect(JSON.stringify(body)).not.toContain("abc123");
		expect(body.errors[0].code).toBe(4006);
		expect(body.errors[1]).toEqual({ code: 50013, message: "Missing Permissions" });
	});

	it("uses the requested channel and maxAge", async () => {
		const calls = mockDiscord();
		const res = await createInvite(`?channelId=${RULES_ID}&maxAge=600`);

		expect(res.status).toBe(200);
		expect(calls[1].url).toContain(`/channels/${RULES_ID}/invites`);
		expect(JSON.parse(calls[1].init?.body as string).max_age).toBe(600);
	});

	it("returns 404 for a channel outside the guild", async () => {
		const calls = mockDiscord();
		const res = await createInvite("?channelId=999999999999999999");

		expect(res.status).toBe(404);
		expect(calls).toHaveLength(1); // never tried to create an invite
	});

	it("validates the guild ID and maxAge", async () => {
		mockDiscord();
		const badGuild = await app.fetch(
			new Request(`http://local.test/guilds/not-an-id/invites?${AUDIT}`, {
				method: "POST",
				headers: { "X-API-Key": "test-api-key" },
			}),
			env,
		);
		expect(badGuild.status).toBe(400);
		expect((await createInvite("?maxAge=9999999")).status).toBe(400);
	});

	it("passes through Discord errors", async () => {
		mockDiscord({ channelsStatus: 404 });
		expect((await createInvite()).status).toBe(404);

		mockDiscord({ inviteStatus: 403 });
		const res = await createInvite();
		const body = await res.json<any>();
		expect(res.status).toBe(403);
		expect(body.errors[0]).toEqual({ code: 50013, message: "Missing Permissions" });
	});

	it("maps unexpected Discord errors to 502", async () => {
		mockDiscord({ inviteStatus: 500 });
		expect((await createInvite()).status).toBe(502);
	});
});
