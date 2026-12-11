import { CodemodAdapterKit, defineCodemodAdapter } from "../external-adapters.ts";
import {
	CodemodAdapterId,
	StyleHostRepresentationKind,
	StyleNamedRuleStrategy,
} from "../identifiers.ts";

/** Bamboo CSS uses the Panda-compatible styled-system object dialect. */
export default defineCodemodAdapter({
	id: CodemodAdapterId.Bamboo,
	officialApi: {
		pluginSystems: ["presets", "plugins", "patterns", "recipes"],
		compilerIntegrations: ["@bamboocss/dev", "@bamboocss/vite"],
	},
	patterns: [{ name: "css", regex: /\bcss\s*\(\s*\{/g }],
	packages: {
		packages: [
			CodemodAdapterKit.dependency("@bamboocss/dev", "development").packages[0]!,
			CodemodAdapterKit.dependency("@bamboocss/vite", "development").packages[0]!,
		],
		files: ["bamboo.config.ts"],
	},
	capabilities: CodemodAdapterKit.allRuleCapabilities(CodemodAdapterId.Bamboo, "partial", {
		"theme-context": "partial",
		"runtime-context": "unsupported",
		composition: "partial",
		"plugin-transforms": "partial",
		"framework-semantics": "exact",
		components: "unsupported",
		"font-face": "unsupported",
		"global-rules": "unsupported",
		keyframes: "unsupported",
		layers: "unsupported",
		"supports-rules": "unsupported",
		"property-rules": "unsupported",
	}),
	namedRuleStrategy: StyleNamedRuleStrategy.ClassMap,
	migration: {
		targetPolicy: {
			handlesHostRewrites: true,
			dynamicClassCarrier: true,
			handlesFrameworkSemantics: true,
			hostRepresentation: StyleHostRepresentationKind.Class,
		},
	},
	detectPatterns: [/styled-system\/css/, /@bamboocss\/(?:dev|vite)/],
	sourceModules: ["styled-system/css"],
	// Generated helper module: importing it for side effects does nothing.
	sourceModulesSideEffectFree: ["styled-system/css"],
	configFiles: ["bamboo.config.ts", "package.json"],
	emit(program, { programObject }) {
		return {
			text: `css(${programObject(program)})`,
			imports: ['import { css } from "styled-system/css";'],
		};
	},
});
