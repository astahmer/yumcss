/**
 * `onMissingExtraction`: a `css.class(...)` call whose argument cannot be
 * extracted produces a class name with no CSS rule. The default keeps the
 * existing warn path, "error" fails once every site in the file is listed,
 * "off" stays silent.
 *
 * The fixture reuses the shape `unsafe constants stay at runtime with a Vite
 * warning at each call` relies on: an object a mutation makes unsafe to fold,
 * alongside an unmodified const from the same module to prove the file is read.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { defaultPreset } from "../src/preset/default.ts";
import { yumcssExtractVite } from "../src/vite/css.ts";

const UNSAFE_SOURCE = [
	'import { css } from "./css"',
	'import { shared } from "./other"',
	"export const card = css.class(shared)",
].join("\n");

const SAFE_SOURCE = [
	'import { css } from "./css"',
	'import { safe } from "./other"',
	"export const card = css.class(safe)",
].join("\n");

const makeProject = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "yumcss-missing-extraction-"));
	const files: Record<string, string> = {
		"other.ts": [
			'export const safe = { minWidth: "164px" }',
			'export const shared = { minWidth: "164px" }',
			'shared.minWidth = "165px"',
		].join("\n"),
		"view.ts": UNSAFE_SOURCE,
		"safe.ts": SAFE_SOURCE,
	};
	for (const [name, content] of Object.entries(files)) {
		const path = join(dir, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
	return dir;
};

type TransformFn = (
	code: string,
	id: string,
) => { code: string } | null | Promise<{ code: string } | null>;

const withProject = async <T>(
	onMissingExtraction: "warn" | "error" | "off" | undefined,
	run: (ctx: {
		readonly call: (source?: string, file?: string) => unknown;
		readonly callAsync: (source?: string, file?: string) => Promise<unknown>;
		readonly warnings: string[];
	}) => T | Promise<T>,
): Promise<T> => {
	const dir = makeProject();
	try {
		const plugin = yumcssExtractVite(defaultPreset, {
			root: dir,
			...(onMissingExtraction === undefined ? {} : { onMissingExtraction }),
		});
		const warnings: string[] = [];
		const transform = plugin.transform as TransformFn;
		const call = (source = UNSAFE_SOURCE, file = "view.ts") =>
			transform.call(
				{ warn: (message: string) => warnings.push(message) },
				source,
				join(dir, file),
			);
		const callAsync = async (source = UNSAFE_SOURCE, file = "view.ts") =>
			await transform.call(
				{
					warn: (message: string) => warnings.push(message),
					resolve: async () => null,
				},
				source,
				join(dir, file),
			);
		return await run({ call, callAsync, warnings });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

describe("onMissingExtraction", () => {
	test("warns by default, naming the file and the fix", async () => {
		await withProject(undefined, ({ call, warnings }) => {
			call();
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain("view.ts:3: Cannot statically extract css.class argument");
		});
	});

	test("fails once every site in the file is listed", async () => {
		await withProject("error", ({ call }) => {
			expect(() => call()).toThrow(/1 css\.class call site\(s\) cannot be extracted/);
			expect(() => call()).toThrow(/view\.ts:3/);
			expect(() => call()).toThrow(/onMissingExtraction/);
		});
	});

	test("rejects on the async resolve path in error mode", async () => {
		await withProject("error", async ({ callAsync }) => {
			await expect(callAsync()).rejects.toThrow(/1 css\.class call site\(s\) cannot be extracted/);
		});
	});

	test("does not fail when the relative import is an unmodified const", async () => {
		await withProject("error", ({ call, warnings }) => {
			expect(() => call(SAFE_SOURCE, "safe.ts")).not.toThrow();
			expect(warnings).toHaveLength(0);
		});
	});

	test("stays silent when off", async () => {
		await withProject("off", ({ call, warnings }) => {
			call();
			expect(warnings).toHaveLength(0);
		});
	});
});
