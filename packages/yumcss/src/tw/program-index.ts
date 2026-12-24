import { NodeKind, VariableDeclarationKindTag } from "../ast-node-kind.ts";
import type { OxcNode, OxcParentVisitor } from "./literal.ts";

/** A parsed program's typed nodes in depth-first order, each with its parent's position (-1 for the root) and depth. */
interface ProgramIndex {
	readonly nodes: OxcNode[];
	readonly parents: number[];
	readonly depths: number[];
	hasVar: boolean;
	/** Positions by node type, built by the first pass that asks for one type. */
	kinds?: Map<string, number[]>;
}

/** Programs decoded from the parser's JSON: trees by construction, so indexing one needs no cycle guard. */
const parsedPrograms = new WeakSet<object>();

export const markParsedProgram = (program: OxcNode): void => {
	parsedPrograms.add(program);
};

const isVarDeclaration = (node: OxcNode): boolean =>
	node.type === NodeKind.VariableDeclaration && node.kind === VariableDeclarationKindTag.Var;

/** The order of `walkTreeWithParent` over a tree, without its cycle guard and its frame objects. */
const indexParsedProgram = (program: OxcNode, index: ProgramIndex): void => {
	const pending: object[] = [program];
	const pendingParents: number[] = [-1];
	const pendingDepths: number[] = [0];
	while (pending.length > 0) {
		const current = pending.pop()!;
		let parent = pendingParents.pop()!;
		let depth = pendingDepths.pop()!;
		const first = pending.length;
		if (Array.isArray(current)) {
			for (const child of current)
				if (child !== null && typeof child === "object") pending.push(child);
		} else {
			const node = current as OxcNode;
			if (typeof node.type === "string") {
				index.nodes.push(node);
				index.parents.push(parent);
				index.depths.push(depth);
				if (isVarDeclaration(node)) index.hasVar = true;
				parent = index.nodes.length - 1;
				depth += 1;
			}
			for (const key in node) {
				if (key === "parent") continue;
				const child = node[key];
				if (child !== null && typeof child === "object") pending.push(child);
			}
		}
		// Children were pushed in source order; the stack must pop the first one first.
		for (let low = first, high = pending.length - 1; low < high; low++, high--) {
			const swapped = pending[low]!;
			pending[low] = pending[high]!;
			pending[high] = swapped;
		}
		for (let position = first; position < pending.length; position++) {
			pendingParents.push(parent);
			pendingDepths.push(depth);
		}
	}
};

const programIndexes = new WeakMap<object, ProgramIndex>();

/**
 * The passes over one file walk the same parsed program dozens of times, so the first walk records the order and the
 * later ones replay it. Passes only read the tree: a program must not be mutated once it has been walked.
 */
export const programIndex = (node: unknown): ProgramIndex | undefined => {
	if (node === null || typeof node !== "object") return undefined;
	if ((node as OxcNode).type !== NodeKind.Program) return undefined;
	const known = programIndexes.get(node);
	if (known !== undefined) return known;
	const index: ProgramIndex = { nodes: [], parents: [], depths: [], hasVar: false };
	if (parsedPrograms.has(node)) indexParsedProgram(node as OxcNode, index);
	else {
		/** The position of the last node seen at each depth: one level up is the current node's parent. */
		const path: number[] = [];
		walkTreeWithParent(node, (current, _parent, ancestors) => {
			const depth = ancestors.length;
			path[depth] = index.nodes.length;
			index.nodes.push(current);
			index.parents.push(depth === 0 ? -1 : path[depth - 1]!);
			index.depths.push(depth);
			if (isVarDeclaration(current)) index.hasVar = true;
		});
	}
	programIndexes.set(node, index);
	return index;
};

const NO_POSITIONS: readonly number[] = [];

/** The positions of the nodes of the given type, or of any of the given types, in walk order. */
export const positionsOfKind = (
	index: ProgramIndex,
	kind: string | readonly string[],
): readonly number[] => {
	let kinds = index.kinds;
	if (kinds === undefined) {
		kinds = new Map();
		for (let position = 0; position < index.nodes.length; position++) {
			const { type } = index.nodes[position]!;
			const positions = kinds.get(type);
			if (positions === undefined) kinds.set(type, [position]);
			else positions.push(position);
		}
		index.kinds = kinds;
	}
	if (typeof kind === "string") return kinds.get(kind) ?? NO_POSITIONS;
	return kind.flatMap((one) => kinds.get(one) ?? NO_POSITIONS).toSorted((a, b) => a - b);
};

/** False only when `node` is a program without a single `var` declaration. */
export const mayDeclareVar = (node: unknown): boolean => programIndex(node)?.hasVar ?? true;

export function walkTreeWithParent(node: unknown, visit: OxcParentVisitor): void {
	type Frame =
		| {
				readonly kind: "enter";
				readonly node: unknown;
				readonly parent: OxcNode | undefined;
				readonly depth: number;
		  }
		| { readonly kind: "leave"; readonly depth: number };

	const frames: Frame[] = [{ kind: "enter", node, parent: undefined, depth: 0 }];
	const ancestors: OxcNode[] = [];
	const visited = new WeakSet<object>();
	while (frames.length > 0) {
		const frame = frames.pop()!;
		if (frame.kind === "leave") {
			ancestors.length = frame.depth;
			continue;
		}

		const current = frame.node;
		if (Array.isArray(current)) {
			if (visited.has(current)) continue;
			visited.add(current);
			for (let index = current.length - 1; index >= 0; index--)
				frames.push({
					kind: "enter",
					node: current[index],
					parent: frame.parent,
					depth: frame.depth,
				});
			continue;
		}
		if (current === null || typeof current !== "object") continue;
		if (visited.has(current)) continue;
		visited.add(current);
		const typed = current as OxcNode;
		if (typeof typed.type !== "string") {
			const entries = Object.entries(typed);
			for (let index = entries.length - 1; index >= 0; index--) {
				const entry = entries[index];
				if (entry === undefined || entry[0] === "parent") continue;
				frames.push({
					kind: "enter",
					node: entry[1],
					parent: frame.parent,
					depth: frame.depth,
				});
			}
			continue;
		}

		ancestors.length = frame.depth;
		visit(typed, frame.parent, ancestors);
		frames.push({ kind: "leave", depth: frame.depth });
		ancestors.push(typed);
		const entries = Object.entries(typed);
		for (let index = entries.length - 1; index >= 0; index--) {
			const entry = entries[index];
			if (entry === undefined || entry[0] === "parent" || entry[0] === "type") continue;
			frames.push({ kind: "enter", node: entry[1], parent: typed, depth: frame.depth + 1 });
		}
	}
}
