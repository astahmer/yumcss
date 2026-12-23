/** Files that cannot import a CSS carrier are never parsed, and every file that does import one still is. */
import { describe, expect, test } from "vitest";
import { SOURCE_SCANNER_SERVICE } from "../src/source-scanner.ts";
import { CssSourceScannerService } from "../src/vite/css-source-scanner.ts";

const countingScanner = (matchers: readonly (string | RegExp)[] = ["css", "design"]) => {
	const parsed: string[] = [];
	const scanner = new CssSourceScannerService(matchers, {
		isScriptFile: SOURCE_SCANNER_SERVICE.isScriptFile,
		languageForFile: SOURCE_SCANNER_SERVICE.languageForFile,
		parse: (input) => {
			parsed.push(input.file);
			return SOURCE_SCANNER_SERVICE.parse(input);
		},
	});
	return { scanner, parsed };
};

const carriers = (code: string, matchers?: readonly (string | RegExp)[], file = "app.tsx") => {
	const { scanner, parsed } = countingScanner(matchers);
	return { names: [...scanner.findImports(code, file)], parses: parsed.length };
};

describe("CSS import gate", () => {
	test.each([
		["an escape in a string", String.raw`export const line = "a\nb";`],
		["the word css", `export const cssText = "color: red"; element.style.cssText = cssText;`],
		["an authored stylesheet", `import "./app.css";`],
		["a longer module name", `import { css } from "./my-css"; import x from "./css-tools";`],
		["a path through a css folder", `import { reset } from "./css/reset";`],
		["the word design", `// the design of this module\nexport const design = 1;`],
		["an escape next to imports", String.raw`import a from "./a";` + "\n" + String.raw`a("\\");`],
	])("does not parse a module with %s", (_name, code) => {
		expect(carriers(code)).toEqual({ names: [], parses: 0 });
	});

	test.each([
		["a bare source", `import { css } from "css";`],
		["single quotes", `import { css } from './css';`],
		["a package path", `import { css } from "yumcss/css";`],
		["no space before the source", `import{css}from"./css";`],
		["a comment before the source", `import { css } from /* styles */ "./css";`],
		["a source on its own line", `import { css }\n\tfrom\n\t"../ui/css";`],
		...["ts", "tsx", "js", "jsx"].flatMap((extension) => [
			[`a .${extension} source`, `import { css } from "./css.${extension}";`],
			[`a .generated.${extension} source`, `import { css } from "./css.generated.${extension}";`],
		]),
		["a .generated source", `import { css } from "./css.generated";`],
		["the second name", `import { css } from "@acme/design";`],
		["a hexadecimal escape", String.raw`import { css } from "./c\x73s";`],
		["a unicode escape", String.raw`import { css } from './\u{63}ss';`],
		["an escaped slash", String.raw`import { css } from ".\/css";`],
		["an escape behind a comment", String.raw`import { css } from /* a */ "./c\x73s";`],
		[
			"an escape behind a line comment",
			String.raw`import { css } from // a` + "\n" + String.raw`"./c\x73s";`,
		],
		["a factory", `import { createCss } from "yumcss/css"; const css = createCss(preset);`],
		[
			"the strict DOM factory",
			`import { createCss } from "yumcss/react-strict-dom"; const css = createCss({});`,
		],
	])("finds a carrier imported through %s", (_name, code) => {
		expect(carriers(code!)).toEqual({ names: ["css"], parses: 1 });
	});

	test("custom names are matched as text, not as patterns", () => {
		expect(carriers(`import { css } from "./a+b.styles";`, ["a+b.styles"]).names).toEqual(["css"]);
		expect(carriers(`import { css } from "./aab-styles";`, ["a+b.styles"]).parses).toBe(0);
	});

	test("a regular expression can accept any source, so every module is parsed", () => {
		expect(carriers(`import { css } from "./theme";`, [/theme$/u])).toEqual({
			names: ["css"],
			parses: 1,
		});
		expect(carriers(`export const a = 1;`, [/theme$/u]).parses).toBe(1);
	});

	test("a component file is searched like a script", () => {
		const code = `<script setup lang="ts">\nimport { css } from "./css";\n</script>\n<template><p /></template>`;
		expect(carriers(code, undefined, "app.vue").names).toEqual(["css"]);
	});
});
