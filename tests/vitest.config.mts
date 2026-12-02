import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: {
				configPath: "./wrangler.jsonc",
			},
			miniflare: {
				compatibilityFlags: ["experimental", "nodejs_compat"],
				bindings: {
					DISCORD_BOT_TOKEN: "test-bot-token",
					API_KEY: "test-api-key",
				},
			},
		}),
	],
	esbuild: {
		target: "esnext",
	},
});
