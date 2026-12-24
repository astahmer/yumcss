/** The indexed walks of a parsed file must see what the guarded walk of any tree sees, in the same order. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { createFirstThatWorksEvaluator } from "../src/vite/css-first-that-works.ts";
import {
	bindingIsShadowedInAncestors,
	collectCssModuleConstants,
} from "../src/vite/css-literal-scope.ts";
import { toOxcNode } from "../src/oxc-node.ts";
import { SOURCE_SCANNER_SERVICE } from "../src/source-scanner.ts";
import { walkWithParent, type OxcNode } from "../src/tw/literal.ts";
import { walkKind, walkKindWithParent } from "../src/tw/walk-kind.ts";

const parse = (source: string, file = "sample.tsx"): OxcNode =>
	toOxcNode(SOURCE_SCANNER_SERVICE.parse({ file, source }).program);

const trace = (program: OxcNode): string[] => {
	const lines: string[] = [];
	walkWithParent(program, (node, parent, ancestors) => {
		lines.push(
			`${node.type}@${String(node.start)} < ${parent?.type ?? ""}@${String(parent?.start)} | ${ancestors
				.map((ancestor) => ancestor.type)
				.join(">")}`,
		);
	});
	return lines;
};

const SYNTAX = `import a, { type B, c as d } from "x";
export const el = <A.B key="k" {...rest}>{[1, , 2n, /x/gu, \`t\${a}u\`]}<>text</></A.B>;
class K<T> extends L implements M { static { var s = 1; } #p?: T; @dec() get [q]() { return this.#p!; } }
switch (a) { case 1: { break; } default: for (const [k, { v = 1, ...r }] of m) label: while (k) continue label; }
export type U = { [P in keyof B]?: B[P] } & Record<string, (x: number) => void>;
const { z = async function* () { yield* a?.b?.(...c) ?? d; } } = {} as const satisfies object;
`;

describe("program index", () => {
	test.each([
		["mixed syntax", SYNTAX, "syntax.tsx"],
		...["css-literal-scope.ts", "css-call-rewriter.ts"].map((name) => [
			name,
			readFileSync(resolve(import.meta.dirname, "../src/vite", name), "utf8"),
			name,
		]),
	])("indexes a parsed program like the guarded walk: %s", (_name, source, file) => {
		const program = parse(source!, file);
		// A copy is not known to come from the parser, so it takes the guarded walk.
		const guarded = trace(structuredClone(program));
		expect(guarded.length).toBeGreaterThan(100);
		expect(trace(program)).toEqual(guarded);
	});

	type Entry = { node: OxcNode; parent: OxcNode | undefined; ancestors: OxcNode[] };
	const expectSame = (actual: readonly Entry[], expected: readonly Entry[]): void => {
		expect(actual).toHaveLength(expected.length);
		for (const [at, { node, parent, ancestors }] of actual.entries()) {
			const wanted = expected[at]!;
			// Identity, not equality: a pass keeps and compares the nodes themselves.
			expect(node === wanted.node && parent === wanted.parent).toBe(true);
			expect(ancestors).toHaveLength(wanted.ancestors.length);
			expect(ancestors.every((ancestor, up) => ancestor === wanted.ancestors[up])).toBe(true);
		}
	};

	test.each([
		["a parsed program", (program: OxcNode) => program],
		["a copied program", (program: OxcNode) => structuredClone(program)],
		["a part of a program", (program: OxcNode) => ({ type: "Part", body: program.body })],
	])("a walk of one type sees what the full walk sees of it: %s", (_name, variant) => {
		const root = variant(parse(SYNTAX, "syntax.tsx"));
		const all: Entry[] = [];
		walkWithParent(root, (node, parent, ancestors) =>
			all.push({ node, parent, ancestors: [...ancestors] }),
		);
		const types = [...new Set(all.map(({ node }) => node.type))];
		expect(types.length).toBeGreaterThan(40);
		const some = ["Identifier", "Literal", "NoSuchType", "JSXElement"];
		for (const kind of [...types, "NoSuchType", some, []]) {
			const expected = all.filter(({ node }) =>
				typeof kind === "string" ? node.type === kind : kind.includes(node.type),
			);
			const seen: Entry[] = [];
			walkKindWithParent(root, kind, (node, parent, ancestors) =>
				seen.push({ node, parent, ancestors: [...ancestors] }),
			);
			expectSame(seen, expected);
			const nodes: OxcNode[] = [];
			walkKind(root, kind, (node) => nodes.push(node));
			expect(nodes).toHaveLength(expected.length);
			expect(nodes.every((node, at) => node === expected[at]!.node)).toBe(true);
		}
	});

	test("a program given by a caller may contain a cycle", () => {
		const child: Record<string, unknown> = { type: "Child" };
		const program = { type: "Program", body: [child] };
		child.owner = program;
		expect(trace(program)).toHaveLength(2);
	});

	const shadowedAtCall = (source: string, name: string): boolean => {
		let shadowed: boolean | undefined;
		walkWithParent(parse(source), (node, _parent, ancestors) => {
			if (node.type === "CallExpression") shadowed = bindingIsShadowedInAncestors(name, ancestors);
		});
		return shadowed!;
	};

	test("a var hoisted out of a nested block shadows, wherever it is declared", () => {
		expect(shadowedAtCall("const f = () => { use(); if (a) { var css = 1; } };", "css")).toBe(true);
		expect(shadowedAtCall("const f = () => { use(); for (var css of a) {} };", "css")).toBe(true);
		expect(shadowedAtCall("const f = (css) => { use(); };", "css")).toBe(true);
		expect(shadowedAtCall("const f = () => { use(); if (a) { let css = 1; } };", "css")).toBe(
			false,
		);
	});

	test("each set of style names and imports gets its own answer for one program", () => {
		const program = parse(
			'import { css, take, shared } from "x"; const s = { p: 1 }; take(s); css(shared);',
		);
		const unsafe = (styles: readonly string[], imports: readonly string[] = []) =>
			[
				...collectCssModuleConstants(
					program,
					createFirstThatWorksEvaluator(new Set()),
					new Set(styles),
					new Map(imports.map((name) => [name, () => ({})])),
				).unsafeObjects,
			].toSorted();
		expect(unsafe(["css"])).toEqual(["s"]);
		expect(unsafe(["css", "take"])).toEqual([]);
		expect(unsafe(["css"], ["shared"])).toEqual(["s"]);
		expect(unsafe([])).toEqual(["s"]);
		expect(unsafe([], ["shared"])).toEqual(["s", "shared"]);
		expect(unsafe(["css"])).toEqual(["s"]);
	});
});
