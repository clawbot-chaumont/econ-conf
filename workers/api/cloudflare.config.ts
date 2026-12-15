import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	accountId: "faa0e6477b1406bc058013989246a2b2",
	worker: {
		name: "econ-conf-api",
		compatibilityDate: "2026-12-14",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
		},
		triggers: [
			triggers.scheduled({
				schedule: "0 6 * * *",
			}),
		],
		env: {
			PUBLIC_SITE_URL: bindings.text("https://www.econwip.eu"),
			ALLOWED_ORIGINS: bindings.text("https://www.econwip.eu,https://econwip.eu,https://econ-conf-web.economicsconferences-app.workers.dev"),
			SUPABASE_URL: bindings.text("https://pqumpgxxspnevkpgjlvi.supabase.co"),
			DB_CORPUS: bindings.d1({
				name: "econ-conf-corpus",
				id: "eaef7d7b-98f9-4a80-ba57-8419d744450f",
			}),
			DB_CORPUS_V2: bindings.d1({
				name: "econ-conf-corpus-v2",
				id: "5e74f9d3-bf52-48ba-a1e2-062c31537d4c",
			}),
		},
	},
});
