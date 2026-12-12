import { defineConfig } from "vitest/config";

// The canvas leg only: no vite app plugins. effect-ui-canvas ships
// TypeScript sources, which Node does not strip under node_modules.
export default defineConfig({
	test: {
		include: ["test/canvas.test.ts"],
		server: { deps: { inline: [/effect-ui-canvas/] } },
	},
});
