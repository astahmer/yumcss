import { describe, expect, test } from "vitest";
import { sourcePosition } from "../src/vite/source-position.ts";

const countedFromTheStart = (source: string, offset: number) => {
	const before = source.slice(0, offset);
	return {
		line: before.split("\n").length,
		column: offset - (before.lastIndexOf("\n") + 1) + 1,
	};
};

describe("source position", () => {
	test.each([
		["an empty file", ""],
		["one line", "const a = 1;"],
		["blank first and last lines", "\n\na\n\n"],
		["Windows line ends", "a\r\nbc\r\n\r\nd"],
		["characters of two units", "const a = '😀';\nconst é = '\u2028';\nb"],
	])("matches a count from the start at every offset of %s", (_name, source) => {
		for (let offset = 0; offset <= source.length; offset++)
			expect(sourcePosition(source, offset)).toEqual(countedFromTheStart(source, offset));
	});

	test("answers for the source it is given when files alternate", () => {
		const first = "a\nb\nc";
		const second = "abc\nd";
		for (const offset of [4, 2, 4]) {
			expect(sourcePosition(first, offset)).toEqual(countedFromTheStart(first, offset));
			expect(sourcePosition(second, offset)).toEqual(countedFromTheStart(second, offset));
		}
	});
});
