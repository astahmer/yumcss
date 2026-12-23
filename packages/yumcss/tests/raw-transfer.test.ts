/** The parser's tree is read from its memory, not from JSON, and is the same tree. */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { afterEach, describe, expect, test, vi } from "vitest";

const SYNTAX = `"use client";
import a, { type B, c as d } from "x";
const text = "é 😀 \\u0041 \\uD800", big = 12n, pattern = /x[/]\\p{L}/gu, short = { a, text };
export const el = <A.B key="k" {...rest}>{[1, , 1e400, \`t\${a}u\`]}<>é text</></A.B>;
class K<T> extends L implements M { static { var s = 1; } #p?: T; @dec() get [q]() { return this.#p!; } }
export type U = { [P in keyof B]?: B[P] } & Record<string, (x: number) => void>;
`;

const vite = resolve(import.meta.dirname, "../src/vite");
const samples = [
	["syntax.tsx", SYNTAX],
	["syntax.jsx", `export const el = <p title="é">{/a/u}{2n}</p>;`],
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

const freshScanner = async () => {
	vi.resetModules();
	return (await import("../src/source-scanner.ts")).parseSourceProgram;
};

afterEach(() => void vi.restoreAllMocks());

describe("raw transfer", () => {
	test("reads the tree without parsing JSON", async () => {
		const parse = await freshScanner();
		const json = vi.spyOn(JSON, "parse");
		expect(parse({ file: "a.tsx", source: SYNTAX }).program.body).toHaveLength(6);
		expect(json).not.toHaveBeenCalled();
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
