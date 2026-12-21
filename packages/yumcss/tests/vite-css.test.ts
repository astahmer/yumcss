import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { build } from "vite";
import { createTwAdapter } from "../src/tw/adapter.ts";
import { createUnsafeCss } from "../src/unsafe/css.ts";
import { createCss } from "../src/css/create-css.ts";
import { firstThatWorks } from "../src/css/index.ts";
import { createNamedAtomsStrategy } from "../src/css/named-atoms-strategy.ts";
import { createStyleXAdapter } from "../src/css/stylex-adapter.ts";
import { examplePreset } from "@yumcss/example-preset";
import { realWorldPreset } from "./fixtures/tsc/real-world-theme.ts";
import { yumcssExtractVite } from "../src/vite/css.ts";
import { createYumCSSEngineContext } from "../src/vite/engine-context.ts";
import { stackFoldVite } from "../src/vite/stack-fold.ts";
import { createCssExtractionService, createCssSourceScanner } from "../src/vite/css-extract.ts";
import {
	analyzeCssInlineArguments,
	CSS_INLINE_UNKNOWN,
	CssInlineResidualCode,
} from "../src/vite/css-inline-analysis.ts";
import {
	CssSourceScannerService,
	findCssCarrierImportSources,
} from "../src/vite/css-source-scanner.ts";
import { SOURCE_SCANNER_SERVICE } from "../src/source-scanner.ts";
import { NodeKind } from "../src/ast-node-kind.ts";
import type {
	CssArtifactExtractor,
	CssDiagnosticReporter,
	CssSourceScanner,
} from "../src/vite/css-extraction-contracts.ts";

const scan = (matchers: readonly (string | RegExp)[] = []) => createCssSourceScanner(matchers);
const extract = (matchers: readonly (string | RegExp)[] = []) =>
	createCssExtractionService({ matchers, preset: examplePreset });
const inline = () =>
	createCssExtractionService({ matchers: [], preset: examplePreset, className: twMode() });
import { createCssSourceService } from "../src/vite/css-source-service.ts";

test("findAuthoredCssImports reports explicit web stylesheet imports", () => {
	const code = `
		import "./globals.css";
		import styles from "@acme/theme/styles.css?inline";
		import { css } from "./design";
	`;
	const imports = scan().findAuthoredImports(code, "src/main.tsx");

	expect(imports).toHaveLength(2);
	expect(imports[0]).toMatchObject({
		file: "src/main.tsx",
		source: "./globals.css",
		kind: "side-effect",
		line: 2,
	});
	expect(imports[1]).toMatchObject({
		source: "@acme/theme/styles.css?inline",
		kind: "binding",
		line: 3,
	});
});

test("findCssCallSites reports extraction coverage with provenance", () => {
	const code = `
		import { css } from "./design";
		const color = "$blue-500";
		const a = css.class({ $text: { color: "$blue-500" } });
		const b = css({ $text: { color } });
	`;
	const sites = scan().findCallSites(code, "src/card.tsx", new Set(["css"]));

	expect(sites).toHaveLength(2);
	expect(sites[0]).toMatchObject({
		callKind: "css.class",
		line: 4,
		staticArguments: 1,
		dynamicArguments: 0,
	});
	expect(sites[1]).toMatchObject({
		callKind: "css",
		line: 5,
		staticArguments: 1,
		dynamicArguments: 0,
	});
	expect(sites).toMatchInlineSnapshot(`
		[
		  {
		    "callKind": "css.class",
		    "column": 13,
		    "dynamicArguments": 0,
		    "end": 120,
		    "file": "src/card.tsx",
		    "line": 4,
		    "start": 76,
		    "staticArguments": 1,
		  },
		  {
		    "callKind": "css",
		    "column": 13,
		    "dynamicArguments": 0,
		    "end": 159,
		    "file": "src/card.tsx",
		    "line": 5,
		    "start": 134,
		    "staticArguments": 1,
		  },
		]
	`);
});

test("findCssImports discovers same-module CSS factory carriers", () => {
	const code = `
		import { createCss as makeCss } from "yumcss/css";
		const css = makeCss(preset);
		css.class({ color: "red" });
	`;

	expect(scan(["css"]).findImports(code, "src/card.tsx")).toEqual(new Set(["css"]));
});

test("diagnoseCssSources reports unsupported constructs and missed extraction", () => {
	const code = `
		import { css } from "./design";
		const color = getColor();
		const spin = getSpin();
		css.keyframes({ from: { opacity: 0 } });
		css.keyframes(spin);
		css.class({ $text: { color } });
	`;
	const diagnostics = extract().diagnose(code, "src/card.tsx", new Set(["css"]));

	expect(diagnostics).toHaveLength(2);
	expect(diagnostics[0]).toMatchObject({
		kind: "unsupported-construct",
		line: 6,
		message: "css.keyframes needs one static object literal body.",
		suggestion: expect.stringContaining("authored CSS"),
	});
	expect(diagnostics[1]).toMatchObject({
		kind: "missing-extraction",
		line: 7,
		message: expect.stringContaining("dynamic"),
		suggestion: expect.stringContaining("css.vars"),
	});
	expect(diagnostics).toMatchInlineSnapshot(`
		[
		  {
		    "column": 3,
		    "end": 153,
		    "file": "src/card.tsx",
		    "kind": "unsupported-construct",
		    "line": 6,
		    "message": "css.keyframes needs one static object literal body.",
		    "start": 134,
		    "suggestion": "Keep every step and declaration literal, or keep the @keyframes rule in authored CSS.",
		  },
		  {
		    "column": 3,
		    "end": 188,
		    "file": "src/card.tsx",
		    "kind": "missing-extraction",
		    "line": 7,
		    "message": "css.class has dynamic argument(s); only literal style objects enter the generated stylesheet.",
		    "start": 157,
		    "suggestion": "Keep the style shape literal for build-time extraction, or use css.vars for dynamic values and verify the runtime path.",
		  },
		]
	`);
});

test("diagnoseCssSources ignores shadowed unsupported CSS members", () => {
	const code = 'import { css } from "./design"; function render(css) { css.keyframes(getSpin()); }';

	const diagnostics = extract().diagnose(code, "src/card.ts", new Set(["css"]));

	expect(diagnostics).toEqual([]);
});

test("diagnoseCssSources keeps authored @property rules in the explicit CSS lane", () => {
	const code = `
		import { css } from "./design";
		css.property({ name: "--progress", syntax: "<number>" });
	`;
	const diagnostics = extract().diagnose(code, "src/progress.tsx", new Set(["css"]));

	expect(diagnostics).toMatchObject([
		{
			kind: "unsupported-construct",
			message: "Authored @property rules are not extracted yet.",
			suggestion: expect.stringContaining("authored CSS"),
		},
	]);
});

test("diagnoseCssSources reports dynamic React Strict DOM web entries", () => {
	const code = `
		import { createCss } from "yumcss/react-strict-dom";
		const css = createCss();
		css.create({ opacity: (value) => ({ opacity: value }) });
	`;
	const id = "src/card.tsx";
	const names = scan().findImports(code, id);
	const diagnostics = extract().diagnose(code, id, names);

	expect(names).toEqual(new Set(["css"]));
	expect(diagnostics).toHaveLength(1);
	expect(diagnostics[0]).toMatchObject({
		kind: "missing-extraction",
		message: expect.stringContaining("css.create"),
		suggestion: expect.stringContaining("style shape literal"),
	});
});

test("extractCssSources records stable call provenance without changing styles", () => {
	const code = `\n\nimport { css as design } from "./design";\nconst a = design.class({ $text: { color: "$blue-500" } });`;
	const sources = extract().extract(code, "/src/card.tsx", new Set(["design"]));

	expect(sources).toHaveLength(1);
	expect(sources[0]).toMatchObject({
		style: { color: "#3182ce" },
		provenance: {
			file: "/src/card.tsx",
			line: 4,
			column: 11,
			callKind: "css.class",
		},
	});
	expect(sources[0]!.provenance.end).toBeGreaterThan(sources[0]!.provenance.start);
	expect(sources).toMatchInlineSnapshot(`
		[
		  {
		    "provenance": {
		      "callKind": "css.class",
		      "column": 11,
		      "end": 101,
		      "file": "/src/card.tsx",
		      "line": 4,
		      "start": 54,
		    },
		    "style": {
		      "color": "#3182ce",
		    },
		  },
		]
	`);
});

test("extractCssFile keeps styles and var keys equivalent in one parse", () => {
	const code = `
		import { css } from "./design";
		css({ $text: { color: "$blue-500" } });
		css.vars({ color: "runtime" });
	`;
	const names = scan(["css"]).findImports(code, "app.ts");
	const combined = extract(["css"]).extractFile(code, "app.ts");

	expect(combined.sources).toEqual(extract().extract(code, "app.ts", names));
	expect(combined.varKeys).toEqual(scan().findVarKeys(code, "app.ts", names));
});

test("isCssSource matches css/design basenames", () => {
	const matchers = ["css", "design"];
	expect(scan(matchers).matches("./design")).toBe(true);
	expect(scan(matchers).matches("../css.ts")).toBe(true);
	expect(scan(matchers).matches("./css.generated.ts")).toBe(true);
	expect(scan(matchers).matches("yumcss/css.generated")).toBe(true);
	expect(scan(matchers).matches("yumcss/design")).toBe(true);
	expect(scan(matchers).matches("./styles")).toBe(false);
});

test("findCssImports collects named, default and aliased css bindings", () => {
	const code = `
		import { css } from "./design";
		import styles from "./css";
		import { css as wind } from "yumcss/design";
		import { tw } from "./tw";
	`;
	expect(scan(["css", "design"]).findImports(code, "app.tsx")).toEqual(
		new Set(["css", "styles", "wind"]),
	);
});

test("findCssImports accepts named carriers and ignores factories and type imports", () => {
	const code = `
		import { createCss as makeCss, untypedCss } from "./css";
		import type { CssFn } from "./css";
		import { createDesignCss, dss as design } from "./design";
	`;

	expect(scan(["css", "design"]).findImports(code, "app.tsx")).toEqual(
		new Set(["untypedCss", "design"]),
	);
});

