import { describe, expect, test } from "vitest";
import { compileStyles, type TwNestedStyles } from "../src/tw/compile.ts";
import { walk, walkWithParent, type OxcNode } from "../src/tw/literal.ts";
import { SemanticRuleSerializer } from "../src/css/runtime-sheet-serializer.ts";
import { RuntimeSemanticRuleKindTag } from "../src/css/runtime-sheet-contracts.ts";
import type { RuntimeSemanticRule } from "../src/css/runtime-sheet-contracts.ts";
import { resolveVar } from "../src/tw/theme.ts";
import { TraversalNodeKind } from "./helpers/traversal-node-kind.ts";

describe("iterative Oxc traversal", () => {
	test("keeps depth-first source order and parent context", () => {
		const root: OxcNode = {
			type: TraversalNodeKind.Program,
			body: [
				{ type: TraversalNodeKind.First, child: { type: TraversalNodeKind.Nested } },
				{ type: TraversalNodeKind.Second },
			],
		};
		const order: string[] = [];
		const parents: string[] = [];

		walk(root, (node) => order.push(node.type));
		walkWithParent(root, (node, parent) => {
			if (node.type === TraversalNodeKind.Nested)
				parents.push(parent?.type ?? TraversalNodeKind.None);
		});

		expect(order).toMatchInlineSnapshot(`
			[
			  "Program",
			  "First",
			  "Nested",
			  "Second",
			]
		`);
		expect(parents).toEqual(["First"]);
	});

	test("replays a program's later walks from the first one, with the same nodes, parents and ancestors", () => {
		let reads = 0;
		const statement: OxcNode = {
			type: TraversalNodeKind.First,
			child: { type: TraversalNodeKind.Nested },
		};
		const root: OxcNode = {
			type: TraversalNodeKind.Program,
			get body() {
				reads++;
				return [statement, { type: TraversalNodeKind.Second }];
			},
		};
		const record = () => {
			const seen: string[] = [];
			walkWithParent(root, (node, parent, ancestors) =>
				seen.push(
					`${ancestors.map((ancestor) => ancestor.type).join(">")}|${parent?.type ?? ""}|${node.type}`,
				),
			);
			return seen;
		};

		const first = record();
		const order: string[] = [];
		walk(root, (node) => order.push(node.type));

		expect(first).toEqual([
			"||Program",
			"Program|Program|First",
			"Program>First|First|Nested",
			"Program|Program|Second",
		]);
		expect(record()).toEqual(first);
		expect(order).toEqual(["Program", "First", "Nested", "Second"]);
		expect(reads).toBe(1);
	});

	test("ignores parent backreferences while traversing Oxc nodes", () => {
		const root: OxcNode = { type: TraversalNodeKind.Program, body: [] };
		const child: OxcNode = { type: TraversalNodeKind.First, parent: root };
		root.body = [child];
		const order: string[] = [];
		const parents: string[] = [];

		walk(root, (node) => order.push(node.type));
		walkWithParent(root, (node, parent) => {
			if (node.type === TraversalNodeKind.First)
				parents.push(parent?.type ?? TraversalNodeKind.None);
		});

		expect(order).toEqual([TraversalNodeKind.Program, TraversalNodeKind.First]);
		expect(parents).toEqual([TraversalNodeKind.Program]);
	});

	test("handles a deeply nested AST without consuming the JS call stack", () => {
		const depth = 12_000;
		const root: OxcNode = { type: TraversalNodeKind.Root };
		let current = root;
		for (let index = 0; index < depth; index++) {
			const child: OxcNode = { type: TraversalNodeKind.Node, index };
			current.child = child;
			current = child;
		}

		let visited = 0;
		let deepestParentDepth = 0;
		walk(root, () => visited++);
		walkWithParent(root, (_node, _parent, ancestors) => {
			if (ancestors.length > deepestParentDepth) deepestParentDepth = ancestors.length;
		});

		expect(visited).toBe(depth + 1);
		expect(deepestParentDepth).toBe(depth);
	});

	test("compiles a deeply nested variant object without recursion", () => {
		const depth = 4_000;
		const root: TwNestedStyles = {};
		let current = root;
		for (let index = 0; index < depth; index++) {
			const child: TwNestedStyles = {};
			current[`level-${index}`] = child;
			current = child;
		}
		current.color = "red";

		const result = compileStyles(root, {});

		expect(result.endsWith("color-red")).toBe(true);
		expect(result.split(":").length).toBe(depth + 1);
	});

	test("serializes a deeply nested runtime rule without recursion", () => {
		const depth = 10_000;
		let child: RuntimeSemanticRule = {
			kind: RuntimeSemanticRuleKindTag.Style,
			selector: ".leaf",
			declarations: [{ property: "color", value: "red" }],
			children: [],
		};
		for (let index = 0; index < depth; index++) {
			child = {
				kind: RuntimeSemanticRuleKindTag.Layer,
				name: `layer-${index}`,
				declarations: [],
				children: [child],
			};
		}

		const css = new SemanticRuleSerializer().serialize(child);

		expect(css.startsWith("@layer layer-9999{")).toBe(true);
		expect(css).toContain(".leaf{color:red}");
		expect((css.match(/@layer /g) ?? []).length).toBe(depth);
	});

	test("shares selector-list parsing with the selector scanner", () => {
		const rule: RuntimeSemanticRule = {
			kind: RuntimeSemanticRuleKindTag.Style,
			selector: '.item, [data-label="a,b"]',
			conditions: ["&:hover"],
			declarations: [{ property: "color", value: "red" }],
		};

		expect(new SemanticRuleSerializer().serialize(rule)).toBe(
			'.item:hover, [data-label="a,b"]:hover{color:red}',
		);
	});

	test("rejects cyclic runtime semantic rules instead of looping forever", () => {
		const children: RuntimeSemanticRule[] = [];
		const cyclic: RuntimeSemanticRule = {
			kind: RuntimeSemanticRuleKindTag.Layer,
			name: "cycle",
			children,
		};
		children.push(cyclic);

		expect(() => new SemanticRuleSerializer().serialize(cyclic)).toThrow(
			/Cyclic runtime semantic rule tree/,
		);
	});

	test("resolves a deep CSS-variable chain iteratively and stops cycles", () => {
		const depth = 12_000;
		const variables = new Map<string, string>();
		for (let index = 0; index < depth; index++) {
			variables.set(`--level-${index}`, index === depth - 1 ? "red" : `var(--level-${index + 1})`);
		}
		variables.set("--cycle-a", "var(--cycle-b)");
		variables.set("--cycle-b", "var(--cycle-a)");

		expect(resolveVar("var(--level-0)", variables)).toBe("red");
		expect(resolveVar("var(--cycle-a)", variables)).toBe("var(--cycle-a)");
	});
});
