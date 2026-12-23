/**
 * A production build extracts each module right after its transform and checks the stored result when it writes the
 * stylesheet. These builds change files in between, so a stale result would show up in the emitted CSS.
 */
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { afterEach, describe, expect, test } from "vitest";
import { build, type Plugin } from "vite";
import { examplePreset } from "@yumcss/example-preset";
import { createDesignCss } from "../src/design/index.ts";
import { createSourceWorkspace } from "../src/source-workspace.ts";
import { yumcssExtractVite, type YumCSSExtractViteOptions } from "../src/vite/css.ts";
import { findCssFallbackValueNames } from "../src/vite/css-inline-analysis.ts";
import { createCssSourceTextWorkspace } from "../src/vite/css-source-workspace.ts";
import { RollupOutputKind } from "./helpers/rollup-output-kind.ts";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DESIGN = `import { createDesignCss } from "yumcss/design";
import { examplePreset } from "@yumcss/example-preset";
export const dss = createDesignCss(examplePreset);
`;

const createProject = (files: Readonly<Record<string, string>>): string => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "yumcss-build-extraction-")));
	roots.push(root);
	mkdirSync(join(root, "node_modules/@yumcss"), { recursive: true });
	symlinkSync(PACKAGE_ROOT, join(root, "node_modules/yumcss"), "dir");
	symlinkSync(
		resolve(PACKAGE_ROOT, "../../examples/yumcss-example-preset"),
		join(root, "node_modules/@yumcss/example-preset"),
		"dir",
	);
	for (const [name, source] of Object.entries({ "design.ts": DESIGN, ...files }))
		writeFileSync(join(root, name), source);
	return root;
};

const buildCss = async (
	root: string,
	plugins: readonly Plugin[] = [],
	options: YumCSSExtractViteOptions = {},
	extractor = yumcssExtractVite(createDesignCss(examplePreset), { root, ...options }),
): Promise<string> => {
	const result = await build({
		root,
		configFile: false,
		plugins: [extractor, ...plugins],
		logLevel: "silent",
		build: {
			write: false,
			minify: false,
			cssMinify: false,
			rollupOptions: { input: join(root, "app.ts") },
		},
	});
	const output = (
		Array.isArray(result)
			? result.flatMap((item) => item.output)
			: "output" in result
				? result.output
				: []
	) as Array<{ type: string; fileName: string; source?: string | Uint8Array }>;
	return output
		.filter((file) => file.type === RollupOutputKind.Asset && file.fileName.endsWith(".css"))
		.map((file) => file.source?.toString() ?? "")
		.join("\n");
};

const afterTransforms = (run: () => void): Plugin => ({ name: "after-transforms", buildEnd: run });

const APP = `import { dss } from "./design";
import { card } from "./card";
import "yumcss:css";
console.log(card, dss.class({ color: "#ff0000" }));
`;