test("the CSS scanner ignores stylesheet and virtual module ids", () => {
	const scanner = createCssExtractionService({ matchers: ["css"], preset: examplePreset }).scanner;
	const source = 'import { css } from "./design"; css({ color: "red" });';

	expect(scanner.findImports(source, "styles.css")).toEqual(new Set());
	expect(scanner.findAuthoredImports(source, "styles.css")).toEqual([]);
	expect(scanner.findCallSites(source, "\0yumcss:css.css", new Set(["css"]))).toEqual([]);
	expect(scanner.findVarKeys(source, "styles.css", new Set(["css"]))).toEqual([]);
});

test("shares one parsed document across CSS inspection operations", () => {
	let parseCount = 0;
	const sharedScanner = {
		...SOURCE_SCANNER_SERVICE,
		parse: (document: Parameters<typeof SOURCE_SCANNER_SERVICE.parse>[0]) => {
			parseCount++;
			return SOURCE_SCANNER_SERVICE.parse(document);
		},
	};
	const scanner = new CssSourceScannerService(["design"], sharedScanner);
	const source = 'import { css } from "./design"; css({ color: "red" });';

	scanner.inspect(source, "src/card.tsx");
	scanner.findImports(source, "src/card.tsx");
	scanner.findAuthoredImports(source, "src/card.tsx");
	scanner.findCallSites(source, "src/card.tsx", new Set(["css"]));
	scanner.findVarKeys(source, "src/card.tsx", new Set(["css"]));

	expect(parseCount).toBe(1);
	expect(scanner.inspect(source, "src/card.tsx")).toMatchInlineSnapshot(`
		{
		  "authoredCss": [],
		  "cssDiagnostics": [],
		  "cssNames": Set {
		    "css",
		  },
		  "cssSources": [
		    {
		      "callKind": "css",
		      "column": 33,
		      "dynamicArguments": 0,
		      "end": 53,
		      "file": "src/card.tsx",
		      "line": 1,
		      "start": 32,
		      "staticArguments": 1,
		    },
		  ],
		}
	`);
	scanner.findImports(source.replace("red", "blue"), "src/card.tsx");
	expect(parseCount).toBe(2);
});

test("skips irrelevant CSS import scans without missing escaped source paths", () => {
	let parseCount = 0;
	const sharedScanner = {
		...SOURCE_SCANNER_SERVICE,
		parse: (document: Parameters<typeof SOURCE_SCANNER_SERVICE.parse>[0]) => {
			parseCount++;
			return SOURCE_SCANNER_SERVICE.parse(document);
		},
	};
	const scanner = new CssSourceScannerService(["css", "design"], sharedScanner);
	const unrelated = Array.from(
		{ length: 1_000 },
		(_, index) => `export const value${index} = ${index};`,
	);
	const escapedImport = String.raw`import styles from "./c\u0073s";`;

	for (const [index, source] of unrelated.entries())
		expect(scanner.findImports(source, `src/unrelated-${index}.tsx`)).toEqual(new Set());
	expect(parseCount).toBe(0);
	expect(scanner.findImports(escapedImport, "src/escaped-import.tsx")).toEqual(new Set(["styles"]));
	expect(findCssCarrierImportSources(escapedImport, "src/escaped-import.tsx", ["css"])).toEqual([
		"./css",
	]);
	expect(parseCount).toBe(1);
});

test("retains recently used parsed programs when the bounded cache grows", () => {
	let parseCount = 0;
	const sharedScanner = {
		...SOURCE_SCANNER_SERVICE,
		parse: (document: Parameters<typeof SOURCE_SCANNER_SERVICE.parse>[0]) => {
			parseCount++;
			return SOURCE_SCANNER_SERVICE.parse(document);
		},
	};
	const scanner = new CssSourceScannerService([], sharedScanner);
	const parse = (index: number): void => {
		scanner.parse(`const value = ${index};`, `src/module-${index}.ts`);
	};

	for (let index = 0; index < 256; index++) parse(index);
	parse(0);
	parse(256);
	const parseCountAfterGrowth = parseCount;
	parse(0);
	parse(1);

	expect(parseCountAfterGrowth).toBe(257);
	expect(parseCount).toBe(258);
});

test("css extraction façade accepts substituted policy ports", () => {
	const scanner: CssSourceScanner = {
		matches: () => true,
		parse: () => ({ type: NodeKind.Program }),
		findImports: () => new Set(["css"]),
		inspect: () => ({
			authoredCss: [],
			cssNames: new Set(["css"]),
			cssSources: [],
			cssDiagnostics: [],
		}),
		findAuthoredImports: () => [],
		findCallSites: () => [],
		findVarKeys: () => ["runtime__color"],
	};
	const artifacts: CssArtifactExtractor = {
		extract: () => [],
		extractFile: () => ({ sources: [], varKeys: ["runtime__color"], keyframes: [] }),
	};
	const diagnostics: CssDiagnosticReporter = { diagnose: () => [] };
	const service = createCssExtractionService({
		matchers: [],
		preset: examplePreset,
		scanner,
		artifacts,
		diagnostics,
		rewriter: { inline: (code) => ({ code: `${code}!`, inlined: 1, varKeys: [] }) },
	});

	expect(service.extractFile("ignored", "ignored.ts")).toEqual({
		sources: [],
		varKeys: ["runtime__color"],
		keyframes: [],
	});
	expect(service.inline("code", "ignored.ts", new Set(["css"]))).toEqual({
		code: "code!",
		inlined: 1,
		varKeys: [],
	});
});

test("the shared source service composes the extraction façade", () => {
	const calls: string[] = [];
	const service = createCssSourceService({
		scanner: {
			matches: () => true,
			parse: () => ({ type: NodeKind.Program }),
			findImports: () => {
				calls.push("scan");
				return new Set(["css"]);
			},
			inspect: () => ({
				authoredCss: [],
				cssNames: new Set(["css"]),
				cssSources: [],
				cssDiagnostics: [],
			}),
			findAuthoredImports: () => [],
			findCallSites: () => [],
			findVarKeys: () => [],
		},
		artifacts: {
			extract: () => [],
			extractFile: () => {
				calls.push("extract");
				return { sources: [], varKeys: [], keyframes: [] };
			},
		},
	});

	service.extractFile("source", "app.ts", ["css"], examplePreset);
	expect(calls).toEqual(["extract"]);
});

test("extractCssStyles resolves design modules in literal calls", () => {
	const code = `
		import { css } from "./design";
		const a = css({ $frame: { w: "20", fill: "$blue-500" } });
		const b = css.class({ $layout: { flow: "stackY", gap: "16" } });
		const c = css.raw({ $text: { color: "$red-300" } });
	`;
	const styles = extract().extractStyles(code, "app.ts", new Set(["css"]));
	expect(styles).toEqual([
		{ width: "20px", backgroundColor: "#3182ce" },
		{ display: "flex", flexDirection: "column", gap: "16px" },
		{ color: "#FC8181" },
	]);
	expect(styles).toMatchInlineSnapshot(`
		[
		  {
		    "backgroundColor": "#3182ce",
		    "width": "20px",
		  },
		  {
		    "display": "flex",
		    "flexDirection": "column",
		    "gap": "16px",
		  },
		  {
		    "color": "#FC8181",
		  },
		]
	`);
});

test("extractCssStyles registers const-backed candidates and skips unbounded calls", () => {
	const code = `
		import { css } from "./design";
		const color = "$blue-500";
		const a = css({ $frame: { fill: color } });
		const b = css({ $frame: { w: "20" } }, { $frame: { h: "20" } });
	`;
	// A same-module const is a finite, proven value -> its resolved rule is
	// registered as a candidate; the runtime call still selects it.
	expect(extract().extractStyles(code, "app.ts", new Set(["css"]))).toEqual([
		{ backgroundColor: "#3182ce" },
		{ width: "20px" },
		{ height: "20px" },
	]);
	// Genuinely unbounded values stay conservative.
	const unbounded = `
		import { css } from "./design";
		const pick = () => "$blue-500";
		const a = css({ $frame: { fill: pick() } });
	`;
	expect(extract().extractStyles(unbounded, "app.ts", new Set(["css"]))).toEqual([]);
});

test("extractCssStyles ignores raw css() from non-matching sources", () => {
	const code = `
		import { other } from "./not-css";
		const a = other({ $frame: { w: "20" } });
	`;
	expect(extract().extractStyles(code, "app.ts", new Set(["css"]))).toEqual([]);
});

/** Minimal bridge + variants for the tailwind-mode inlining tests. */
const twMode = () =>
	createTwAdapter({
		preset: examplePreset,
		variants: { hover: { join: ":" }, sm: { join: ":" } },
		bridge: {
			color: { "#3182ce": "text-blue-500" },
			"background-color": { "#E53E3E": "bg-red-500" },
		},
	});

test("inlineCssCalls rewrites literal css() calls to Tailwind classes", () => {
	const code = `
		import { css } from "./design";
		const a = css.class({ $text: { color: "$blue-500" } });
		const b = css({ $frame: { fill: "$red-500" } });
		const c = css({ $frame: { fill: "$red-500" } }, { $frame: { w: "20" } });
	`;
	const result = inline().inline(code, "app.ts", new Set(["css"]));
	expect(result.inlined).toBe(3);
	expect(result.code).toContain('const a = "text-blue-500";');
	expect(result.code).toContain('const b = {"backgroundColor":"bg-red-500"};');
	expect(result.code).toContain(
		'const c = {"backgroundColor":"bg-red-500","width":"[width:20px]"};',
	);
	expect(result).toMatchInlineSnapshot(`
		{
		  "code": "
				import { css } from "./design";
				const a = "text-blue-500";
				const b = {"backgroundColor":"bg-red-500"};
				const c = {"backgroundColor":"bg-red-500","width":"[width:20px]"};
			",
		  "inlined": 3,
		  "varKeys": [],
		}
	`);
});

test("inlineCssCalls folds static css props compositions", () => {
	const runtimeCss = createCss(examplePreset);
	const expected = runtimeCss.props(runtimeCss({ display: "flex", padding: 4 }, { padding: 8 }));
	const code = `
		import { css } from "./design";
		const props = css.props(css(
			{ display: "flex", padding: 4 },
			{ padding: 8 },
		));
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain(
		`const props = {style:undefined,className:${JSON.stringify(expected.className)}};`,
	);
	expect(result.code).not.toContain("css.props");
	expect(result.code).not.toContain("css(");
});

test("inlineCssCalls keeps dynamic css props compositions on the runtime path", () => {
	const code = `
		import { css } from "./design";
		const color = getColor();
		const props = css.props(css({ color }));
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.code).toContain("css.props(css({ color }))");
});

