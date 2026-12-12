import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// effect-ui-canvas ships TypeScript sources; Node does not strip types
		// under node_modules, so vitest transforms it like app code.
		server: { deps: { inline: [/effect-ui-canvas/] } },
	},
});