describe("production build extraction", () => {
	test("a file rewritten after its transform is extracted again for the stylesheet", async () => {
		const card = (color: string) =>
			`import { dss } from "./design";\nexport const card = dss.class({ color: "${color}" });\n`;
		const root = createProject({ "app.ts": APP, "card.ts": card("#00ff00") });

		const css = await buildCss(root, [
			afterTransforms(() => writeFileSync(join(root, "card.ts"), card("#0000ff"))),
		]);

		expect(css).toContain("color:#ff0000");
		expect(css).toContain("color:#0000ff");
		expect(css).not.toContain("color:#00ff00");
	});

	test("a rewrite that keeps the file's time is extracted again too", async () => {
		const card = (color: string) =>
			`import { dss } from "./design";\nexport const card = dss.class({ color: "${color}" });\n`;
		const root = createProject({ "app.ts": APP, "card.ts": card("#00ff00") });
		const file = join(root, "card.ts");
		utimesSync(file, 1_700_000_000, 1_700_000_000);

		const css = await buildCss(root, [
			afterTransforms(() => {
				writeFileSync(file, card("#0000ff"));
				utimesSync(file, 1_700_000_000, 1_700_000_000);
			}),
		]);

		expect(css).toContain("color:#0000ff");
		expect(css).not.toContain("color:#00ff00");
	});

	test("a constant rewritten after the transform refreshes the file that imports it", async () => {
		const root = createProject({
			"app.ts": APP,
			"tone.ts": 'export const tone = "#00ff00";\n',
			"card.ts": `import { dss } from "./design";
import { tone } from "./tone";
export const card = dss.class({ color: tone });
`,
		});

		const css = await buildCss(root, [
			afterTransforms(() =>
				writeFileSync(join(root, "tone.ts"), 'export const tone = "#0000ff";\n'),
			),
		]);

		expect(css).toContain("color:#0000ff");
		expect(css).not.toContain("color:#00ff00");
	});

	// A watch build runs every rebuild through one extractor.
	test.each<[string, YumCSSExtractViteOptions]>([
		["one stylesheet", {}],
		["a stylesheet per route", { splitByRoute: [{ match: /route\.ts$/, name: "route" }] }],
	])("a rebuild follows a changed file and a changed constant, with %s", async (_name, options) => {
		const card = (background: string) => `import { dss } from "./design";
import { tone } from "./barrel";
export const card = dss.class({ color: tone, backgroundColor: "${background}" });
`;
		const root = createProject({
			"app.ts": APP,
			"tone.ts": 'export const tone = "#00ff00";\n',
			"barrel.ts": 'export { tone } from "./tone";\n',
			"card.ts": card("#111111"),
		});
		const extractor = yumcssExtractVite(createDesignCss(examplePreset), { root, ...options });
		const rebuild = () => buildCss(root, [], options, extractor);

		const first = await rebuild();
		expect(first).toContain("color:#00ff00");
		expect(first).toContain("background-color:#111111");

		writeFileSync(join(root, "tone.ts"), 'export const tone = "#0000ff";\n');
		const second = await rebuild();
		expect(second).toContain("color:#0000ff");
		expect(second).not.toContain("color:#00ff00");

		writeFileSync(join(root, "card.ts"), card("#222222"));
		const third = await rebuild();
		expect(third).toContain("background-color:#222222");
		expect(third).not.toContain("background-color:#111111");

		expect(await rebuild()).toBe(third);
	});

	test("a module the bundler dropped leaves no rule", async () => {
		const root = createProject({
			"package.json": '{ "sideEffects": false }\n',
			"app.ts": `import { dss } from "./design";
import { unused } from "./unused";
import "yumcss:css";
const dropped = unused;
console.log(dss.class({ color: "#ff0000" }));
`,
			"unused.ts": `import { dss } from "./design";
export const unused = /* @__PURE__ */ dss.class({ color: "#00ff00" });
`,
		});

		const transformed: string[] = [];
		const css = await buildCss(root, [
			{
				name: "record-transforms",
				transform(_code, id) {
					transformed.push(id);
				},
			},
		]);

		expect(transformed).toContain(join(root, "unused.ts"));
		expect(css).toContain("color:#ff0000");
		expect(css).not.toContain("color:#00ff00");

		// Nor is it kept in the extraction store, which the debug manifest lists.
		const manifest = await buildCss(root, [], { debug: true });
		expect(manifest).toContain("yumcss debug manifest");
		expect(manifest).toContain("app.ts:");
		expect(manifest).not.toContain("unused.ts");
	});

	test("an excluded module is not extracted", async () => {
		const root = createProject({
			"app.ts": APP,
			"card.ts": `import { dss } from "./design";
export const card = dss.class({ color: "#00ff00" });
`,
		});

		let card = "";
		const css = await buildCss(
			root,
			[
				{
					name: "record-card",
					transform(code, id) {
						if (id.endsWith("card.ts")) card = code;
					},
				},
			],
			{ exclude: [/card\.ts$/] },
		);

		expect(card).toContain("dss.class(");

		expect(css).toContain("color:#ff0000");
		expect(css).not.toContain("color:#00ff00");
	});

	test("a style that cannot be extracted still fails the build when asked to", async () => {
		const root = createProject({
			"app.ts": APP,
			"tone.ts": 'export const tone = { color: "#00ff00" };\ntone.color = "#0000ff";\n',
			"card.ts": `import { dss } from "./design";
import { tone } from "./tone";
export const card = dss.class(tone);
`,
		});

		await expect(buildCss(root, [], { onMissingExtraction: "error" })).rejects.toThrow(
			/cannot be extracted/,
		);
	});

	test("only the bundler's own imports are resolved", async () => {
		const root = createProject({
			"app.ts": APP,
			"card.ts": `import { dss } from "./design";
export const card = dss.class({ color: "#00ff00" });
`,
		});
		const resolved: string[] = [];
		await buildCss(root, [
			{
				name: "record-resolves",
				enforce: "pre",
				resolveId(source, importer) {
					if (importer !== undefined && source.startsWith("./"))
						resolved.push(`${importer.slice(root.length + 1)} ${source}`);
					return null;
				},
			},
		]);

		// Folding removes both `./design` imports, and a build has no hot update to look them up for.
		expect(resolved).toEqual(["app.ts ./card"]);
	});
});

describe("stylesheet source reads", () => {
	test("read the same files and text as a full workspace without sharing its scans", () => {
		const root = createProject({ "card.ts": "export const card = 1;\n" });
		const file = join(root, "card.ts");
		const text = createCssSourceTextWorkspace();
		const full = createSourceWorkspace();

		expect(text.files(["*.ts"], root)).toEqual(full.files(["*.ts"], root));
		expect(text.read([file])[0]?.source).toBe("export const card = 1;\n");
		expect(text.read([file])[0]?.scan.program).toBeUndefined();
		expect(full.read([file])[0]?.scan.program?.type).toBe("Program");
	});

	test("a file without fallback calls has no fallback value names", () => {
		const parse = (code: string) => parseSync("card.ts", code).program;
		const code = 'const width = pick("1px", "2px");';

		expect([...findCssFallbackValueNames(parse(code) as never, new Set(["pick"]))]).toEqual([
			"width",
		]);
		expect([...findCssFallbackValueNames(parse(code) as never, new Set())]).toEqual([]);
	});
});