test("inlineCssCalls leaves raw/props and unsupported calls untouched", () => {
	const code = `
		import { css } from "./design";
		const color = "$blue-500";
		const a = css.class({ $text: { color } });
		const b = css.raw({ $text: { color: "$blue-500" } });
		const c = css.props({});
		const d = css.class({ $text: { color: "$blue-500" } }, { $frame: { fill: "$red-500" } });
	`;
	const result = inline().inline(code, "app.ts", new Set(["css"]));
	expect(result.inlined).toBe(2);
	expect(result.code).toContain('const a = "text-blue-500";');
	expect(result.code).toContain('const b = css.raw({ $text: { color: "$blue-500" } });');
	expect(result.code).toContain("const c = css.props({});");
	// Multi-arg class calls are still inlined (merged).
	expect(result.code).toContain('const d = "text-blue-500 bg-red-500";');
	expect(result).toMatchInlineSnapshot(`
		{
		  "code": "
				import { css } from "./design";
				const color = "$blue-500";
				const a = "text-blue-500";
				const b = css.raw({ $text: { color: "$blue-500" } });
				const c = css.props({});
				const d = "text-blue-500 bg-red-500";
			",
		  "inlined": 2,
		  "varKeys": [],
		}
	`);
});

test("yumcssExtractVite with className serves empty CSS and inlines calls", () => {
	const dir = makeProject({
		"src/app.tsx": `
			import { css } from "./design";
			import "yumcss:css";
			export const a = css.class({ $text: { color: "$blue-500" } });
		`,
	});
	const plugin = yumcssExtractVite(examplePreset, {
		className: twMode(),
		root: dir,
	});
	const result = (plugin.transform as (code: string, id: string) => { code: string } | null).call(
		null,
		readFileSync(join(dir, "src/app.tsx"), "utf8"),
		join(dir, "src/app.tsx"),
	);
	expect(result).not.toBeNull();
	expect(result!.code).toContain('const a = "text-blue-500"');
	// Tailwind owns the CSS in this mode.
	expect(loadGenerated(plugin as never)).toBe("");
});

