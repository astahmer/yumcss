import { NodeKind, VariableDeclarationKindTag } from "../ast-node-kind.ts";
import { evalLiteral, type LiteralCallEvaluator, type OxcNode } from "../tw/literal.ts";
import { walkKindWithParent } from "../tw/walk-kind.ts";
import { mayDeclareVar } from "../tw/program-index.ts";

interface RangedNode extends OxcNode {
	readonly start?: number;
}

interface VariableDeclarationNode extends OxcNode {
	readonly kind?: string;
	readonly declarations?: readonly OxcNode[];
}

interface VariableDeclaratorNode extends OxcNode {
	readonly id?: OxcNode;
	readonly init?: OxcNode | null;
}

interface FunctionNode extends OxcNode {
	readonly id?: OxcNode | null;
	readonly params?: readonly OxcNode[];
	readonly body?: OxcNode | null;
}

export type CssLiteralImports = (
	id: string,
	program: OxcNode,
) => ReadonlyMap<string, () => unknown>;

interface ModuleConstant {
	readonly value: unknown;
	readonly declStart: number;
}

interface BlockScopeData {
	readonly bindings: ReadonlySet<string>;
	readonly declarations: readonly VariableDeclarationNode[];
}

interface ScopeLayer {
	readonly bindings: ReadonlySet<string>;
	readonly values: Map<string, unknown>;
}

/** What a constant's safety depends on: every write, and every use of a name. */
const WRITES_AND_USES = [
	NodeKind.AssignmentExpression,
	NodeKind.ForInStatement,
	NodeKind.ForOfStatement,
	NodeKind.UpdateExpression,
	NodeKind.UnaryExpression,
	NodeKind.Identifier,
];

const blockScopeDataCache = new WeakMap<OxcNode, BlockScopeData>();
const functionScopeBindingsCache = new WeakMap<OxcNode, ReadonlySet<string>>();
const declarationBindingsCache = new WeakMap<OxcNode, ReadonlySet<string>>();

class CssLiteralConstantScope implements ReadonlyMap<string, unknown> {
	readonly #layers: ScopeLayer[] = [];
	readonly #moduleConstants: ReadonlyMap<string, ModuleConstant>;
	readonly #useStart: number;
	readonly #unsafeObjects: ReadonlySet<string>;
	readonly #imports: ReadonlyMap<string, () => unknown> | undefined;

	constructor(
		moduleConstants: ReadonlyMap<string, ModuleConstant>,
		useStart: number,
		unsafeObjects: ReadonlySet<string>,
		imports?: ReadonlyMap<string, () => unknown>,
	) {
		this.#imports = imports;
		this.#moduleConstants = moduleConstants;
		this.#useStart = useStart;
		this.#unsafeObjects = unsafeObjects;
	}

	pushLayer(bindings: ReadonlySet<string>): void {
		this.#layers.push({ bindings, values: new Map() });
	}

	set(name: string, value: unknown): void {
		const layer = this.#layers.at(-1);
		if (layer === undefined) throw new Error("literal scope has no active layer");
		layer.values.set(name, value);
	}

	isShadowed(name: string): boolean {
		return this.#layers.some((layer) => layer.bindings.has(name));
	}

