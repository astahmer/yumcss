/**
 * `onMissingExtraction`: a `css.class(...)` call whose argument cannot be
 * extracted produces a class name with no CSS rule. The default keeps the
 * existing warn path, "error" fails once every site in the file is listed,
 * "off" stays silent.
 *
 * The fixture reuses the shape `unsafe constants stay at runtime with a Vite
 * warning at each call` relies on: an object a mutation makes unsafe to fold.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { defaultPreset } from "../src/preset/default.ts";
import { yumcssExtractVite } from "../src/vite/css.ts";

const SOURCE = [
	'import { css } from "./css"',
	'import { shared } from "./other"',
	"export const card = css.class(shared)",
].join("\n");

const makeProject = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "yumcss-missing-extraction-"));
	const files: Record<string, string> = {
		"other.ts": ['export const shared = { minWidth: "164px" }', 'shared.minWidth = "165px"'].join(
			"\n",
		),
		"view.ts": SOURCE,
	};
	for (const [name, content] of Object.entries(files)) {
		const path = join(dir, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
	return dir;
};

const runTransform = (onMissingExtraction?: "warn" | "error" | "off") => {
	const dir = makeProject();
	try {
		const plugin = yumcssExtractVite(defaultPreset, {
			root: dir,
			...(onMissingExtraction === undefined ? {} : { onMissingExtraction }),
		});
		const warnings: string[] = [];
		const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
		const call = () =>
			transform.call(
				{ warn: (message: string) => warnings.push(message) },
				SOURCE,
				join(dir, "view.ts"),
			);
		return { call, warnings };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

describe("onMissingExtraction", () => {
	test("warns by default, naming the file and the fix", () => {
		const { call, warnings } = runTransform("warn");
		call();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("view.ts:3: Cannot statically extract css.class argument");
	});

	test("fails once every site in the file is listed", () => {
		const { call } = runTransform("error");
		expect(call).toThrow(/1 css\.class call site\(s\) cannot be extracted/);
		expect(call).toThrow(/view\.ts:3/);
		expect(call).toThrow(/onMissingExtraction/);
	});

	test("stays silent when off", () => {
		const { call, warnings } = runTransform("off");
		call();
		expect(warnings).toHaveLength(0);
	});
});