test("configured Stack folding feeds the shared sheet-backed CSS lane", () => {
	const dir = makeProject({
		"src/app.tsx":
			'import { Stack } from "yumcss/stack/react"; export const app = <Stack direction="column" gap="4px" />;',
	});
	try {
		const engine = createYumCSSEngineContext({
			preset: examplePreset,
			className: createNamedAtomsStrategy("app"),
		});
		const id = join(dir, "src/app.tsx");
		const source = readFileSync(id, "utf8");
		const stack = stackFoldVite({ engine });
		const transformed = stack.transform(source, id);

		expect(transformed?.code).toContain(
			'<div className="app-display-flex app-flexDirection-column app-gap-4px" />',
		);

		const css = yumcssExtractVite(examplePreset, { root: dir, engine });
		const generated = loadGenerated(css);
		expect(generated).toContain(".app-display-flex{display:flex}");
		expect(generated).toContain(".app-flexDirection-column{flex-direction:column}");
		expect(generated).toContain(".app-gap-4px{gap:4px}");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const makeProject = (files: Record<string, string>): string => {
	const dir = mkdtempSync(join(tmpdir(), "yumcss-css-"));
	for (const [name, content] of Object.entries(files)) {
		const path = join(dir, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
	return dir;
};

test("static extraction retains the virtual stylesheet side effect", () => {
	const dir = makeProject({
		"src/css.ts":
			'import { createUnsafeCss } from "yumcss/unsafe/css"; export const css = createUnsafeCss();',
		"src/app.tsx": 'import { css } from "./css"; export const card = css.class({ color: "red" });',
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.tsx"), "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			join(dir, "src/app.tsx"),
		);

		expect(transformed?.code).toContain('import "yumcss:css";');
		expect(transformed?.code).not.toContain("css.class(");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("default CSS extraction transforms Svelte scripts and Astro frontmatter", () => {
	const dir = makeProject({
		"src/Component.svelte":
			'<script lang="ts">\nimport { css } from "./design";\nexport const button = css.class({ color: "red" });\n</script>\n<button class={button} />',
		"src/Page.astro":
			'---\nimport { css } from "./design";\nexport const button = css.class({ color: "blue" });\n---\n<button class={button} />',
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const svelteFile = join(dir, "src/Component.svelte");
		const astroFile = join(dir, "src/Page.astro");
		const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
		const svelte = transform(readFileSync(svelteFile, "utf8"), svelteFile);
		const astro = transform(readFileSync(astroFile, "utf8"), astroFile);

		expect(svelte?.code).toContain('import "yumcss:css";');
		expect(svelte?.code.indexOf('import "yumcss:css";')).toBeGreaterThan(
			svelte?.code.indexOf("<script") ?? Number.POSITIVE_INFINITY,
		);
		expect(svelte?.code.indexOf('import "yumcss:css";')).toBeLessThan(
			svelte?.code.indexOf("</script>") ?? Number.NEGATIVE_INFINITY,
		);
		expect(astro?.code).toContain('import "yumcss:css";');
		expect(astro?.code.indexOf('import "yumcss:css";')).toBeGreaterThan(
			astro?.code.indexOf("---") ?? Number.POSITIVE_INFINITY,
		);
		expect(astro?.code.indexOf('import "yumcss:css";')).toBeLessThan(
			astro?.code.indexOf("---", (astro?.code.indexOf("---") ?? 0) + 3) ?? Number.NEGATIVE_INFINITY,
		);
		expect(svelte?.code).not.toContain("css.class(");
		expect(astro?.code).not.toContain("css.class(");

		const virtualCss = plugin.resolveId("yumcss:css");
		expect(virtualCss).not.toBeNull();
		expect(plugin.load(virtualCss!)).toContain("color:");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite folds static css props compositions into the virtual sheet", () => {
	const runtimeCss = createCss(examplePreset);
	const expected = runtimeCss.props(runtimeCss({ display: "flex", padding: 4 }, { padding: 8 }));
	const expectedClassName = runtimeCss.class({ display: "flex", padding: 4 }, { padding: 8 });
	const dir = makeProject({
		"src/design.ts": `
			import { createCss } from "yumcss/css";
			import { examplePreset } from "./preset";
			export const css = createCss(examplePreset);
		`,
		"src/preset.ts": "export const examplePreset = {};",
		"src/app.tsx": `
			import { css } from "./design";
			export const props = css.props(css(
				{ display: "flex", padding: 4 },
				{ padding: 8 },
			));
			export const className = css.class(
				{ display: "flex", padding: 4 },
				{ padding: 8 },
			);
		`,
	});

	try {
		const plugin = yumcssExtractVite(runtimeCss, { root: dir });
		const file = join(dir, "src/app.tsx");
		const source = readFileSync(file, "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			file,
		);
		const generated = loadGenerated(plugin);

		expect(transformed?.code).toContain(
			`{style:undefined,className:${JSON.stringify(expected.className)}}`,
		);
		expect(transformed?.code).toContain(`className = ${JSON.stringify(expectedClassName)}`);
		expect(transformed?.code).not.toContain("css.props");
		expect(transformed?.code).not.toContain("css(");
		expect(transformed?.code).not.toContain("css.class(");
		expect(generated).toContain("display:flex");
		expect(generated).toContain("padding:8px");
		expect(generated).not.toContain("padding:4px");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite extracts progress-fill styles while keeping width dynamic", () => {
	const runtimeCss = createCss(realWorldPreset);
	const staticStyle = {
		$raw: { transition: "width 300ms ease" },
		backgroundColor: "component.progressTray.fill",
		height: "full",
	} satisfies Parameters<typeof runtimeCss.class>[0];
	const runtimeProps = (progressPercent: number) =>
		runtimeCss.props(runtimeCss(staticStyle), runtimeCss.vars({ width: `${progressPercent}%` }));
	const expectedAtThirty = runtimeProps(30);
	const expectedAtSeventy = runtimeProps(70);
	const staticClassNames = runtimeCss.class(staticStyle).split(" ");
	const dir = makeProject({
		"src/design.ts": `
			import { createCss } from "yumcss/css";
			export const css = createCss();
		`,
		"src/app.tsx": [
			'import { css } from "./design";',
			"export const createProgressFillProps = (progressPercent: number) => css.props(",
			"\tcss({",
			'\t\ttransition: "width 300ms ease",',
			'\t\tbackgroundColor: "component.progressTray.fill",',
			'\t\theight: "full",',
			"\t}),",
			"\tcss.vars({ width: `${progressPercent}%` }),",
			");",
		].join("\n"),
	});

	try {
		const plugin = yumcssExtractVite(runtimeCss, { root: dir });
		const file = join(dir, "src/app.tsx");
		const source = readFileSync(file, "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			file,
		);
		const generated = loadGenerated(plugin);

		expect(expectedAtThirty.className).toBe(expectedAtSeventy.className);
		expect(expectedAtThirty.style).toMatchObject({ "--pw-c-width": "30%" });
		expect(expectedAtSeventy.style).toMatchObject({ "--pw-c-width": "70%" });
		expect(transformed?.code).toContain("css.props(");
		expect(transformed?.code).toContain("css.vars({ width: `${progressPercent}%` })");
		expect(transformed?.code).not.toContain("css({");
		for (const className of staticClassNames)
			expect(transformed?.code).toContain(JSON.stringify(className));
		expect(generated.match(/transition:width 300ms ease/gu)).toHaveLength(1);
		expect(generated).toContain("width: var(--pw-c-width)");
		expect(generated).toMatch(/background-color:\s*var\(/u);
		expect(generated).toContain('[data-theme="dark"]');
		expect(generated).not.toContain("component.progressTray.fill");
		expect(generated).not.toContain("30%");
		expect(generated).not.toContain("70%");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite emits and folds imported and exported responsive constants", () => {
	const source = [
		'import { css } from "../design/css.ts"',
		'import { imported } from "./other.ts"',
		'export const exported = { phone: { minWidth: "138px" } } as const',
		'const local = { phone: { minWidth: "139px" } } as const',
		'export const names = [css.class(imported), css.class(exported), css.class(local), css.class({ phone: { minWidth: "141px" } })]',
	].join("\n");
	const dir = makeProject({
		"src/other.ts": 'export const imported = { phone: { minWidth: "137px" } } as const',
		"src/view.ts": source,
	});
	try {
		const conditions = { ...examplePreset.conditions, phone: "@media (max-width: 767px)" };
		const css = createCss({ ...examplePreset, conditions });
		const runtime = createUnsafeCss({ conditions });
		const plugin = yumcssExtractVite(css, { root: dir, include: [/\.ts$/] });
		const sheet = loadGenerated(plugin);
		const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
		const result = transform(source, join(dir, "src/view.ts"));
		for (const minWidth of ["137px", "138px", "139px", "141px"]) {
			expect(sheet).toContain(`min-width:${minWidth}`);
			expect(result?.code).toContain(JSON.stringify(runtime.class({ phone: { minWidth } })));
		}
		expect(result?.code).not.toContain("css.class(");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite emits CSS for a nested rule spread of an imported literal object", () => {
	const source = [
		'import { css } from "./css"',
		'import { breathing } from "./animations"',
		'export const card = css.class({ color: "red", "&:hover": { ...breathing } })',
	].join("\n");
	const animations = [
		'const duration = "1.4s"',
		'const easing = { animationTimingFunction: "ease-in-out" } as const',
		"export const breathing = { ...easing, animation: `pulse ${duration} ease-in-out infinite` } as const",
	].join("\n");
	const dir = makeProject({ "view.ts": source, "animations.ts": animations });
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir, include: [/\.ts$/] });
		const sheet = loadGenerated(plugin);
		const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
		const result = transform(source, join(dir, "view.ts"));
		expect(sheet).toContain("animation:pulse 1.4s ease-in-out infinite");
		expect(sheet).toContain("animation-timing-function:ease-in-out");
		expect(sheet).toContain(":hover");
		expect(result?.code).not.toContain("css.class(");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spread marked static but not evaluable keeps a Spread residual", () => {
	const analysis = analyzeCssInlineArguments(
		[
			{
				type: "ObjectExpression",
				properties: [
					{
						type: "Property",
						kind: "init",
						key: { type: "Identifier", name: "&:hover" },
						value: {
							type: "ObjectExpression",
							properties: [
								{
									type: "SpreadElement",
									argument: { type: "Identifier", name: "imported" },
								},
							],
						},
					},
				],
			},
		],
		{
			evaluateStatic: () => CSS_INLINE_UNKNOWN,
			isStaticSpread: () => true,
		},
	);
	expect(analysis.residuals.map((residual) => residual.code)).toContain(
		CssInlineResidualCode.Spread,
	);
});

test("named exports and imported aliases refresh after the defining file changes", () => {
	const source = [
		'import { css } from "./css"',
		'import { shared as row } from "./other"',
		'const local = { minWidth: "155px" }',
		"export { local }",
		"export const names = [css.class(row), css.class(local)]",
	].join("\n");
	const other = 'const item = { minWidth: "156px" }; export { item as shared }';
	const dir = makeProject({ "view.ts": source, "other.ts": other });
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const sheet = loadGenerated(plugin);
		expect(sheet).toContain("min-width:155px");
		expect(sheet).toContain("min-width:156px");
		writeFileSync(join(dir, "other.ts"), other.replace("156", "157"));
		const next = loadGenerated(plugin);
		expect(next).toContain("min-width:157px");
		expect(next).not.toContain("min-width:156px");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("style constants re-exported through a barrel extract and refresh after the defining file changes", () => {
	const source = [
		'import { css } from "./css"',
		'import { row } from "./barrel"',
		"export const names = [css.class(row)]",
	].join("\n");
	const other = 'export const shared = { minWidth: "186px" }';
	const dir = makeProject({
		"view.ts": source,
		"barrel.ts": 'export { shared as row } from "./other"',
		"other.ts": other,
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const sheet = loadGenerated(plugin);
		expect(sheet).toContain("min-width:186px");
		writeFileSync(join(dir, "other.ts"), other.replace("186", "187"));
		const next = loadGenerated(plugin);
		expect(next).toContain("min-width:187px");
		expect(next).not.toContain("min-width:186px");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("style constants re-exported by an export star barrel still extract", () => {
	const dir = makeProject({
		"view.ts": [
			'import { css } from "./css"',
			'import { shared } from "./barrel"',
			"export const names = [css.class(shared)]",
		].join("\n"),
		"barrel.ts": 'export * from "./other"',
		"other.ts": 'export const shared = { minWidth: "188px" }',
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		expect(loadGenerated(plugin)).toContain("min-width:188px");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("unsafe constants stay at runtime with a Vite warning at each call", () => {
	const source = [
		'import { css } from "./css"',
		'import { dynamic, changed, shared } from "./other"',
		'export const local = { minWidth: "160px" }; mutate(local)',
		'shared.minWidth = "161px"',
		"css.class(local)",
		"css.class(dynamic)",
		"css.class(changed)",
		"css.class(shared)",
	].join("\n");
	const dir = makeProject({
		"view.ts": source,
		"other.ts": [
			"export const dynamic = compute()",
			'export const changed = { minWidth: "162px" }; changed.minWidth = "163px"',
			'export const shared = { minWidth: "164px" }',
		].join("\n"),
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const warnings: string[] = [];
		const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
		const result = transform.call(
			{ warn: (message: string) => warnings.push(message) },
			source,
			join(dir, "view.ts"),
		);
		expect(result?.code).toContain("css.class(shared)");
		expect(loadGenerated(plugin)).not.toContain("min-width:16");
		expect(warnings).toHaveLength(4);
		for (const line of [5, 6, 7, 8])
			expect(warnings[line - 5]).toContain(`view.ts:${line}: Cannot statically extract css.class`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const foldReadOnlyConstant = (source: string) => {
	const dir = makeProject({ "view.ts": source });
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const warnings: string[] = [];
		const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
		const result = transform.call(
			{ warn: (message: string) => warnings.push(message) },
			source,
			join(dir, "view.ts"),
		);
		return { code: result?.code ?? null, sheet: loadGenerated(plugin), warnings };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

test("a literal style const spread into another const still folds", () => {
	const source = [
		'import { css } from "./css"',
		'const base = { minWidth: "170px" }',
		'const merged = { ...base, minHeight: "171px" }',
		"export const names = [css.class(base), css.class(merged)]",
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.sheet).toContain("min-width:170px");
	expect(folded.sheet).toContain("min-height:171px");
	expect(folded.code).not.toContain("css.class(");
	expect(folded.warnings).toEqual([]);
});

test("a literal style const shadowed by a same-name parameter still folds", () => {
	const source = [
		'import { css } from "./css"',
		'const card = { minWidth: "172px" }',
		"const widthOf = (card: { minWidth: string }) => card.minWidth",
		'export const names = [css.class(card), widthOf({ minWidth: "0" })]',
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.sheet).toContain("min-width:172px");
	expect(folded.code).not.toContain("css.class(");
	expect(folded.warnings).toEqual([]);
});

test("a literal style const read as a member still folds", () => {
	const source = [
		'import { css } from "./css"',
		'const card = { minWidth: "173px" }',
		"const width = card.minWidth",
		"export const names = [css.class(card), width]",
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.sheet).toContain("min-width:173px");
	expect(folded.code).not.toContain("css.class(");
	expect(folded.warnings).toEqual([]);
});

test("a literal style const used as a nested style value still folds", () => {
	const source = [
		'import { css } from "./css"',
		'const ring = { minWidth: "177px" }',
		'const button = { _focus: ring, minHeight: "174px" }',
		"export const names = [css.class(ring), css.class(button)]",
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.sheet).toContain("min-width:177px");
	expect(folded.sheet).toContain("min-height:174px");
	expect(folded.code).not.toContain("css.class(");
	expect(folded.warnings).toEqual([]);
});

test("a mutation through a derived binding keeps the style const at runtime", () => {
	const source = [
		'import { css } from "./css"',
		'const ring = { minWidth: "175px" }',
		"const alias = ring",
		'alias.minWidth = "176px"',
		"export const names = [css.class(ring)]",
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.code).toContain("css.class(ring)");
	expect(folded.sheet).not.toContain("min-width:175px");
	expect(folded.warnings).toHaveLength(1);
	expect(folded.warnings[0]).toContain("view.ts:5: Cannot statically extract css.class");
});

test("a mutated nested style const keeps its host at runtime", () => {
	const source = [
		'import { css } from "./css"',
		'const ring = { minWidth: "177px" }',
		"const button = { _focus: ring }",
		'ring.minWidth = "178px"',
		"export const names = [css.class(button)]",
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.code).toContain("css.class(button)");
	expect(folded.sheet).not.toContain("min-width:177px");
	expect(folded.warnings).toHaveLength(1);
	expect(folded.warnings[0]).toContain("view.ts:5: Cannot statically extract css.class");
});

test("multi-argument css.class calls with a const reused as a nested value still fold", () => {
	const source = [
		'import { css } from "./css"',
		'const touchTarget = { minHeight: "180px", minWidth: "181px" } as const',
		"const press = {",
		'  transitionProperty: "background-color",',
		'  transitionDuration: "150ms",',
		"  sm: touchTarget,",
		"  md: touchTarget,",
		"} as const",
		"const base = {",
		'  display: "inline-flex",',
		'  alignItems: "center",',
		'  fontFamily: "sans",',
		"} as const",
		'const sizeMd = { minHeight: "182px", paddingInline: "183px" } as const',
		'const raisedEdge = { borderWidth: "2px" } as const',
		'const hoverFill = { backgroundColor: "$blue-500" } as const',
		'const pressFill = { backgroundColor: "$blue-700" } as const',
		"export const buttonClasses = {",
		"  primary: css.class(base, press, sizeMd, raisedEdge, {",
		'    backgroundColor: "$blue-600",',
		"    _hover: { ...hoverFill, _active: pressFill },",
		"    _active: pressFill,",
		"  }),",
		"  secondary: css.class(base, press, sizeMd, {",
		'    backgroundColor: "$gray-100",',
		"    _hover: { ...hoverFill },",
		"  }),",
		"  ghost: css.class(base, press, sizeMd, {",
		'    color: "$gray-600",',
		'    _hover: { backgroundColor: "$gray-200" },',
		"  }),",
		"} as const",
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.sheet).toContain("min-height:180px");
	expect(folded.sheet).toContain("padding-inline:183px");
	expect(folded.sheet).toContain("border-width:2px");
	expect(folded.code).not.toContain("css.class(");
	expect(folded.warnings).toEqual([]);
});

test("a style const nested under a satisfies literal still folds", () => {
	const source = [
		'import { css } from "./css"',
		'const touchTarget = { minHeight: "184px" } as const',
		"const press = { sm: touchTarget, md: touchTarget } satisfies object",
		'export const names = [css.class(press), css.class({ _focus: touchTarget, minWidth: "185px" })]',
	].join("\n");
	const folded = foldReadOnlyConstant(source);
	expect(folded.sheet).toContain("min-height:184px");
	expect(folded.sheet).toContain("min-width:185px");
	expect(folded.code).not.toContain("css.class(");
	expect(folded.warnings).toEqual([]);
});

test("yumcssExtractVite folds responsive CSS calls with preset conditions", () => {
	const dir = makeProject({
		"src/app.ts": [
			'import { css } from "./design";',
			'export const menu = css.class({ position: { sm: "fixed", md: "absolute" }, top: { sm: "0", md: "100%" } });',
		].join("\n"),
		"src/design.ts": "export const css = { class: (styles: unknown) => styles };",
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.ts"), "utf8");
		const transformed = (
			plugin.transform as (code: string, id: string) => { code: string } | null
		).call(null, source, join(dir, "src/app.ts"));
		const expectedClasses = createUnsafeCss({ conditions: examplePreset.conditions }).class({
			position: { sm: "fixed", md: "absolute" },
			top: { sm: "0", md: "100%" },
		});

		expect(transformed?.code).toContain(`const menu = ${JSON.stringify(expectedClasses)}`);
		const generated = loadGenerated(plugin);
		expect(generated).toContain("position:fixed");
		expect(generated).toContain("position:absolute");
		expect(generated).toContain("top:0");
		expect(generated).toContain("top:100%");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite extracts firstThatWorks fallback declarations", () => {
	const dir = makeProject({
		"src/app.ts": [
			'import { firstThatWorks } from "yumcss/css";',
			'import { css } from "./design";',
			'export const menu = css.class({ display: firstThatWorks("flex", "-webkit-box", "block") });',
		].join("\n"),
		"src/design.ts": "export const css = { class: (styles: unknown) => styles };",
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.ts"), "utf8");
		const transformed = (
			plugin.transform as (code: string, id: string) => { code: string } | null
		).call(null, source, join(dir, "src/app.ts"));
		const expectedClasses = createUnsafeCss({ conditions: examplePreset.conditions }).class({
			display: firstThatWorks("flex", "-webkit-box", "block"),
		} as never);

		expect(transformed?.code).toContain(`const menu = ${JSON.stringify(expectedClasses)}`);
		expect(loadGenerated(plugin)).toContain("display:block;display:-webkit-box;display:flex");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite extracts reusable firstThatWorks constants", () => {
	const dir = makeProject({
		"src/app.ts": [
			'import { firstThatWorks } from "yumcss/css";',
			'import { css } from "./design";',
			'const displayFallback = firstThatWorks("flex", "-webkit-box", "block");',
			"export const menu = css.class({ display: displayFallback });",
		].join("\n"),
		"src/design.ts": "export const css = { class: (styles: unknown) => styles };",
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.ts"), "utf8");
		const transformed = (
			plugin.transform as (code: string, id: string) => { code: string } | null
		).call(null, source, join(dir, "src/app.ts"));

		expect(transformed?.code).toContain("displayFallback");
		expect(loadGenerated(plugin)).toContain("display:block;display:-webkit-box;display:flex");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite does not evaluate same-named local fallback helpers", () => {
	const dir = makeProject({
		"src/app.ts": [
			'import { css } from "./design";',
			"const firstThatWorks = (...values: string[]) => values[0];",
			'export const menu = css.class({ display: firstThatWorks("flex", "block") });',
		].join("\n"),
		"src/design.ts": "export const css = { class: (styles: unknown) => styles };",
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.ts"), "utf8");
		const transformed = (
			plugin.transform as (code: string, id: string) => { code: string } | null
		).call(null, source, join(dir, "src/app.ts"));

		expect(transformed?.code).toContain('firstThatWorks("flex", "block")');
		expect(loadGenerated(plugin)).not.toContain("display:flex");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test.each([
	["specificity", "specificity", ":not(#\\#)"],
	["layers", "layers", "@layer yumcss{"],
	["named layers", { mode: "layers", layer: "app.utilities" }, "@layer app.utilities{"],
] as const)("yumcssExtractVite applies the %s cascade mode", (_label, cascade, marker) => {
	const dir = makeProject({
		"src/css.ts":
			'import { createUnsafeCss } from "yumcss/unsafe/css"; export const css = createUnsafeCss();',
		"src/app.tsx": 'import { css } from "./css"; export const card = css.class({ color: "red" });',
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir, cascade });
		expect(loadGenerated(plugin)).toContain(marker);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite inherits a named layer from the CSS composition", () => {
	const dir = makeProject({
		"src/css.ts":
			'import { createUnsafeCss } from "yumcss/unsafe/css"; export const css = createUnsafeCss();',
		"src/app.tsx": 'import { css } from "./css"; export const card = css.class({ color: "red" });',
	});
	try {
		const css = createCss(examplePreset, {
			cascade: { mode: "layers", layer: "app.utilities" },
		});
		const plugin = yumcssExtractVite(css, { root: dir });

		expect(loadGenerated(plugin)).toContain("@layer app.utilities{");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite extracts static React Strict DOM css.create maps", () => {
	const dir = makeProject({
		"src/app.tsx": `
			import { createCss } from "yumcss/react-strict-dom";
			const css = createCss();
			const styles = css.create({
				card: { color: "red", padding: "1rem" },
				active: { backgroundColor: "blue" },
			});
			export const card = styles.card;
		`,
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, {
			className: createStyleXAdapter(),
			root: dir,
		});
		const source = readFileSync(join(dir, "src/app.tsx"), "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			join(dir, "src/app.tsx"),
		);

		expect(transformed?.code).toContain('import "yumcss:css";');
		expect(transformed?.code).toContain("css.create");
		expect(loadGenerated(plugin)).toContain("color:red");
		expect(loadGenerated(plugin)).toContain("padding:1rem");
		expect(loadGenerated(plugin)).toContain("background-color:blue");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("React Strict DOM native css carriers stay out of web stylesheet extraction", () => {
	const dir = makeProject({
		"src/app.tsx": `
			import { createCss, ReactStrictDomPlatform } from "yumcss/react-strict-dom";
			const css = createCss({ platform: ReactStrictDomPlatform.Native });
			const styles = css.create({ card: { color: "red" } });
			export const card = styles.card;
		`,
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, {
			className: createStyleXAdapter(),
			root: dir,
		});
		const source = readFileSync(join(dir, "src/app.tsx"), "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			join(dir, "src/app.tsx"),
		);

		expect(transformed).toBeNull();
		expect(loadGenerated(plugin)).toBe("");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const loadGenerated = (plugin: ReturnType<typeof yumcssExtractVite>): string =>
	plugin.load("\0yumcss:css.css") as string;

const relevantCss = (css: string, markers: readonly string[]): string =>
	css
		.split("\n")
		.filter((line) => markers.some((marker) => line.includes(marker)))
		.join("\n");

test("yumcssExtractVite extracts carriers exported under non-css names", () => {
	const dir = makeProject({
		"src/css.ts":
			'import { createUnsafeCss } from "yumcss/unsafe/css"; export const untypedCss = createUnsafeCss();',
		"src/app.tsx": `
			import { untypedCss } from "./css";
			export const text = untypedCss.class({
				color: "var(--demo-accent)",
				padding: "var(--demo-gap)",
				border: "1px solid var(--demo-accent)",
			});
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.tsx"), "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			join(dir, "src/app.tsx"),
		);
		const generated = loadGenerated(plugin);

		expect(transformed?.code).not.toContain("untypedCss.class(");
		expect(generated).toContain("color:var(--demo-accent)");
		expect(generated).toContain("padding:var(--demo-gap)");
		expect(generated).toContain("border:1px solid var(--demo-accent)");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite generates the stylesheet from scanned files", () => {
	const dir = makeProject({
		"src/design.ts": "export const dss = (x: unknown) => x; // module that imports stay valid",
		"src/app.tsx": `
			import { css } from "./design";
			export const styles = css({ $frame: { w: "20", fill: "$blue-500" } });
		`,
		"src/other.ts": `
			import { css } from "./design";
			css.class({ $layout: { flow: "stackY", gap: "16" } });
		`,
		"src/aliased-design.ts": `
			import { dss as design } from "./design";
			design.class({ $frame: { corners: "lg" } });
		`,
		"node_modules/pkg/index.ts": `
			import { css } from "./design";
			css({ $frame: { fill: "$green-500" } });
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		expect(plugin.resolveId("yumcss:css")).toBe("\0yumcss:css.css");

		const generated = loadGenerated(plugin);
		// Design-layer calls are resolved to concrete declarations before the
		// sheet sees them, so they do not need the preset's unused token roots.
		expect(generated).not.toContain(":root");
		expect(generated).toContain("width:20px");
		expect(generated).toContain("background-color:#3182ce");
		expect(generated).toContain("flex-direction:column");
		expect(generated).toContain("border-radius:0.5rem");
		// node_modules is never scanned
		expect(generated).not.toContain("background-color:#60A3BC");
		expect(
			relevantCss(generated, [
				"width:20px",
				"background-color:#3182ce",
				"flex-direction:column",
				"border-radius:0.5rem",
			]),
		).toMatchInlineSnapshot(`
			".\\31 ugydhi{border-radius:0.5rem}
			.\\31 xccw59{background-color:#3182ce}
			.lh3u0m{flex-direction:column}
			.try5ud{width:20px}"
		`);
		/*
		 * The full stylesheet is intentionally not snapshotted here: the default
		 * preset contributes a large token catalog. The rule-level snapshot above
		 * keeps this test focused on scanned source and the assertions above still
		 * verify the complete artifact's inclusion/exclusion behavior.
		 */
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("production CSS excludes styles from source files absent from the bundle graph", async () => {
	const dir = makeProject({
		"index.html": '<script type="module" src="/src/main.ts"></script>',
		"src/design.ts": "export const css = { class: (styles: unknown) => styles };",
		"src/main.ts": `
			import { used } from "./used";
			document.body.textContent = used;
		`,
		"src/used.ts": `
			import { css } from "./design";
			export const used = css.class({ color: "red" });
		`,
		"src/__orphan.ts": `
			import { css } from "./design";
			export const orphan = css.class({ color: "hotpink" });
		`,
	});

	try {
		const result = await build({
			configFile: false,
			root: dir,
			plugins: [yumcssExtractVite(examplePreset, { root: dir })],
			build: { write: false },
		});
		const outputs = Array.isArray(result)
			? result.flatMap((item) => item.output)
			: "output" in result
				? result.output
				: [];
		const css = outputs
			.flatMap((output) =>
				output.type === "asset" && output.fileName.endsWith(".css")
					? [typeof output.source === "string" ? output.source : ""]
					: [],
			)
			.join("\n");

		expect(css).toContain("color:red");
		expect(css).not.toContain("hotpink");
		expect(css).not.toContain("yumcss-css-anchor");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("multiple YumCSS CSS extractors keep their production anchors distinct", async () => {
	const dir = makeProject({
		"index.html": '<script type="module" src="/src/main.ts"></script>',
		"src/first-css.ts": "export const css = { class: (styles: unknown) => styles };",
		"src/second-css.ts": "export const css = { class: (styles: unknown) => styles };",
		"src/main.ts": `
			import { css as firstCss } from "./first-css";
			import { css as secondCss } from "./second-css";
			import "yumcss:first-css";
			import "yumcss:second-css";
			export const first = firstCss.class({ color: "red" });
			export const second = secondCss.class({ backgroundColor: "blue" });
		`,
	});

	try {
		const result = await build({
			configFile: false,
			root: dir,
			plugins: [
				yumcssExtractVite(examplePreset, {
					root: dir,
					cssSources: ["first-css"],
					virtualId: "yumcss:first-css",
				}),
				yumcssExtractVite(examplePreset, {
					root: dir,
					cssSources: ["second-css"],
					virtualId: "yumcss:second-css",
				}),
			],
			build: { write: false },
		});
		const outputs = Array.isArray(result)
			? result.flatMap((item) => item.output)
			: "output" in result
				? result.output
				: [];
		const css = outputs
			.flatMap((output) =>
				output.type === "asset" && output.fileName.endsWith(".css")
					? [typeof output.source === "string" ? output.source : ""]
					: [],
			)
			.join("\n");

		expect(css).toContain("color:red");
		expect(css).toContain("background-color:blue");
		expect(css).not.toContain("yumcss-css-anchor");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("default stylesheet mode rewrites literal css calls", () => {
	const code = `
		import { css } from "./design";
		const a = css.class({ $text: { color: "$blue-500" } });
		const b = css({ $frame: { w: "20", fill: "$red-500" } });
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(2);
	expect(result.code).toContain('const a = "');
	expect(result.code).toContain('const b = {"width":"');
	expect(result.code).not.toContain("css.class(");
	expect(result.code).not.toContain("css({");
});

test("static extraction includes and rewrites literal css groups", () => {
	const dir = makeProject({
		"src/css.ts":
			'import { createUnsafeCss } from "yumcss/unsafe/css"; export const css = createUnsafeCss();',
		"src/app.tsx": `
			import { css } from "./css";
			import "yumcss:css";
			export const styles = css.group({
				button: { color: "red", padding: "1rem" },
				label: { fontWeight: 600 },
			});
		`,
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.tsx"), "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			join(dir, "src/app.tsx"),
		);
		const generated = loadGenerated(plugin);

		expect(transformed?.code).not.toContain("css.group(");
		expect(transformed?.code).toContain('"button"');
		expect(generated).toContain("color:red");
		expect(generated).toContain("padding:1rem");
		expect(generated).toContain("font-weight:600");
		expect({
			transformed: transformed?.code,
			rules: relevantCss(generated, ["color:red", "padding:1rem", "font-weight:600"]),
		}).toMatchInlineSnapshot(`
			{
			  "rules": ".\\31 macb5i{padding:1rem}
			.\\31 nmpgqu{color:red}
			.\\31 r2drmp{font-weight:600}",
			  "transformed": "
						import { css } from "./css";
						import "yumcss:css";
						export const styles = {"button":{"color":"1nmpgqu","padding":"1macb5i"},"label":{"fontWeight":"1r2drmp"}};
					",
			}
		`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("static extraction emits css.input group rules for createCss", () => {
	const dir = makeProject({
		"src/css.ts":
			'import { createUnsafeCss } from "yumcss/unsafe/css"; export const css = createUnsafeCss();',
		"src/app.tsx": `
			import { css } from "./css";
			type ButtonInput = { background: string };
			const styles = css.group({
				button: {
					$input: {} as ButtonInput,
					display: "block",
					backgroundColor: css.input("background"),
					padding: "1rem",
				},
			});
			export const App = ({ background }: ButtonInput) => (
				<button {...css.props(styles.button({ background }))} />
			);
		`,
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const source = readFileSync(join(dir, "src/app.tsx"), "utf8");
		const transformed = (plugin.transform as (code: string, id: string) => { code: string } | null)(
			source,
			join(dir, "src/app.tsx"),
		);
		const generated = loadGenerated(plugin);

		expect(transformed?.code).toContain("css.group({");
		expect(generated).toContain("background-color:var(--background)");
		expect(generated).toContain("display:block");
		expect(generated).toContain("padding:1rem");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("static direct factory calls are marked pure for bundler elimination", () => {
	const code = `
		import { createUnsafeCss } from "../../src/unsafe/css.ts";
		const css = createUnsafeCss();
		const card = css.class({ color: "red" });
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain("/* @__PURE__ */ createUnsafeCss()");
});

test("static preset factory calls are extracted and marked pure", () => {
	const code = `
		import { createCss } from "yumcss/css";
		const css = createCss(preset);
		const card = css.class({ color: "red" });
	`;
	const service = extract(["css"]);
	const names = service.findImports(code, "app.ts");
	const result = service.inline(code, "app.ts", names);

	expect(names).toEqual(new Set(["css"]));
	expect(result.inlined).toBe(1);
	expect(result.code).toContain("/* @__PURE__ */ createCss(preset)");
	expect(result.code).not.toContain("css.class");
});

test("extractCssFile records literal keyframe bodies with their provenance", () => {
	const code = `
		import { css } from "./css";
		css({ $text: { color: "$blue-500" } });
		const spin = css.keyframes({ from: { transform: "rotate(0deg)" }, to: { transform: "rotate(360deg)" } });
		css.keyframes({ from: { opacity: 0 } });
		const fade = { from: { opacity: 0 } };
		css.keyframes(fade);
	`;
	const names = scan(["css"]).findImports(code, "app.ts");
	const combined = extract(["css"]).extractFile(code, "app.ts");

	expect(combined.keyframes).toHaveLength(3);
	expect(combined.keyframes[0]).toMatchObject({
		body: { from: { transform: "rotate(0deg)" }, to: { transform: "rotate(360deg)" } },
		provenance: { file: "app.ts", callKind: "css.keyframes", line: 4 },
	});
	expect(combined.keyframes[1]).toMatchObject({
		body: { from: { opacity: 0 } },
		provenance: { callKind: "css.keyframes", line: 5 },
	});
	expect(combined.keyframes[2]).toMatchObject({
		body: { from: { opacity: 0 } },
		provenance: { callKind: "css.keyframes", line: 7 },
	});
	expect(combined.sources).toEqual(extract().extract(code, "app.ts", names));
	expect(combined.varKeys).toEqual(scan().findVarKeys(code, "app.ts", names));
});

test("a literal keyframes call folds to the name literal the sheet emits", () => {
	const code = `
		import { css } from "./design";
		export const spin = css.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('export const spin = "pw-kf-');
	expect(result.code).not.toContain("css.keyframes");
});

test("a module-constant keyframes body folds to the name literal the sheet emits", () => {
	const code = `
		import { css } from "./design";
		const fade = { from: { opacity: 0 } };
		export const spin = css.keyframes(fade);
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('export const spin = "pw-kf-');
	expect(result.code).not.toContain("css.keyframes");
});

test("a keyframes-only module still marks the factory pure", () => {
	const code = `
		import { createUnsafeCss } from "../../src/unsafe/css.ts";
		const css = createUnsafeCss();
		export const spin = css.keyframes({ from: { opacity: 0 } });
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain("/* @__PURE__ */ createUnsafeCss()");
});

test("dynamic css calls keep the runtime fallback", () => {
	const code = `
		import { createUnsafeCss } from "../../src/unsafe/css.ts";
		const css = createUnsafeCss();
		const color = getColor();
		const card = css.class({ color });
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(0);
	expect(result.code).toContain("/* @__PURE__ */ createUnsafeCss()");
	expect(result.code).toContain("css.class({ color })");
});

test("mixed css.class helpers inline static styles and retain dynamic values", () => {
	const fixture = resolve(import.meta.dirname, "fixtures/tsc/real-world-usage.ts");
	const code = readFileSync(fixture, "utf8");
	const service = createCssExtractionService({ matchers: [], preset: realWorldPreset });
	const result = service.inline(code, fixture, new Set(["css"]));
	const helperStart = result.code.indexOf("const createButton");
	const helperEnd = result.code.indexOf("const primaryButton", helperStart);
	const helper = result.code.slice(helperStart, helperEnd);
	const styles = service.extractStyles(code, fixture, new Set(["css"]));

	expect(result.inlined).toBeGreaterThan(0);
	expect(result.code).not.toContain('createButton("brand", false)');
	expect(result.code).not.toContain('createButton("neutral", false)');
	expect(result.code).not.toContain('createButton("brand", true)');
	expect(helper).toContain('.filter(Boolean).join(" ")');
	expect(helper).toContain('css.class({"gap": compact ? 2 : 3');
	expect(helper).not.toContain('display: "inline-flex"');
	expect(helper).not.toContain('"display": "inline-flex"');
	expect(
		styles.some(
			(style) =>
				JSON.stringify(style).includes('"display":"inline-flex"') &&
				JSON.stringify(style).includes('"backgroundColor":'),
		),
	).toBe(true);
});

test("static CSS helper call folding leaves dynamic arguments at runtime", () => {
	const code = `
		import { css } from "./design";
		const createButton = (tone: string) => css.class({ color: tone });
		const staticButton = createButton("red");
		const dynamicButton = createButton(getTone());
	`;
	const result = extract().inline(code, "app.ts", new Set(["css"]));

	expect(result.code).not.toContain('createButton("red")');
	expect(result.code).toContain("createButton(getTone())");
});

test("mixed css.class calls with duplicate nested keys keep the runtime fallback", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		const className = css.class({
			_hover: { color: "red" },
			_hover: { backgroundColor: shade },
		});
	`;
	const result = inline().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(0);
	expect(result.code).toContain("css.class({");
	expect(result.code).toContain("_hover: { backgroundColor: shade }");
});

test("dynamic className rewriting is opt-in and host-aware", () => {
	const code = `
		import { css } from "./design";
		const color = getColor();
		export const App = () => <button className={css.class({ color: color, padding: "8px" })} />;
	`;
	const unchanged = extract().inline(code, "app.tsx", new Set(["css"]));
	expect(unchanged.inlined).toBe(0);
	expect(unchanged.code).toBe(code);

	const dir = makeProject({
		"src/app.tsx": code,
	});
	try {
		const plugin = yumcssExtractVite(examplePreset, {
			root: dir,
			transformDynamicClassName: true,
			namespace: "checkout",
		});
		const transformed = (
			plugin.transform as (source: string, id: string) => { code: string } | null
		)(readFileSync(join(dir, "src/app.tsx"), "utf8"), join(dir, "src/app.tsx"));
		const generated = loadGenerated(plugin);

		expect(transformed?.code).toContain("<button {...((values) => {");
		expect(transformed?.code).toContain('style["--checkout-c-color"]');
		expect(transformed?.code).not.toContain("css.props(css.vars");
		expect(transformed?.code).not.toContain("className={css.class");
		expect(transformed?.code).not.toContain("css.class({ padding: 8 })");
		expect(generated).toContain("padding:8");
		expect(generated).toContain("color: var(--checkout-c-color)");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("dynamic className rewriting leaves conflicting hosts untouched", () => {
	const code = `
		import { css } from "./design";
		const color = getColor();
		const style = getStyle();
		export const App = () => <button style={style} className={css.class({ color: color })} />;
	`;
	const dir = makeProject({ "src/app.tsx": code });
	try {
		const plugin = yumcssExtractVite(examplePreset, {
			root: dir,
			transformDynamicClassName: true,
		});
		const transformed = (
			plugin.transform as (source: string, id: string) => { code: string } | null
		)(code, join(dir, "src/app.tsx"));

		expect(transformed?.code).toContain("className={css.class({ color: color })}");
		expect(transformed?.code).not.toContain("css.props(css.vars");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("direct carriers preserve preset token aliases", () => {
	const code = `
		import { css } from "./design";
		const color = getColor();
		const space = getSpace();
		export const App = () => <div {...css({ color, marginTop: space })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.code).toContain("__yumcss_direct_token_map_0");
	expect(result.code).toContain("var(--");
	expect(result.code).toContain('style["--pw-c-color"]');
	expect(result.code).toContain('style["--pw-c-margin-top"]');
	expect(result.code).not.toContain("css.props(css.vars");
});

test("explicit vars props lower to one direct host carrier", () => {
	const code = `
		import { css } from "./design";
		const color = getColor();
		const props = css.props(css.vars({ color, padding: "4px" }), "card");
		export const App = () => <div {...props} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('style["--pw-c-color"]');
	expect(result.code).toContain('style["--pw-c-padding"]');
	expect(result.code).toContain('classNames.push("card")');
	expect(result.code).not.toContain("css.props");
	expect(result.code).not.toContain("css.vars");
	expect(result.varKeys).toEqual(["color", "padding"]);
});

test("firstThatWorks aliases stay on the runtime path", () => {
	const code = `
		import { firstThatWorks } from "yumcss/css";
		import { css } from "./design";
		const displayFallback = firstThatWorks("flex", "block");
		const color = getColor();
		export const App = () => <div {...css({ padding: "4px", color, display: displayFallback })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(0);
	expect(result.code).toContain('css({ padding: "4px", color, display: displayFallback })');
	expect(result.code).not.toContain("css.props(css.vars");
	expect(result.code).not.toContain("__yumcss_direct_token_map");
});

test("the checked-in dynamic example exercises both compiler carrier rewrites", () => {
	const appRoot = resolve(import.meta.dirname, "../../../examples/example");
	const file = join(appRoot, "src/examples/dynamic-app.tsx");
	const source = readFileSync(file, "utf8");
	const plugin = yumcssExtractVite(examplePreset, {
		root: appRoot,
		transformDynamicClassName: true,
	});
	const transformed = (plugin.transform as (input: string, id: string) => { code: string } | null)(
		source,
		file,
	);

	const transformedSource = transformed?.code.replace(/\/\* yumcss:migrate-skip[\s\S]*?\*\//gu, "");
	expect(transformedSource?.match(/\{\s*\.\.\.\(\(values\) =>/g)?.length).toBe(2);
	expect(transformedSource).not.toContain("className={untypedCss.class");
	expect(transformedSource).not.toContain("{...untypedCss(");
});

test("mixed literal/dynamic css calls in JSX hosts lower through vars carriers", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		export const App = () => (
			<>
				<div {...css({ color: "red", backgroundColor: shade })} />
				<div {...css({ _hover: { bg: shade } })} />
				<div {...css({ padding: "1rem" }, { margin: shade, display: "flex" })} />
			</>
		);
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	// Nested condition leaves now use the same direct carrier as flat leaves.
	expect(result.inlined).toBe(3);
	expect(result.code).toContain('style["--pw-c-background-color"]');
	expect(result.code).toContain('style["--pw-c-bg_hover"]');
	expect(result.code).toContain('style["--pw-c-margin"]');
	expect(result.code).not.toContain("css.props(css.vars");
	// Flattened toggle keys mirror the scanner contract.
	expect(result.varKeys).toEqual(["backgroundColor", "_hover__bg", "margin"]);
	expect(result.code).toContain("const shade = getShade();");
	expect(result.code).toContain("<>");
});

test("mixed dynamic values inside a raw subtree use the direct carrier", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		export const App = () => (
			<div {...css({
				padding: "2px",
				$raw: {
					borderStyle: "solid",
					borderColor: shade,
					_hover: { opacity: shade },
				},
			})} />
		);
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('style["--pw-c-border-color"]');
	expect(result.code).toContain('style["--pw-c-opacity_hover"]');
	expect(result.code).toContain("border-style:solid");
	expect(result.code).not.toContain("css.props(css.vars");
	expect(result.varKeys).toEqual(["borderColor", "_hover__opacity"]);
});

test("statically proven raw objects join the direct carrier partition", () => {
	const code = `
		import { css } from "./design";
		const raw = { borderStyle: "solid" };
		const shade = getShade();
		export const App = () => <div {...css({ color: shade, $raw: raw })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain("border-style:solid");
	expect(result.code).toContain('style["--pw-c-color"]');
	expect(result.code).not.toContain("css.props(css.vars");
});

test("unknown raw subtrees keep the conservative carrier path", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		const raw = getRawStyles();
		export const App = () => <div {...css({ padding: "2px", color: shade, $raw: raw })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.code).toContain("css.props(css.vars");
	expect(result.code).not.toContain("((values) => {");
});

test("inlines local constants in JSX carriers and extracts their CSS", () => {
	const code = `
		import { css } from "./design";
		export const App = () => {
			const color = "red";
			const shade = getShade();
			return <div {...css({ color, padding: "4px", backgroundColor: shade })} />;
		};
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain("[color:red]");
	expect(result.code).toContain("[padding:4px]");
	expect(result.code).toContain('style["--pw-c-background-color"]');
	expect(result.code).not.toContain('style["--pw-c-color"]');
	expect(result.code).not.toContain('style["--pw-c-padding"]');

	expect(extract().extractStyles(code, "app.tsx", new Set(["css"]))).toEqual(
		expect.arrayContaining([{ color: "red", padding: "4px" }]),
	);
});

test("inlines local constants in explicit vars carriers", () => {
	const code = `
		import { css } from "./design";
		export const render = (color: string) => {
			const staticClass = "card";
			return css.props(css.vars({ color }), staticClass);
		};
	`;
	const result = inline().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('classNames.push("card")');
	expect(result.code).toContain('style["--pw-c-color"]');
	expect(result.code).not.toContain("css.props");
	expect(result.code).not.toContain("css.vars");
});

test("JSX pattern extraction resolves local constants in function scope", () => {
	const code = `
		import { Box } from "@acme/yumcss/jsx";
		export const App = () => {
			const padding = 4;
			return <Box p={padding} />;
		};
	`;

	expect(extract().extractStyles(code, "app.tsx", new Set())).toContainEqual({ padding: 4 });
});

test("scope-aware CSS inlining respects module constants, shadowing, and TDZ", () => {
	const code = `
		import { css } from "./design";
		const color = "red";
		const moduleStatic = css.class({ color });
		const beforeDeclaration = css.class({ color: later });
		const later = "green";
		try {
			throw new Error();
		} catch (color) {
			const catchDynamic = css.class({ color });
		}
		export const render = () => {
			const localColor = "blue";
			return css.class({ color: localColor });
		};
		class Card {
			render() {
				const methodColor = "green";
				return css.class({ color: methodColor });
			}
		}
		export const App = (color: string) => <div {...css({ color, padding: "2" })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.code).toContain('const moduleStatic = "[color:red]"');
	expect(result.code).toContain("css.class({ color: later })");
	expect(result.code).toContain("css.class({ color })");
	expect(result.code).toContain('return "[color:blue]"');
	expect(result.code).toContain('return "[color:green]"');
	expect(result.code).toContain('style["--pw-c-color"]');
	expect(result.code).not.toContain('classNames.push("[color:red]")');
});

test("CSS extraction does not evaluate switch declarations from an inactive case", () => {
	const source = [
		'import { css } from "./design";',
		"function run(which) {",
		"  switch (which) {",
		'    case "red": const style = { color: "red" }; break;',
		'    case "blue": return css.class(style);',
		"  }",
		"}",
	].join("\n");
	const executable = source.replace('import { css } from "./design";', "");
	const original = runInNewContext(`${executable}\nrun;`, { css: { class: () => "[runtime]" } });

	expect(() => original("blue")).toThrow(/Cannot access 'style' before initialization/u);

	const result = inline().inline(source, "app.tsx", new Set(["css"]));
	const transformed = runInNewContext(
		`${result.code.replace('import { css } from "./design";', "")}\nrun;`,
		{ css: { class: () => "[runtime]" } },
	);

	expect(result.inlined).toBe(0);
	expect(result.code).toContain("css.class(style)");
	expect(() => transformed("blue")).toThrow(/Cannot access 'style' before initialization/u);
});

test("direct carriers fold proven spreads and literal computed keys", () => {
	const code = `
		import { css } from "./design";
		const base = { padding: "4px" };
		const shade = getShade();
		export const App = () => <div {...css({ ...base, ["backgroundColor"]: shade })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('style["--pw-c-background-color"]');
	expect(result.code).toContain('classNames.push("[padding:4px]")');
	expect(result.code).not.toContain("css.props(css.vars");
	expect(result.varKeys).toEqual(["backgroundColor"]);
});

test("ancestor and descendant collisions keep the conservative carrier", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		export const App = () => <div {...css({ _hover: { color: shade }, _hover: "red" })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain("css.props(css.vars");
	expect(result.code).not.toContain("((values) => {");
	expect(result.varKeys).toEqual(["_hover__color", "_hover"]);
});

test("static firstThatWorks aliases use the direct carrier with the atomic strategy", () => {
	const code = `
		import { firstThatWorks } from "yumcss/css";
		import { css } from "./design";
		const displayFallback = firstThatWorks("flex", "block");
		const color = getColor();
		export const App = () => <div {...css({ display: displayFallback, color })} />;
	`;
	const result = extract().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('style["--pw-c-color"]');
	expect(result.code).toContain("classNames.push(");
	expect(result.code).not.toContain("css.props(css.vars");
});

test("same-path collisions preserve last-write semantics in a direct carrier", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		export const App = () => (
			<div {...css(
				{ color: "red", backgroundColor: shade },
				{ color: shade, borderColor: "blue" },
			)} />
		);
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('style["--pw-c-background-color"]');
	expect(result.code).toContain('style["--pw-c-color"]');
	expect(result.code).toContain('classNames.push("[border-color:blue]")');
	expect(result.code).not.toContain("css.props(css.vars");
	expect(result.varKeys).toEqual(["backgroundColor", "color"]);
});

test("vars carriers preserve an aliased css binding", () => {
	const code = `
		import { css as uiCss } from "./design";
		const tone = getTone();
		export const App = () => <div {...uiCss({ color: "red", backgroundColor: tone })} />;
	`;
	const result = inline().inline(code, "app.tsx", new Set(["uiCss"]));

	expect(result.inlined).toBe(1);
	expect(result.code).toContain('style["--pw-c-background-color"]');
	expect(result.code).not.toContain("uiCss.props(uiCss.vars");
	expect(result.code).not.toContain("css.props(css.vars");
});

test("vars carriers are gated to JSX host positions", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		export const App = () => <div {...css({ color: "red", backgroundColor: shade })} />;
		const plain = css({ color: "red", backgroundColor: shade });
		const full = css({ color: "red" });
	`;
	const result = inline().inline(code, "app.tsx", new Set(["css"]));

	// JSX host position: carrier. Plain statement: untouched runtime fallback.
	expect(result.code).toContain('style["--pw-c-background-color"]');
	expect(result.code).not.toContain("css.props(css.vars");
	expect(result.code).toContain('const plain = css({ color: "red", backgroundColor: shade });');
	// Full-literal plain call still folds through the ordinary engine path.
	expect(result.code).toContain('const full = {"color":"[color:red]"}');
	expect(result.varKeys).toEqual(["backgroundColor"]);
});

test("vars carriers refuse non-object and group-shaped arguments", () => {
	const code = `
		import { css } from "./design";
		const shade = getShade();
		const a = css(getShade());
		const b = css.group({ _hover: { bg: shade } });
		const c = css(...spread);
	`;
	const result = inline().inline(code, "app.ts", new Set(["css"]));

	expect(result.inlined).toBe(0);
	expect(result.varKeys).toEqual([]);
	expect(result.code).toBe(code);
});

test("yumcssExtractVite dedupes repeated rules and re-scans changed files", () => {
	const dir = makeProject({
		"src/app.ts": `
			import { css } from "./design";
			css({ $frame: { fill: "$red-300" } });
		`,
		"src/other.ts": `
			import { css } from "./design";
			css({ $frame: { fill: "$red-300" } });
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const first = loadGenerated(plugin);
		expect(first.match(/background-color:#FC8181/g)).toHaveLength(1);

		// A changed file is picked up on the next load.
		writeFileSync(
			join(dir, "src/app.ts"),
			'import { css } from "./design"; css({ $frame: { fill: "$blue-600" } });',
		);
		const second = loadGenerated(plugin);
		expect(second).toContain("background-color:#2b6cb0");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("yumcssExtractVite serves conditions and semantic tokens", () => {
	const dir = makeProject({
		"src/app.ts": `
			import { css } from "./design";
			css({
				$frame: { pad: "button.padding" },
				_hover: { $text: { color: "success" } },
			});
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		expect(generated).toContain(":hover");
		expect(generated).toContain("padding:20px");
		expect(relevantCss(generated, ["padding:20px", ":hover"])).toMatchInlineSnapshot(`
			".\\31 e60pra{padding:20px}
			.\\31 qx89tq:hover{color:#60A3BC}"
		`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("finite ternary members register every combination in the sheet", () => {
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const cond = Math.random() > 0.5;
			const cls = css({ $text: { color: cond ? "$red-300" : "$blue-600" } });
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		// Both branches are statically knowable -> both rules exist.
		expect(generated).toContain("color:#FC8181");
		expect(generated).toContain("color:#2b6cb0");
		// The call itself stays the runtime selection mechanism.
		expect(relevantCss(generated, ["color:#FC8181", "color:#2b6cb0"])).toMatchInlineSnapshot(`
			".\\31 8g83j1{color:#2b6cb0}
			.\\31 95eees{color:#FC8181}"
		`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("css.class extracts multiple finite conditional declarations", () => {
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const compact = Math.random() > 0.5;
			const selected = Math.random() > 0.5;
			const cls = css.class({
				color: compact ? "$red-300" : "$blue-600",
				backgroundColor: selected ? "$red-300" : "$blue-600",
				borderColor: selected ? "$red-300" : undefined,
			});
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		expect(generated).toContain("color:#FC8181");
		expect(generated).toContain("color:#2b6cb0");
		expect(generated).toContain("background-color:#FC8181");
		expect(generated).toContain("background-color:#2b6cb0");
		expect(generated).toContain("border-color:#FC8181");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("mixed literal and finite dynamic members enumerate combinations", () => {
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const cond = Math.random() > 0.5;
			const cls = css({
				$frame: { pad: "4" },
				$text: { color: cond ? "$red-300" : "$blue-600" },
			});
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		// pad:"4" combines with both colors -> pad rule + two color rules,
		// deduped by atomic id (the static subset is not registered twice).
		expect(generated).toContain("padding:4px");
		expect(generated).toContain("color:#FC8181");
		expect(generated).toContain("color:#2b6cb0");
		expect(generated.match(/padding:4px/g)).toHaveLength(1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("module constants feeding dynamic members enumerate through the const scope", () => {
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const BRAND = "$red";
			const tone = BRAND + "-300";
			const cls = css.class({ $text: { color: tone } });
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		// The call-site value is a plain identifier; only the module const
		// scope makes it finite and provable -> the resolved rule exists.
		expect(generated).toContain("color:#FC8181");
		expect(relevantCss(generated, ["color:#FC8181"])).toMatchInlineSnapshot(
			`".\\31 95eees{color:#FC8181}"`,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("css.group finite entries register every entry combination", () => {
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const cond = Math.random() > 0.5;
			const cls = css.group({
				card: { $frame: { pad: "4" } },
				accent: { $text: { color: cond ? "$red-300" : "$blue-600" } },
			});
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		// Static group entries resolve as before; the finite dynamic entry
		// contributes one rule per branch value.
		expect(generated).toContain("padding:4px");
		expect(generated).toContain("color:#FC8181");
		expect(generated).toContain("color:#2b6cb0");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("finite combinations beyond the cap stay conservative", () => {
	// 3 chained ternaries = 8 branch values, but 3 nested ternary
	// *dimensions* would exceed 256 via the cartesian object; build an
	// unbounded shape instead: a non-constant function call value.
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const pick = () => (Math.random() > 0.5 ? "1rem" : "2rem");
			const cls = css.class({ $frame: { pad: pick() } });
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		// Function-call values are unbounded -> no candidate rules; the
		// rewriter owns the runtime carrier instead.
		expect(generated).not.toContain("padding:1rem");
		expect(generated).not.toContain("padding:2rem");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("dss finite dynamic tokens register candidates through the design resolver", () => {
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const cond = Math.random() > 0.5;
			const cls = css({ $text: { color: cond ? "$red-300" : "$blue-600" } });
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		// Design tokens resolve through the preset catalog exactly like the
		// static dss path -> both branch rules exist with concrete colors.
		expect(generated).toContain("color:#FC8181");
		expect(generated).toContain("color:#2b6cb0");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("dss literal values outside the token catalog resolve identically at runtime", () => {
	const dir = makeProject({
		"src/design.ts": "export const css = (x: unknown) => x;",
		"src/app.ts": `
			import { css } from "./design";
			const cond = Math.random() > 0.5;
			const cls = css({ $text: { color: cond ? "#ff0000" : "#00ff00" } });
		`,
	});

	try {
		const plugin = yumcssExtractVite(examplePreset, { root: dir });
		const generated = loadGenerated(plugin);
		// Raw hex values are not preset tokens, but the design resolver
		// passes unknown values through as-is. The runtime would resolve
		// the same concrete rules, so finite extraction registers them:
		// candidate completeness mirrors runtime resolution, it does not
		// filter by token membership.
		expect(generated).toContain("color:#ff0000");
		expect(generated).toContain("color:#00ff00");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