	get(name: string): unknown {
		if (this.#unsafeObjects.has(name)) return undefined;
		for (let index = this.#layers.length - 1; index >= 0; index -= 1) {
			const layer = this.#layers[index];
			if (layer === undefined) continue;
			if (layer.values.has(name)) return layer.values.get(name);
			if (layer.bindings.has(name)) return undefined;
		}
		const constant = this.#moduleConstants.get(name);
		if (constant === undefined) return this.#imports?.get(name)?.();
		return constant.declStart < this.#useStart ? constant.value : undefined;
	}

	has(name: string): boolean {
		if (this.#unsafeObjects.has(name)) return false;
		for (let index = this.#layers.length - 1; index >= 0; index -= 1) {
			const layer = this.#layers[index];
			if (layer === undefined) continue;
			if (layer.values.has(name)) return true;
			if (layer.bindings.has(name)) return false;
		}
		const constant = this.#moduleConstants.get(name);
		if (constant === undefined) return this.#imports?.get(name)?.() !== undefined;
		return constant.declStart < this.#useStart;
	}

	get size(): number {
		return this.#materialize().size;
	}

	entries() {
		return this.#materialize().entries();
	}

	keys() {
		return this.#materialize().keys();
	}

	values() {
		return this.#materialize().values();
	}

	[Symbol.iterator]() {
		return this.entries();
	}

	forEach(
		callback: (value: unknown, key: string, map: ReadonlyMap<string, unknown>) => void,
		thisArg?: unknown,
	): void {
		for (const [key, value] of this) callback.call(thisArg, value, key, this);
	}

	#materialize(): Map<string, unknown> {
		const scope = new Map<string, unknown>();
		for (const [name, constant] of this.#moduleConstants) {
			if (constant.declStart < this.#useStart) scope.set(name, constant.value);
		}
		for (const layer of this.#layers) {
			for (const name of layer.bindings) scope.delete(name);
			for (const [name, value] of layer.values) scope.set(name, value);
		}
		for (const name of this.#unsafeObjects) scope.delete(name);
		return scope;
	}
}

const isFunction = (node: OxcNode): boolean =>
	node.type === NodeKind.FunctionDeclaration ||
	node.type === NodeKind.FunctionExpression ||
	node.type === NodeKind.ArrowFunctionExpression;

const nodeStart = (node: OxcNode | undefined): number =>
	typeof (node as RangedNode | undefined)?.start === "number"
		? (node as RangedNode).start!
		: Number.POSITIVE_INFINITY;

const bindingNames = (node: OxcNode | null | undefined, names: Set<string>): void => {
	if (node === null || node === undefined) return;
	switch (node.type) {
		case NodeKind.Identifier: {
			const name = (node as { name?: string }).name;
			if (name !== undefined) names.add(name);
			return;
		}
		case NodeKind.AssignmentPattern:
			bindingNames((node as { left?: OxcNode }).left, names);
			return;
		case NodeKind.ArrayPattern:
			for (const element of (node as { elements?: readonly OxcNode[] | readonly null[] })
				.elements ?? [])
				bindingNames(element, names);
			return;
		case NodeKind.ObjectPattern:
			for (const property of (node as { properties?: readonly OxcNode[] }).properties ?? []) {
				if (property.type === NodeKind.RestElement) {
					bindingNames((property as { argument?: OxcNode }).argument, names);
					continue;
				}
				if (property.type === NodeKind.Property)
					bindingNames((property as { value?: OxcNode }).value, names);
			}
			return;
		case NodeKind.RestElement:
			bindingNames((node as { argument?: OxcNode }).argument, names);
			return;
		default:
			return;
	}
};

const declarationFromStatement = (statement: OxcNode): OxcNode | undefined =>
	statement.type === NodeKind.ExportNamedDeclaration
		? ((statement as { declaration?: OxcNode | null }).declaration ?? undefined)
		: statement;

const blockScopeData = (container: OxcNode): BlockScopeData => {
	const cached = blockScopeDataCache.get(container);
	if (cached !== undefined) return cached;
	const bindings = new Set<string>();
	const declarations: VariableDeclarationNode[] = [];
	const body =
		container.type === NodeKind.SwitchStatement
			? (
					(container as { cases?: readonly { consequent?: readonly OxcNode[] }[] }).cases ?? []
				).flatMap((branch) => branch.consequent ?? [])
			: ((container as { body?: readonly OxcNode[] }).body ?? []);
	for (const statement of body) {
		const declaration = declarationFromStatement(statement);
		if (declaration?.type === NodeKind.VariableDeclaration) {
			const variableDeclaration = declaration as VariableDeclarationNode;
			declarations.push(variableDeclaration);
			for (const variable of variableDeclaration.declarations ?? [])
				bindingNames((variable as VariableDeclaratorNode).id, bindings);
			continue;
		}
		if (
			declaration?.type === NodeKind.FunctionDeclaration ||
			declaration?.type === NodeKind.ClassDeclaration
		)
			bindingNames((declaration as { id?: OxcNode }).id, bindings);
	}
	const result = { bindings, declarations };
	blockScopeDataCache.set(container, result);
	return result;
};

const collectVarBindings = (root: OxcNode, names: Set<string>): void => {
	const stack: OxcNode[] = [root];
	while (stack.length > 0) {
		const current = stack.pop()!;
		if (current !== root && isFunction(current)) continue;
		if (
			current.type === NodeKind.VariableDeclaration &&
			(current as VariableDeclarationNode).kind === VariableDeclarationKindTag.Var
		) {
			for (const variable of (current as VariableDeclarationNode).declarations ?? [])
				bindingNames((variable as VariableDeclaratorNode).id, names);
		}
		for (const [key, value] of Object.entries(current)) {
			if (key === "parent") continue;
			if (Array.isArray(value)) {
				for (const child of value)
					if (
						child !== null &&
						typeof child === "object" &&
						typeof (child as OxcNode).type === "string"
					)
						stack.push(child as OxcNode);
			} else if (
				value !== null &&
				typeof value === "object" &&
				typeof (value as OxcNode).type === "string"
			)
				stack.push(value as OxcNode);
		}
	}
};

const initializerReferences = (node: OxcNode, known: ReadonlySet<string>): Set<string> => {
	const needed = new Set<string>();
	walkKindWithParent(node, NodeKind.Identifier, (candidate, parent) => {
		const name = (candidate as { name?: string }).name;
		if (name === undefined || !known.has(name)) return;
		if (
			parent?.type === NodeKind.Property &&
			(parent as { key?: OxcNode; computed?: boolean; shorthand?: boolean }).key === candidate &&
			(parent as { computed?: boolean; shorthand?: boolean }).computed !== true &&
			(parent as { shorthand?: boolean }).shorthand !== true
		)
			return;
		needed.add(name);
	});
	return needed;
};

const collectModuleConstants = (
	program: OxcNode,
	evaluateCall: LiteralCallEvaluator,
): { constants: Map<string, ModuleConstant>; initializers: Map<string, OxcNode> } => {
	const values = new Map<string, unknown>();
	const constants = new Map<string, ModuleConstant>();
	const initializers = new Map<string, OxcNode>();
	for (const declaration of blockScopeData(program).declarations) {
		if (declaration.kind !== VariableDeclarationKindTag.Const) continue;
		for (const variable of declaration.declarations ?? []) {
			const binding = variable as VariableDeclaratorNode;
			const name =
				binding.id?.type === NodeKind.Identifier
					? (binding.id as { name?: string }).name
					: undefined;
			if (name === undefined || binding.init === undefined || binding.init === null) continue;
			const value = evalLiteral(binding.init as never, values, evaluateCall);
			if (value === undefined) continue;
			initializers.set(name, binding.init as OxcNode);
			values.set(name, value);
			constants.set(name, { value, declStart: nodeStart(variable) });
		}
	}
	return { constants, initializers };
};

const applyVariableScope = (
	scope: CssLiteralConstantScope,
	declaration: VariableDeclarationNode | undefined,
	useStart: number,
	evaluateCall: LiteralCallEvaluator,
): void => {
	if (declaration === undefined) return;
	const declarations = declaration.declarations ?? [];
	const cachedNames = declarationBindingsCache.get(declaration);
	if (cachedNames !== undefined) {
		scope.pushLayer(cachedNames);
	} else {
		const names = new Set<string>();
		for (const variable of declarations)
			bindingNames((variable as VariableDeclaratorNode).id, names);
		declarationBindingsCache.set(declaration, names);
		scope.pushLayer(names);
	}
	if (declaration.kind !== VariableDeclarationKindTag.Const) return;
	for (const variable of declarations) {
		const binding = variable as VariableDeclaratorNode;
		const name =
			binding.id?.type === NodeKind.Identifier ? (binding.id as { name?: string }).name : undefined;
		if (name === undefined || binding.init === undefined || binding.init === null) continue;
		if (nodeStart(variable) >= useStart) continue;
		const value = evalLiteral(binding.init as never, scope, evaluateCall);
		if (value !== undefined) scope.set(name, value);
	}
};

const applyBlockScope = (
	scope: CssLiteralConstantScope,
	block: OxcNode,
	useStart: number,
	evaluateCall: LiteralCallEvaluator,
): void => {
	const data = blockScopeData(block);
	scope.pushLayer(data.bindings);
	// Switch cases share a scope, but source order does not prove a case initializer ran.
	if (block.type === NodeKind.SwitchStatement) return;
	for (const declaration of data.declarations)
		applyVariableScope(scope, declaration, useStart, evaluateCall);
};

/** `root` is the outermost ancestor: a program without any `var` needs no search of the body. */
const functionScopeBindings = (
	functionNode: FunctionNode,
	root: OxcNode | undefined,
): ReadonlySet<string> => {
	const cached = functionScopeBindingsCache.get(functionNode);
	if (cached !== undefined) return cached;
	const names = new Set<string>();
	bindingNames(functionNode.id, names);
	for (const parameter of functionNode.params ?? []) bindingNames(parameter, names);
	if (functionNode.body !== null && functionNode.body !== undefined && mayDeclareVar(root))
		collectVarBindings(functionNode.body, names);
	functionScopeBindingsCache.set(functionNode, names);
	return names;
};

const applyForScope = (
	scope: CssLiteralConstantScope,
	node: OxcNode,
	useStart: number,
	evaluateCall: LiteralCallEvaluator,
): void => {
	const declaration =
		node.type === NodeKind.ForStatement
			? (node as { init?: OxcNode | null }).init
			: (node as { left?: OxcNode | null }).left;
	if (declaration?.type === NodeKind.VariableDeclaration)
		applyVariableScope(scope, declaration as VariableDeclarationNode, useStart, evaluateCall);
};

export const bindingIsShadowedInAncestors = (
	name: string,
	ancestors: readonly OxcNode[],
): boolean =>
	ancestors.some((ancestor) => {
		if (isFunction(ancestor))
			return functionScopeBindings(ancestor as FunctionNode, ancestors[0]).has(name);
		if (
			ancestor.type === NodeKind.BlockStatement ||
			ancestor.type === NodeKind.SwitchStatement ||
			ancestor.type === NodeKind.StaticBlock
		)
			return blockScopeData(ancestor).bindings.has(name);
		const names = new Set<string>();
		if (ancestor.type === NodeKind.CatchClause)
			bindingNames((ancestor as { param?: OxcNode }).param, names);
		if (
			ancestor.type === NodeKind.ForStatement ||
			ancestor.type === NodeKind.ForOfStatement ||
			ancestor.type === NodeKind.ForInStatement
		) {
			const declaration =
				(ancestor as { init?: VariableDeclarationNode; left?: VariableDeclarationNode }).init ??
				(ancestor as { left?: VariableDeclarationNode }).left;
			for (const variable of declaration?.declarations ?? [])
				bindingNames((variable as VariableDeclaratorNode).id, names);
		}
		return names.has(name);
	});

interface UnsafeObjectBindings {
	readonly styleNames: ReadonlySet<string>;
	readonly importNames: ReadonlySet<string>;
	readonly unsafe: ReadonlySet<string>;
}

const unsafeObjectBindingsCache = new WeakMap<OxcNode, UnsafeObjectBindings[]>();

const sameNames = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
	left.size === right.size && [...left].every((name) => right.has(name));

/** The transform and the extraction of one file ask the same question of the same program. */
const unsafeObjectBindings = (
	program: OxcNode,
	styleNames: ReadonlySet<string>,
	imports?: ReadonlyMap<string, () => unknown>,
): ReadonlySet<string> => {
	const importNames = new Set(imports?.keys());
	const known = unsafeObjectBindingsCache.get(program) ?? [];
	const cached = known.find(
		(entry) => sameNames(entry.styleNames, styleNames) && sameNames(entry.importNames, importNames),
	);
	if (cached !== undefined) return cached.unsafe;
	const unsafe = collectUnsafeObjectBindings(program, styleNames, importNames);
	known.push({ styleNames: new Set(styleNames), importNames, unsafe });
	unsafeObjectBindingsCache.set(program, known);
	return unsafe;
};

const collectUnsafeObjectBindings = (
	program: OxcNode,
	styleNames: ReadonlySet<string>,
	importNames: ReadonlySet<string>,
): ReadonlySet<string> => {
	const candidates = new Set(importNames);
	const unsafe = new Set<string>();
	const aliases = new Map<string, Set<string>>();
	const markUnsafe = (name: string): void => {
		if (unsafe.has(name)) return;
		unsafe.add(name);
		for (const alias of aliases.get(name) ?? []) markUnsafe(alias);
	};
	// `const alias = C` / `const alias = C.phone` shares C's values, so a write
	// through the alias must still disable folding of C. Track both directions:
	// a mutation of either binding invalidates the pair.
	const linkAlias = (alias: string, origin: string): void => {
		candidates.add(alias);
		for (const [from, to] of [
			[origin, alias],
			[alias, origin],
		] as const) {
			const linked = aliases.get(from) ?? new Set<string>();
			linked.add(to);
			aliases.set(from, linked);
		}
		// A write seen before this link still makes the other side unsafe.
		if (unsafe.has(origin)) markUnsafe(alias);
	};
	const aliasTarget = (parent: OxcNode, reference: OxcNode): string | undefined => {
		if (parent.type !== NodeKind.VariableDeclarator) return undefined;
		const declarator = parent as VariableDeclaratorNode;
		if (declarator.init !== reference || declarator.id?.type !== NodeKind.Identifier)
			return undefined;
		return (declarator.id as { name?: string }).name;
	};
	// A spread, an array element and a nested value store the object or one of
	// its members in another literal. A declarator that binds that literal
	// aliases the constant; any other destination hands it to code that can
	// mutate it.
	const storedAlias = (
		referenceParent: OxcNode,
		ancestors: readonly OxcNode[],
		parentIndex: number,
	): string | undefined => {
		let child: OxcNode = referenceParent;
		let index = parentIndex;
		while (true) {
			const outer = ancestors[index];
			index -= 1;
			if (outer === undefined) return undefined;
			if (outer.type === NodeKind.VariableDeclarator) {
				const declarator = outer as VariableDeclaratorNode;
				const id = declarator.id;
				return declarator.init === child && id?.type === NodeKind.Identifier
					? (id as { name?: string }).name
					: undefined;
			}
			if (outer.type === NodeKind.CallExpression) return undefined;
			if (
				outer.type === NodeKind.Property ||
				outer.type === NodeKind.SpreadElement ||
				outer.type === NodeKind.ObjectExpression ||
				outer.type === NodeKind.ArrayExpression ||
				// `as const` / `satisfies` / a parenthesized expression erase at
				// runtime, so the literal is still the declarator's initializer.
				outer.type === NodeKind.TSAsExpression ||
				outer.type === NodeKind.TSSatisfiesExpression ||
				outer.type === NodeKind.TSTypeAssertion ||
				outer.type === NodeKind.ParenthesizedExpression
			) {
				child = outer;
				continue;
			}
			return undefined;
		}
	};
	const unwrapExpression = (node: OxcNode | null | undefined): OxcNode | undefined => {
		let expression = node ?? undefined;
		while (
			expression?.type === NodeKind.TSAsExpression ||
			expression?.type === NodeKind.TSSatisfiesExpression ||
			expression?.type === NodeKind.TSTypeAssertion ||
			expression?.type === NodeKind.ParenthesizedExpression
		) {
			expression = (expression as { expression?: OxcNode }).expression;
		}
		return expression;
	};
	walkKindWithParent(program, NodeKind.VariableDeclarator, (node) => {
		const variable = node as VariableDeclaratorNode;
		const name =
			variable.id?.type === NodeKind.Identifier
				? (variable.id as { name?: string }).name
				: undefined;
		if (name === undefined || variable.init === undefined || variable.init === null) return;
		const initializer = unwrapExpression(variable.init);
		if (
			initializer?.type === NodeKind.ObjectExpression ||
			initializer?.type === NodeKind.ArrayExpression ||
			initializer?.type === NodeKind.Identifier ||
			initializer?.type === NodeKind.MemberExpression
		) {
			candidates.add(name);
		}
	});
	if (candidates.size === 0) return unsafe;
	const rootName = (node: OxcNode | null | undefined): string | undefined => {
		let root = unwrapExpression(node);
		while (root?.type === NodeKind.MemberExpression) {
			root = unwrapExpression((root as { object?: OxcNode }).object);
		}
		return root?.type === NodeKind.Identifier ? (root as { name?: string }).name : undefined;
	};
	const assignmentTargets = (node: OxcNode | null | undefined, targets: Set<string>): void => {
		node = unwrapExpression(node);
		if (node === undefined) return;
		if (node.type === NodeKind.Identifier) {
			const name = (node as { name?: string }).name;
			if (name !== undefined) targets.add(name);
			return;
		}
		if (node.type === NodeKind.MemberExpression) {
			const name = rootName(node);
			if (name !== undefined) targets.add(name);
			return;
		}
		if (node.type === NodeKind.AssignmentPattern) {
			assignmentTargets((node as { left?: OxcNode }).left, targets);
			return;
		}
		if (node.type === NodeKind.RestElement) {
			assignmentTargets((node as { argument?: OxcNode }).argument, targets);
			return;
		}
		if (node.type === NodeKind.ArrayPattern) {
			for (const element of (node as { elements?: readonly (OxcNode | null)[] }).elements ?? [])
				assignmentTargets(element, targets);
			return;
		}
		if (node.type === NodeKind.ObjectPattern) {
			for (const property of (node as { properties?: readonly OxcNode[] }).properties ?? []) {
				if (property.type === NodeKind.RestElement)
					assignmentTargets((property as { argument?: OxcNode }).argument, targets);
				else assignmentTargets((property as { value?: OxcNode }).value, targets);
			}
		}
	};
	walkKindWithParent(program, WRITES_AND_USES, (node, parent, ancestors) => {
		if (node.type === NodeKind.AssignmentExpression) {
			const targets = new Set<string>();
			assignmentTargets((node as { left?: OxcNode }).left, targets);
			for (const name of targets) if (candidates.has(name)) markUnsafe(name);
		}
		if (node.type === NodeKind.ForInStatement || node.type === NodeKind.ForOfStatement) {
			const left = (node as { left?: OxcNode }).left;
			if (left?.type !== NodeKind.VariableDeclaration) {
				const targets = new Set<string>();
				assignmentTargets(left, targets);
				for (const name of targets) if (candidates.has(name)) markUnsafe(name);
			}
		}
		if (
			node.type === NodeKind.UpdateExpression ||
			(node.type === NodeKind.UnaryExpression &&
				(node as { operator?: string }).operator === "delete")
		) {
			const name = rootName((node as { argument?: OxcNode }).argument);
			if (name !== undefined && candidates.has(name)) markUnsafe(name);
		}
		if (node.type !== NodeKind.Identifier || parent === undefined) return;
		const name = (node as { name?: string }).name;
		if (name === undefined || !candidates.has(name)) return;
		// A shadowed binding is another variable, so its uses prove nothing.
		if (bindingIsShadowedInAncestors(name, ancestors)) return;
		if (parent.type === NodeKind.ExportSpecifier || parent.type === NodeKind.ImportSpecifier)
			return;
		if (
			parent.type === NodeKind.VariableDeclarator &&
			(parent as VariableDeclaratorNode).id === node
		)
			return;
		if (
			parent.type === NodeKind.Property &&
			(parent as { key?: OxcNode; computed?: boolean; shorthand?: boolean }).key === node &&
			(parent as { computed?: boolean; shorthand?: boolean }).computed !== true &&
			(parent as { shorthand?: boolean }).shorthand !== true
		)
			return;
		let reference = node;
		let referenceParent = parent;
		let ancestorIndex = ancestors.length - 2;
		while (
			referenceParent.type === NodeKind.MemberExpression &&
			(referenceParent as { object?: OxcNode }).object === reference
		) {
			reference = referenceParent;
			const next = ancestors[ancestorIndex--];
			if (next === undefined) return;
			referenceParent = next;
		}
		// `obj[C]` reads C as a key; the object receives nothing.
		if (referenceParent.type === NodeKind.MemberExpression) return;
		if (referenceParent.type === NodeKind.CallExpression) {
			const callee = (referenceParent as { callee?: OxcNode }).callee;
			const carrier = rootName(callee);
			if (
				reference !== callee &&
				carrier !== undefined &&
				styleNames.has(carrier) &&
				!bindingIsShadowedInAncestors(carrier, ancestors)
			)
				return;
			// Callee or argument: unknown code can mutate what it receives.
			markUnsafe(name);
			return;
		}
		const enclosingCall = ancestors.findLast(
			(ancestor) => ancestor.type === NodeKind.CallExpression,
		);
		const enclosingCarrier = rootName((enclosingCall as { callee?: OxcNode } | undefined)?.callee);
		if (
			enclosingCarrier !== undefined &&
			styleNames.has(enclosingCarrier) &&
			!bindingIsShadowedInAncestors(enclosingCarrier, ancestors)
		)
			return;
		// Read-only uses hand the value nowhere writable; where they do hand it
		// to another binding or a call, the escape decides.
		const stored =
			referenceParent.type === NodeKind.SpreadElement ||
			referenceParent.type === NodeKind.ArrayExpression ||
			(referenceParent.type === NodeKind.Property &&
				(referenceParent as { value?: OxcNode }).value === reference);
		if (stored) {
			const alias = storedAlias(referenceParent, ancestors, ancestorIndex);
			if (alias === undefined) {
				markUnsafe(name);
				return;
			}
			linkAlias(alias, name);
			return;
		}
		const alias = aliasTarget(referenceParent, reference);
		if (alias !== undefined) {
			linkAlias(alias, name);
			return;
		}
		if (reference !== node) return;
		markUnsafe(name);
	});
	return unsafe;
};

export type CssLiteralScopeResolver = (
	node: OxcNode,
	ancestors: readonly OxcNode[],
) => CssLiteralConstantScope;

export const collectCssModuleConstants = (
	program: OxcNode,
	evaluateCall: LiteralCallEvaluator,
	styleNames: ReadonlySet<string>,
	imports?: ReadonlyMap<string, () => unknown>,
) => {
	const { constants: moduleConstants, initializers } = collectModuleConstants(
		program,
		evaluateCall,
	);
	const unsafeObjects = new Set(unsafeObjectBindings(program, styleNames, imports));
	// A const evaluated from a mutated const copied the value before the write,
	// so folding it would emit declarations the runtime object no longer has.
	if (unsafeObjects.size > 0 && initializers.size > 0) {
		const known = new Set(moduleConstants.keys());
		const dependents = new Map<string, Set<string>>();
		for (const [name, initializer] of initializers) {
			for (const dependency of initializerReferences(initializer, known)) {
				const linked = dependents.get(dependency) ?? new Set<string>();
				linked.add(name);
				dependents.set(dependency, linked);
			}
		}
		const pending = [...unsafeObjects];
		while (pending.length > 0) {
			const name = pending.pop()!;
			for (const dependent of dependents.get(name) ?? []) {
				if (unsafeObjects.has(dependent)) continue;
				unsafeObjects.add(dependent);
				pending.push(dependent);
			}
		}
	}
	for (const name of unsafeObjects) moduleConstants.delete(name);
	return { moduleConstants, unsafeObjects };
};

export const createCssLiteralScopeResolver = (
	program: OxcNode,
	evaluateCall: LiteralCallEvaluator,
	styleNames: ReadonlySet<string> = new Set(),
	imports?: ReadonlyMap<string, () => unknown>,
): CssLiteralScopeResolver => {
	const { moduleConstants, unsafeObjects } = collectCssModuleConstants(
		program,
		evaluateCall,
		styleNames,
		imports,
	);
	return (node, ancestors) => {
		const useStart = nodeStart(node);
		const scope = new CssLiteralConstantScope(moduleConstants, useStart, unsafeObjects, imports);
		for (const ancestor of ancestors) {
			if (isFunction(ancestor)) {
				scope.pushLayer(functionScopeBindings(ancestor as FunctionNode, ancestors[0]));
				continue;
			}
			if (
				ancestor.type === NodeKind.BlockStatement ||
				ancestor.type === NodeKind.SwitchStatement ||
				ancestor.type === NodeKind.StaticBlock
			) {
				applyBlockScope(scope, ancestor, useStart, evaluateCall);
				continue;
			}
			if (ancestor.type === NodeKind.CatchClause) {
				const names = new Set<string>();
				bindingNames((ancestor as { param?: OxcNode | null }).param, names);
				scope.pushLayer(names);
				continue;
			}
			if (
				ancestor.type === NodeKind.ForStatement ||
				ancestor.type === NodeKind.ForInStatement ||
				ancestor.type === NodeKind.ForOfStatement
			)
				applyForScope(scope, ancestor, useStart, evaluateCall);
		}
		return scope;
	};
};
