/** The parser's tree is read from its memory, not from JSON, and is the same tree. */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { afterEach, describe, expect, test, vi } from "vitest";

const SYNTAX = `"use client";
import a, { type B, c as d } from "x";
const text = "é 😀", big = 12n, pattern = /x[/]\\p{L}/gu, short = { a, text };
export const el = <A.B key="k" {...rest}>{[1, , 1e400, \`t\${a}u\`]}<>é text</></A.B>;
class K<T> extends L implements M { static { var s = 1; } #p?: T; @dec() get [q]() { return this.#p!; } }
export type U = { [P in keyof B]?: B[P] } & Record<string, (x: number) => void>;
`;

const vite = resolve(import.meta.dirname, "../src/vite");
const samples = [
	["syntax.tsx", SYNTAX],
	["syntax.jsx", `export const el = <p title="é">{/a/u}{2n}</p>;`],
	["escapes.ts", String.raw`const text = "\u0041 \uD800", \u{54}heme = 1;`],
	["broken.ts", "const = ;"],
	...readdirSync(vite)
		.filter((name) => name.endsWith(".ts"))
		.map((name) => [name, readFileSync(resolve(vite, name), "utf8")] as const),
] as const;

const fromJson = (file: string, source: string) =>
	parseSync(file, source, {
		sourceType: "module",
		lang: file.endsWith(".tsx") ? "tsx" : file.endsWith(".jsx") ? "jsx" : "ts",
	});

const freshScanner = async (platform = "linux") => {
	vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
	vi.resetModules();
	return (await import("../src/source-scanner.ts")).parseSourceProgram;
};

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("raw transfer", () => {
	test("reads the tree without parsing JSON", async () => {
		const parse = await freshScanner();
		const json = vi.spyOn(JSON, "parse");
		expect(parse({ file: "a.tsx", source: SYNTAX }).program.body).toHaveLength(6);
		expect(json).not.toHaveBeenCalled();
	});

	test("keeps the JSON on Windows", async () => {
		const parse = await freshScanner("win32");
		const expected = fromJson("a.tsx", SYNTAX).program;
		const reserve = vi.spyOn(TextEncoder.prototype, "encodeInto");
		const json = vi.spyOn(JSON, "parse");
		expect(parse({ file: "a.tsx", source: SYNTAX }).program).toStrictEqual(expected);
		expect(json).toHaveBeenCalled();
		expect(reserve).not.toHaveBeenCalled();
	});

	test("gives the tree and the errors the JSON gives", async () => {
		const parse = await freshScanner();
		for (const [file, source] of samples) {
			const expected = fromJson(file, source);
			const actual = parse({ file, source });
			expect(actual.program, file).toStrictEqual(expected.program);
			expect(actual.errors.length, file).toBe(expected.errors.length);
		}
	});

	test("decodes or refuses an escaped JSX name as the JSON does", async () => {
		const parse = await freshScanner();
		const escaped = "export const el = <\\u0054ag/>;";
		expect(parse({ file: "a.tsx", source: escaped }).program).toStrictEqual(
			fromJson("a.tsx", escaped).program,
		);
		const braced = "export const el = <\\u{54}ag/>;";
		expect(() => fromJson("b.tsx", braced).program).toThrow(SyntaxError);
		expect(() => parse({ file: "b.tsx", source: braced }).program).toThrow(SyntaxError);
	});

	test("falls back to the JSON when the address space cannot be reserved", async () => {
		const parse = await freshScanner();
		const reserve = vi.spyOn(TextEncoder.prototype, "encodeInto").mockImplementation(() => {
			throw new RangeError("Array buffer allocation failed");
		});
		expect(parse({ file: "a.tsx", source: SYNTAX }).program.body).toHaveLength(6);
		expect(parse({ file: "b.tsx", source: SYNTAX }).program.body).toHaveLength(6);
		expect(reserve).toHaveBeenCalledTimes(1);
	});
});
