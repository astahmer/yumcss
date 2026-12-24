import { type OxcNode, type OxcParentVisitor, walk } from "./literal.ts";
import { positionsOfKind, programIndex, walkTreeWithParent } from "./program-index.ts";

const isOfKind = (node: OxcNode, kind: string | readonly string[]): boolean =>
	typeof kind === "string" ? node.type === kind : kind.includes(node.type);

/** `walk`, visiting only the nodes of one type or of a few types: a parsed program skips all the others. */
export function walkKind(
	node: unknown,
	kind: string | readonly string[],
	visit: (node: OxcNode) => void,
): void {
	const index = programIndex(node);
	if (index === undefined)
		return walk(node, (current) => {
			if (isOfKind(current, kind)) visit(current);
		});
	for (const position of positionsOfKind(index, kind)) visit(index.nodes[position]!);
}

/** `walkWithParent`, visiting only the nodes of one type or of a few types. */
export function walkKindWithParent(
	node: unknown,
	kind: string | readonly string[],
	visit: OxcParentVisitor,
): void {
	const index = programIndex(node);
	if (index === undefined)
		return walkTreeWithParent(node, (current, parent, ancestors) => {
			if (isOfKind(current, kind)) visit(current, parent, ancestors);
		});
	const ancestors: OxcNode[] = [];
	for (const position of positionsOfKind(index, kind)) {
		let depth = index.depths[position]!;
		ancestors.length = depth;
		for (let up = index.parents[position]!; up !== -1; up = index.parents[up]!)
			ancestors[--depth] = index.nodes[up]!;
		visit(index.nodes[position]!, ancestors.at(-1), ancestors);
	}
}
