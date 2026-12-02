import { ApiException, fromHono } from "chanfana";
import { Hono } from "hono";
import { ContentfulStatusCode } from "hono/utils/http-status";
import { InviteCreate } from "./endpoints/inviteCreate";

// Start a Hono app
const app = new Hono<{ Bindings: Env }>();

app.onError((err, c) => {
	if (err instanceof ApiException) {
		// If it's a Chanfana ApiException, let Chanfana handle the response
		return c.json(
			{ success: false, errors: err.buildResponse() },
			err.status as ContentfulStatusCode,
		);
	}

	console.error("Global error handler caught:", err); // Log the error if it's not known

	// For other errors, return a generic 500 response
	return c.json(
		{
			success: false,
			errors: [{ code: 7000, message: "Internal Server Error" }],
		},
		500,
	);
});

// Require a shared API key on every guild route
app.use("/guilds/*", async (c, next) => {
	const encoder = new TextEncoder();
	const given = encoder.encode(c.req.header("X-API-Key") ?? "");
	const expected = encoder.encode(c.env.API_KEY ?? "");

	if (
		expected.byteLength === 0 ||
		given.byteLength !== expected.byteLength ||
		!crypto.subtle.timingSafeEqual(given, expected)
	) {
		return c.json(
			{ success: false, errors: [{ code: 4001, message: "Unauthorized" }] },
			401,
		);
	}
	await next();
});

// Setup OpenAPI registry
const openapi = fromHono(app, {
	docs_url: "/",
	schema: {
		info: {
			title: "vvebcore Discord Bot API",
			version: "1.0.0",
			description: "Creates one-time-use Discord server invites.",
		},
	},
});

openapi.registry.registerComponent("securitySchemes", "apiKey", {
	type: "apiKey",
	in: "header",
	name: "X-API-Key",
});

openapi.post("/guilds/:guildId/invites", InviteCreate);

// Export the Hono app
export default app;
