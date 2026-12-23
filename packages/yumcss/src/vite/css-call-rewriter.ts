import { toOxcNode } from "../oxc-node.ts";
import { createGeneratedCss } from "../css/create-css.ts";
import { cssPropertyFromKey, isEmptyCondition } from "../backends/css.ts";
import { isLiteralKeyframeBody } from "../css/keyframes.ts";
import { isUnitlessCssProperty } from "../css/value-normalization.ts";
import { createTokenVariableName } from "../css/token-variable-names.ts";
import { createVarCompiler } from "../css/var-compiler.ts";
import { tokenNameAliases } from "../lib/token-path.ts";
import { resolveDesignStyle } from "../design/resolve.ts";
import {
	evalLiteral,
	type LiteralCallEvaluator,
	type OxcNode,
	walk,
	walkWithParent,
} from "../tw/literal.ts";
import type { ClassNameStrategy } from "../css/class-name-strategy.ts";
import type { CssCallRewriter, CssPreset, InlineCssResult } from "./css-extraction-contracts.ts";
import { SOURCE_SCANNER_SERVICE } from "../source-scanner.ts";
import type { StyleObject, TokenVariableNames } from "../types/typings.ts";
import { NodeKind } from "../ast-node-kind.ts";
import { createFirstThatWorksEvaluator } from "./css-first-that-works.ts";
import { findFirstThatWorksBindings } from "./css-source-scanner.ts";
import { applySourceEdits } from "./source-edits.ts";
import {
	findCssFactoryBindings,
	findCssFactoryBindingsInProgram,
	mayContainCssFactoryImport,
} from "./css-factory-source.ts";
import { createCssLiteralScopeResolver, type CssLiteralImports } from "./css-literal-scope.ts";
import { findStaticCssHelperCallSites } from "./css-helper-call-sites.ts";
import {
	analyzeCssInlineArguments,
	canonicalStyleKey,
	CSS_INLINE_UNKNOWN,
	findCssFallbackValueNames,
	type CssInlineEntry,
} from "./css-inline-analysis.ts";
import { hasDuplicateCssObjectKeys } from "./css-inline-shape.ts";

/** Static rewrite port; unsupported or dynamic calls remain untouched. */
interface CallNode extends OxcNode {
	start: number;
	end: number;
	callee: OxcNode | null;
	arguments: unknown[];
}

export interface StaticCssCallRewriterOptions {
	readonly imports?: CssLiteralImports;
	readonly unresolved?: (start: number) => void;
	readonly transformDynamicClassName?: boolean;
	/** Namespace used by generated `css.vars()` carriers. */
	readonly namespace?: string;
	/** Token variable spelling used by generated dynamic carriers. */
	readonly tokenVariableNames?: TokenVariableNames;
}

interface RangedNode extends OxcNode {
	readonly start: number;
	readonly end: number;
}

interface ClassNameHost {
	readonly attribute: RangedNode;
}

interface DirectVarDescriptor {
	readonly sourceName: string;
	readonly className: string;
	readonly customProperty: string;
	readonly requiresUnit: boolean;
	readonly tokenMap: Readonly<Record<string, string>> | undefined;
	readonly tokenMapName: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const tokenMapForProperty = (
	preset: CssPreset,
	property: string,
	tokenVariableNames: TokenVariableNames | undefined,
): Readonly<Record<string, string>> | undefined => {
	const properties = preset.properties;
	const propertyConfig = Object.entries(properties).find(([name]) => name === property)?.[1];
	if (!isRecord(propertyConfig)) return undefined;
	const map: Record<string, string> = {};
	const group = propertyConfig.$tokens;
	if (typeof group === "string") {
		const values = preset.tokens?.[group];
		if (!isRecord(values)) return undefined;
		const tokenVariableName = createTokenVariableName(preset, false, tokenVariableNames);
		for (const name of Object.keys(values)) {
			if (values[name] === undefined) continue;
			const resolved = `var(--${tokenVariableName(group, name)})`;
			for (const alias of tokenNameAliases(name)) map[alias] = resolved;
		}
	} else {
		for (const [name, value] of Object.entries(propertyConfig)) {
			if (name === "$strict" || name === "$tokens" || typeof value !== "string") continue;
			for (const alias of tokenNameAliases(name)) map[alias] = value;
		}
	}
	return Object.keys(map).length > 0 ? map : undefined;
};

const directVarDescriptor = (
	varCompiler: ReturnType<typeof createVarCompiler>,
	preset: CssPreset,
	property: string,
	tokenVariableNames: TokenVariableNames | undefined,
	resolveTokens: boolean,
): DirectVarDescriptor | undefined => {
	const encoded = varCompiler.encode({ [property]: "x" });
	const atom = encoded.atoms[0];
	const customProperty = Object.keys(encoded.style)[0];
	if (atom === undefined || customProperty === undefined) return undefined;
	const cssProperty = cssPropertyFromKey(property, preset.conditions);
	if (cssProperty === "colorPalette") return undefined;
	return {
		sourceName: property,
		className: atom.cls,
		customProperty,
		requiresUnit: !isUnitlessCssProperty(cssProperty),
		tokenMap: resolveTokens
			? tokenMapForProperty(preset, cssProperty, tokenVariableNames)
			: undefined,
		tokenMapName: undefined,
	};
};

const addModuleDeclarationsAfterDirectives = (source: string, declarations: string): string => {
	const lines = source.split("\n");
	let directiveEnd = -1;
	let insertAt = -1;
	let sawDirective = false;
	for (let index = 0; index < lines.length; index++) {
		const trimmed = lines[index]!.trim();
		if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("/*")) {
			if (sawDirective) insertAt = index + 1;
			continue;
		}
		if (/^(['"]).*\1\s*;?$/u.test(trimmed)) {
			sawDirective = true;
			directiveEnd = index;
			insertAt = index + 1;
			continue;
		}
		break;
	}
	if (directiveEnd === -1) return `${declarations}\n${source}`;
	lines.splice(insertAt, 0, declarations);
	return lines.join("\n");
};

export class StaticCssCallRewriter implements CssCallRewriter {
	private readonly preset: CssPreset;
	private readonly options: StaticCssCallRewriterOptions;
	private readonly className: ClassNameStrategy | undefined;
	private readonly transformDynamicClassName: boolean;
	private readonly namespace: string | undefined;
	private readonly tokenVariableNames: TokenVariableNames | undefined;
	/** Var toggle keys introduced by carriers this rewriter emitted. */
	private readonly varKeys = new Set<string>();

	constructor(
		preset: CssPreset,
		className?: ClassNameStrategy,
		options: StaticCssCallRewriterOptions = {},
	) {
		this.preset = preset;
		this.options = options;
		this.className = className;
		this.transformDynamicClassName =
			options.transformDynamicClassName === true &&
			(className === undefined || className.sheetBacked === true);
		this.namespace = options.namespace;
		this.tokenVariableNames = options.tokenVariableNames;
	}

	inline(code: string, id: string, names: ReadonlySet<string>): InlineCssResult {
		this.varKeys.clear();
		if (names.size === 0) return { code, inlined: 0, varKeys: [] };
		const engine = createGeneratedCss<StyleObject>(this.preset, {
			conditions: this.preset.conditions,
			className: this.className,
			namespace: this.namespace,
		});
		const conditionNames = Object.keys(this.preset.conditions);
		const varCompiler = createVarCompiler(
			conditionNames,
			conditionNames.filter((name) => isEmptyCondition(name, this.preset.conditions)),
			this.namespace,
		);
		const parsed = SOURCE_SCANNER_SERVICE.parse({
			file: id,
			source: code,
			language: SOURCE_SCANNER_SERVICE.languageForFile(id),
		}).program;
		const unsafeFactoryNames = new Set(
			findCssFactoryBindings(code, id)
				.filter(({ source }) => source.replace(/\.[cm]?[jt]sx?$/u, "").endsWith("/unsafe/css"))
				.map(({ local }) => local),
		);
		const unsafeCssNames = new Set(unsafeFactoryNames);
		walk(toOxcNode(parsed), (node) => {
			if (node.type !== NodeKind.VariableDeclarator) return;
			const declarator = node as {
				id?: { name?: string };
				init?: OxcNode | null;
			};
			if (declarator.id?.name === undefined || declarator.init?.type !== NodeKind.CallExpression)
				return;
			const callee = (declarator.init as { callee?: OxcNode | null }).callee;
			if (
				callee?.type === NodeKind.Identifier &&
				unsafeFactoryNames.has((callee as { name?: string }).name ?? "")
			)
				unsafeCssNames.add(declarator.id.name);
		});
		const firstThatWorksNames = findFirstThatWorksBindings(toOxcNode(parsed));
		const evaluateCall = createFirstThatWorksEvaluator(firstThatWorksNames);
		const resolveLiteralScope = createCssLiteralScopeResolver(
			toOxcNode(parsed),
			evaluateCall,
			names,
			this.options.imports?.(id, toOxcNode(parsed)),
		);
		const firstThatWorksValueNames = findCssFallbackValueNames(
			toOxcNode(parsed),
			firstThatWorksNames,
		);
		const staticHelperCalls = new Map(
			findStaticCssHelperCallSites(toOxcNode(parsed), names, resolveLiteralScope, evaluateCall).map(
				(site) => [site.start, site],
			),
		);
		const usedIdentifiers = new Set<string>();
		walk(toOxcNode(parsed), (node) => {
			if (node.type !== NodeKind.Identifier) return;
			const name = (node as { name?: string }).name;
			if (name !== undefined) usedIdentifiers.add(name);
		});
		const directTokenMaps = new Map<string, string>();
		const registerDirectTokenMap = (map: Readonly<Record<string, string>>): string => {
			const serialized = JSON.stringify(map);
			const existing = directTokenMaps.get(serialized);
			if (existing !== undefined) return existing;
			let index = directTokenMaps.size;
			let name = `__yumcss_direct_token_map_${index}`;
			while (usedIdentifiers.has(name)) {
				index += 1;
				name = `__yumcss_direct_token_map_${index}`;
			}
			usedIdentifiers.add(name);
			directTokenMaps.set(serialized, name);
			return name;
		};
		const compileStaticArguments = (
			entrySets: readonly (readonly CssInlineEntry[])[],
		): string | null => {
			const styles: StyleObject[] = [];
			for (const entries of entrySets) {
				const literal: Record<string, unknown> = {};
				for (const entry of entries) literal[entry.key] = entry.value;
				try {
					styles.push(resolveDesignStyle(literal, this.preset.tokens));
				} catch {
					return null;
				}
			}
			try {
				return engine.class(...styles);
			} catch {
				return null;
			}
		};
		const edits: Array<{ start: number; end: number; text: string }> = [];
		const consumedCallStarts = new Set<number>();
		walkWithParent(parsed, (node, parent, ancestors) => {
			if (node.type !== NodeKind.CallExpression) return;
			const call = node as CallNode;
			const binding =
				call.callee?.type === NodeKind.Identifier
					? (call.callee as { name?: string }).name
					: (call.callee as { object?: { name?: string } })?.object?.name;
			const helperCall = staticHelperCalls.get(call.start);
			// Every rewrite below needs a style binding or a static helper: most calls have neither.
			if (helperCall === undefined && (binding === undefined || !names.has(binding))) return;
			const literalConstants = resolveLiteralScope(call, ancestors);
			if (binding !== undefined && literalConstants.isShadowed(binding)) return;
			if (consumedCallStarts.has(call.start)) return;
			if (helperCall !== undefined && helperCall.end === call.end) {
				try {
					const style = resolveDesignStyle(helperCall.style, this.preset.tokens);
					edits.push({
						start: call.start,
						end: call.end,
						text: JSON.stringify(engine.class(style)),
					});
				} catch {
					// An unsupported style remains a call to its original helper.
				}
				return;
			}
			const evaluateCssLiteral = (value: Parameters<LiteralCallEvaluator>[0] | undefined) =>
				evalLiteral(value, literalConstants, evaluateCall);
			const callee = call.callee;
			const memberCallee =
				callee?.type === NodeKind.MemberExpression
					? (callee as {
							object?: { type?: string; name?: string } | null;
							property?: { name?: string } | null;
						})
					: undefined;
			if (
				memberCallee?.property?.name === "props" &&
				memberCallee.object?.type === NodeKind.Identifier &&
				names.has(memberCallee.object.name ?? "")
			) {
				const carrierName = memberCallee.object.name!;
				const varsCall = call.arguments[0] as CallNode | undefined;
				const varsCallee = varsCall?.callee;
				const varsMember =
					varsCallee?.type === NodeKind.MemberExpression
						? (varsCallee as {
								object?: { type?: string; name?: string } | null;
								property?: { name?: string } | null;
							})
						: undefined;
				const extraClassNames = call.arguments
					.slice(1)
					.map((argument) => evaluateCssLiteral(argument as never));
				if (
					varsCall !== undefined &&
					varsCall.type === NodeKind.CallExpression &&
					varsMember?.object?.type === NodeKind.Identifier &&
					varsMember.object.name === carrierName &&
					varsMember.property?.name === "vars" &&
					extraClassNames.every(
						(value): value is string => typeof value === "string" && value.length > 0,
					)
				) {
					const carrier = dynamicHostCarrier(
						code,
						varsCall,
						compileStaticArguments,
						literalConstants,
						evaluateCall,
						firstThatWorksNames,
						firstThatWorksValueNames,
						varCompiler,
						this.preset,
						this.tokenVariableNames,
						registerDirectTokenMap,
						!unsafeCssNames.has(carrierName),
						true,
						extraClassNames.join(" "),
					);
					if (carrier !== undefined) {
						edits.push({ start: call.start, end: call.end, text: carrier.text });
						for (const key of carrier.varKeys) this.varKeys.add(key);
						return;
					}
				}
				const staticCssCall = call.arguments[0] as CallNode | undefined;
				if (
					call.arguments.length === 1 &&
					staticCssCall?.type === NodeKind.CallExpression &&
					staticCssCall.callee?.type === NodeKind.Identifier &&
					(staticCssCall.callee as { name?: string }).name === carrierName
				) {
					const styles: StyleObject[] = [];
					let staticComposition = true;
					for (const argument of staticCssCall.arguments) {
						const literal = evaluateCssLiteral(argument as never);
						if (!isRecord(literal)) {
							staticComposition = false;
							break;
						}
						try {
							styles.push(resolveDesignStyle(literal, this.preset.tokens));
						} catch {
							staticComposition = false;
							break;
						}
					}
					if (staticComposition) {
						try {
							const className = engine.class(...styles);
							edits.push({
								start: call.start,
								end: call.end,
								text: `{style:undefined,className:${className ? JSON.stringify(className) : "undefined"}}`,
							});
							walk(call, (nested) => {
								if (nested.type === NodeKind.CallExpression && nested.start !== call.start)
									consumedCallStarts.add((nested as CallNode).start);
							});
							return;
						} catch {}
					}
				}
			}
			if (
				memberCallee?.property?.name === "keyframes" &&
				memberCallee.object?.type === NodeKind.Identifier &&
				names.has(memberCallee.object.name ?? "")
			) {
				// The body does not ship: the whole call folds to the name the
				// sheet emits, so a keyframes-only module drops the factory too.
				const body = evaluateCssLiteral(call.arguments[0] as never);
				if (!isLiteralKeyframeBody(body)) return;
				edits.push({
					start: call.start,
					end: call.end,
					text: JSON.stringify(engine.keyframes(body)),
				});
				return;
			}
			let kind: "map" | "class" | "group" | undefined;
			let carrierName: string | undefined;
			if (
				callee?.type === NodeKind.Identifier &&
				names.has((callee as { name?: string }).name ?? "")
			) {
				kind = "map";
				carrierName = (callee as { name?: string }).name;
			} else if (callee?.type === NodeKind.MemberExpression) {
				const object = (callee as { object?: OxcNode | null }).object;
				const member = (callee as { property?: { name?: string } | null }).property?.name;
				if (
					object?.type === NodeKind.Identifier &&
					names.has((object as { name?: string }).name ?? "") &&
					(member === "class" || member === "group")
				) {
					kind = member as "class" | "group";
					carrierName = (object as { name?: string }).name;
				}
			}
			if (kind === undefined || call.arguments.length === 0) return;
			const classNameHost = kind === "class" ? directClassNameHost(parent, ancestors) : undefined;
			if (classNameHost !== undefined && this.transformDynamicClassName) {
				const carrier = dynamicHostCarrier(
					code,
					call,
					compileStaticArguments,
					literalConstants,
					evaluateCall,
					firstThatWorksNames,
					firstThatWorksValueNames,
					varCompiler,
					this.preset,
					this.tokenVariableNames,
					registerDirectTokenMap,
					!unsafeCssNames.has(carrierName!),
				);
				if (carrier !== undefined) {
					edits.push({
						start: classNameHost.attribute.start!,
						end: classNameHost.attribute.end!,
						text: `{...${carrier.text}}`,
					});
					for (const key of carrier.varKeys) this.varKeys.add(key);
					return;
				}
			}
			if (
				kind === "class" &&
				carrierName !== undefined &&
				(classNameHost === undefined || this.transformDynamicClassName)
			) {
				const classString = dynamicClassString(
					code,
					call,
					carrierName,
					compileStaticArguments,
					literalConstants,
					evaluateCall,
					firstThatWorksNames,
					firstThatWorksValueNames,
					this.preset,
				);
				if (classString !== undefined) {
					edits.push({ start: call.start, end: call.end, text: classString });
					return;
				}
			}
			const objectArguments = call.arguments.filter(
				(argument) => (argument as { type?: string } | null)?.type === NodeKind.ObjectExpression,
			);
			if (
				kind !== "group" &&
				objectArguments.length > 0 &&
				objectArguments.length === call.arguments.length &&
				call.arguments.some((argument) => evaluateCssLiteral(argument as never) === undefined)
			) {
				// The carrier's host-prop result shape ({style, className}) is
				// only equivalent to the css() call result when spread onto a
				// JSX host. Plain code positions keep the runtime fallback.
				// The carrier keeps static declarations on the class lane, so
				// vars atoms never collide with stylesheet rules for the same keys.
				const isJsxPosition = parent?.type === NodeKind.JSXSpreadAttribute;
				if (isJsxPosition && carrierName !== undefined) {
					const carrier = dynamicHostCarrier(
						code,
						call,
						compileStaticArguments,
						literalConstants,
						evaluateCall,
						firstThatWorksNames,
						firstThatWorksValueNames,
						varCompiler,
						this.preset,
						this.tokenVariableNames,
						registerDirectTokenMap,
						!unsafeCssNames.has(carrierName),
					);
					if (carrier !== undefined) {
						edits.push({ start: call.start, end: call.end, text: carrier.text });
						for (const key of carrier.varKeys) this.varKeys.add(key);
						return;
					}
					if (
						call.arguments.some((argument) =>
							containsFirstThatWorksValue(
								argument as OxcNode,
								firstThatWorksNames,
								firstThatWorksValueNames,
							),
						)
					)
						return;
					if (!call.arguments.some((argument) => hasTopLevelLiteralProperty(argument as OxcNode)))
						return;
					// Preserve the existing conservative rewrite when the static/dynamic
					// partition is ambiguous or cannot be compiled independently.
					const ranges = call.arguments.map(
						(argument) => argument as { start?: number; end?: number },
					);
					const fallback = `${carrierName}.props(${carrierName}.vars(${ranges
						.map((range) => code.slice(range.start!, range.end!))
						.join(", ")}))`;
					edits.push({ start: call.start, end: call.end, text: fallback });
					for (const argument of call.arguments)
						collectFlatVarKeys(argument as OxcNode, "", this.varKeys);
				}
			}
			if (kind === "group") {
				const group = literalGroup(call.arguments[0], literalConstants, evaluateCall);
				if (group === undefined) return;
				try {
					edits.push({
						start: call.start,
						end: call.end,
						text: JSON.stringify(engine.group(group)),
					});
				} catch {
					/* dynamic/unrepresentable groups stay on the runtime path */
				}
				return;
			}
			const styles = call.arguments.flatMap((argument) => {
				const literal = evaluateCssLiteral(argument as never);
				return typeof literal === "object" && literal !== null
					? [resolveDesignStyle(literal as Record<string, unknown>, this.preset.tokens)]
					: [];
			});
			// Only fold when every argument is provably literal; a partially
			// literal multi-arg call must not silently drop dynamic arguments
			// (those take the vars-carrier path above or stay on the runtime).
			if (styles.length === 0 || styles.length !== call.arguments.length) {
				if (
					kind === "class" &&
					call.arguments.some(
						(arg) =>
							(arg as OxcNode).type === NodeKind.Identifier &&
							evaluateCssLiteral(arg as never) === undefined,
					)
				)
					this.options.unresolved?.(call.start);
				return;
			}
			try {
				const compiled = kind === "class" ? engine.class(...styles) : engine(...styles);
				edits.push({ start: call.start, end: call.end, text: JSON.stringify(compiled) });
			} catch {
				/* dynamic/unrepresentable calls stay on the runtime path */
			}
		});
		let output = applySourceEdits(code, edits);
		if (directTokenMaps.size > 0) {
			const declarations = [...directTokenMaps.entries()]
				.map(([serialized, name]) => `const ${name} = ${serialized};`)
				.join("\n");
			output = addModuleDeclarationsAfterDirectives(output, declarations);
		}

		output = markCssFactoryCallsPure(output, id);
		return { code: output, inlined: edits.length, varKeys: [...this.varKeys] };
	}
}

/**
 * Find the narrow JSX host shape supported by the opt-in dynamic-class pass.
 * `css.props()` returns both `className` and `style`, so an existing style or
 * spread prop could change precedence in ways this source rewrite cannot
 * prove equivalent.
 */
const directClassNameHost = (
	parent: OxcNode | undefined,
	ancestors: readonly OxcNode[],
): ClassNameHost | undefined => {
	if (parent?.type !== NodeKind.JSXExpressionContainer) return undefined;
	const attribute = ancestors.at(-2) as (OxcNode & { value?: OxcNode | null }) | undefined;
	const openingElement = ancestors.at(-3) as
		| (OxcNode & { attributes?: readonly OxcNode[] })
		| undefined;
	if (
		attribute?.type !== NodeKind.JSXAttribute ||
		attribute.value !== parent ||
		(attribute.name as { name?: string } | undefined)?.name !== "className" ||
		openingElement?.type !== NodeKind.JSXOpeningElement
	)
		return undefined;
	if (
		(openingElement.attributes ?? []).some((candidate) => {
			if (candidate === attribute) return false;
			if (candidate.type === NodeKind.JSXSpreadAttribute) return true;
			return (
				candidate.type === NodeKind.JSXAttribute &&
				(candidate as { name?: { name?: string } }).name?.name === "style"
			);
		})
	)
		return undefined;
	return {
		attribute: attribute as RangedNode,
	};
};

const containsFirstThatWorksValue = (
	node: OxcNode,
	callNames: ReadonlySet<string>,
	valueNames: ReadonlySet<string>,
): boolean => {
	let found = false;
	walk(node, (candidate) => {
		if (candidate.type === NodeKind.Identifier) {
			const name = (candidate as { name?: string }).name;
			if (name !== undefined && valueNames.has(name)) found = true;
			return;
		}
		if (candidate.type !== NodeKind.CallExpression) return;
		const callee = (candidate as { callee?: OxcNode | null }).callee;
		if (
			callee?.type === NodeKind.Identifier &&
			callNames.has((callee as { name?: string }).name ?? "")
		)
			found = true;
	});
	return found;
};

const renderDirectCarrier = (
	code: string,
	evaluationEntries: readonly CssInlineEntry[],
	descriptors: readonly DirectVarDescriptor[],
	staticClasses: readonly string[],
): string => {
	const sortedDescriptors = descriptors.toSorted((left, right) =>
		left.sourceName.localeCompare(right.sourceName),
	);
	const lines = [
		"((values) => {",
		"\tconst classNames = [];",
		"\tconst style = {};",
		"\tlet hasStyle = false;",
	];
	for (const [index, descriptor] of sortedDescriptors.entries()) {
		const valueName = `value${index}`;
		lines.push(`\tconst ${valueName} = values[${JSON.stringify(descriptor.sourceName)}];`);
		const resolved =
			descriptor.tokenMapName === undefined
				? valueName
				: `typeof ${descriptor.tokenMapName}[String(${valueName})] === "string" ? ${descriptor.tokenMapName}[String(${valueName})] : ${valueName}`;
		const resolvedName = `resolved${index}`;
		const normalized = `String(${resolvedName})`;
		const safe = `typeof ${valueName} === "string" ? ${valueName}.length > 0 && !${valueName}.includes("\\u0000") : Number.isFinite(${valueName})`;
		lines.push(`\tif (${safe}) {`);
		lines.push(`\t\tconst ${resolvedName} = ${resolved};`);
		if (descriptor.requiresUnit) {
			lines.push(
				`\t\tif (typeof ${resolvedName} === "number" && ${resolvedName} !== 0) throw new Error("yumcss: dynamic length requires an explicit CSS unit or a preset token.");`,
			);
		}
		lines.push(`\t\tclassNames.push(${JSON.stringify(descriptor.className)});`);
		lines.push(`\t\tstyle[${JSON.stringify(descriptor.customProperty)}] = ${normalized};`);
		lines.push("\t\thasStyle = true;");
		lines.push("\t}");
	}
	for (const staticClass of staticClasses)
		if (staticClass !== "") lines.push(`\tclassNames.push(${JSON.stringify(staticClass)});`);
	lines.push(
		'\treturn { className: classNames.length > 0 ? classNames.join(" ") : undefined, style: hasStyle ? style : undefined };',
	);
	const values = evaluationEntries
		.map((entry) => {
			const valueNode = entry.valueNode as { start?: number; end?: number } | undefined;
			if (valueNode?.start === undefined || valueNode.end === undefined) return undefined;
			return `${JSON.stringify(entry.key)}: ${code.slice(valueNode.start, valueNode.end)}`;
		})
		.filter((entry): entry is string => entry !== undefined);
	lines.push("})({", `\t${values.join(",\n\t")}`, "})");
	return lines.join("\n");
};

/** Flattened var-toggle key path (condition segments first), same shape the scanner reports. */
const collectFlatVarKeys = (node: OxcNode | undefined, prefix: string, out: Set<string>): void => {
	if (node?.type !== NodeKind.ObjectExpression) return;
	for (const property of (node as { properties?: unknown[] }).properties ?? []) {
		const entry = property as {
			type?: string;
			key?: { name?: string; value?: string };
			value?: OxcNode;
		};
		if (entry?.type === NodeKind.SpreadElement) continue;
		const key = entry?.key?.name ?? (entry?.key as { value?: string } | undefined)?.value;
		if (typeof key !== "string") continue;
		if (key === "$raw") {
			collectFlatVarKeys(entry.value, prefix, out);
			continue;
		}
		const full = prefix === "" ? key : `${prefix}__${key}`;
		if (entry.value?.type === NodeKind.ObjectExpression) collectFlatVarKeys(entry.value, full, out);
		else out.add(full);
	}
};

/**
 * Build the smallest host carrier for a JSX binding. Dynamic declarations are
 * lowered directly when their flat scalar semantics are known; unsupported
 * shapes return `undefined` so the caller keeps the runtime carrier.
 */
const dynamicHostCarrier = (
	code: string,
	call: CallNode,
	compileStatic: (entrySets: readonly (readonly CssInlineEntry[])[]) => string | null,
	literalConstants: ReadonlyMap<string, unknown>,
	evaluateCall: LiteralCallEvaluator,
	firstThatWorksNames: ReadonlySet<string>,
	firstThatWorksValueNames: ReadonlySet<string>,
	varCompiler: ReturnType<typeof createVarCompiler>,
	preset: CssPreset,
	tokenVariableNames: TokenVariableNames | undefined,
	registerTokenMap: (map: Readonly<Record<string, string>>) => string,
	resolveTokens: boolean,
	allPropertiesDynamic = false,
	additionalStaticClass: string | undefined = undefined,
): { readonly text: string; readonly varKeys: readonly string[] } | undefined => {
	const analysis = analyzeCssInlineArguments(call.arguments, {
		evaluateStatic: (node) => {
			const value = evalLiteral(node as never, literalConstants, evaluateCall);
			return value === undefined ? CSS_INLINE_UNKNOWN : value;
		},
		canonicalizeKey: (key) => canonicalStyleKey(key, preset.conditions),
		forceDynamic: allPropertiesDynamic,
		isDynamicFallback: (node) =>
			containsFirstThatWorksValue(node as OxcNode, firstThatWorksNames, firstThatWorksValueNames),
	});
	if (analysis.residuals.length > 0 || analysis.dynamicWinners.length === 0) return undefined;
	const staticPropertySets = analysis.arguments
		.map(({ staticWinners }) => staticWinners)
		.filter((entries) => entries.length > 0);
	const staticClass =
		staticPropertySets.length === 0 ? undefined : compileStatic(staticPropertySets);
	if (staticPropertySets.length > 0 && staticClass === null) return undefined;
	const dynamicNames = new Set(analysis.dynamicWinners.map((entry) => entry.key));
	const descriptors = [...dynamicNames].flatMap((property) => {
		const descriptor = directVarDescriptor(
			varCompiler,
			preset,
			property,
			tokenVariableNames,
			resolveTokens,
		);
		if (descriptor === undefined) return [];
		return [
			descriptor.tokenMap === undefined
				? descriptor
				: { ...descriptor, tokenMapName: registerTokenMap(descriptor.tokenMap) },
		];
	});
	if (descriptors.length !== dynamicNames.size) return undefined;
	const staticClasses: string[] = [];
	if (staticClass !== null && staticClass !== undefined) staticClasses.push(staticClass);
	if (additionalStaticClass !== undefined) staticClasses.push(additionalStaticClass);
	return {
		text: renderDirectCarrier(code, analysis.evaluationEntries, descriptors, staticClasses),
		varKeys: [...dynamicNames],
	};
};

const renderDynamicStyleObject = (
	code: string,
	entries: readonly CssInlineEntry[],
): string | undefined => {
	type ExpressionNode = {
		readonly children: Map<string, ExpressionNode>;
		expression: string | undefined;
	};
	const root: ExpressionNode = { children: new Map(), expression: undefined };
	for (const entry of entries) {
		const valueNode = entry.valueNode as { start?: number; end?: number } | undefined;
		const path = entry.key.split("__");
		if (path.length === 0 || valueNode?.start === undefined || valueNode.end === undefined)
			return undefined;
		let current = root;
		for (const part of path) {
			if (current.expression !== undefined) return undefined;
			let child = current.children.get(part);
			if (child === undefined) {
				child = { children: new Map(), expression: undefined };
				current.children.set(part, child);
			}
			current = child;
		}
		if (current.expression !== undefined || current.children.size > 0) return undefined;
		current.expression = code.slice(valueNode.start, valueNode.end);
	}
	const render = (node: ExpressionNode): string => {
		if (node.expression !== undefined) return node.expression;
		return `{${[...node.children]
			.map(([key, child]) => `${JSON.stringify(key)}: ${render(child)}`)
			.join(", ")}}`;
	};
	return render(root);
};

const dynamicClassString = (
	code: string,
	call: CallNode,
	carrierName: string,
	compileStatic: (entrySets: readonly (readonly CssInlineEntry[])[]) => string | null,
	literalConstants: ReadonlyMap<string, unknown>,
	evaluateCall: LiteralCallEvaluator,
	firstThatWorksNames: ReadonlySet<string>,
	firstThatWorksValueNames: ReadonlySet<string>,
	preset: CssPreset,
): string | undefined => {
	if (call.arguments.length !== 1) return undefined;
	const argument = call.arguments[0] as OxcNode;
	const analysis = analyzeCssInlineArguments(call.arguments, {
		evaluateStatic: (node) => {
			const value = evalLiteral(node as never, literalConstants, evaluateCall);
			return value === undefined ? CSS_INLINE_UNKNOWN : value;
		},
		canonicalizeKey: (key) => canonicalStyleKey(key, preset.conditions),
		isDynamicFallback: (node) =>
			containsFirstThatWorksValue(node as OxcNode, firstThatWorksNames, firstThatWorksValueNames),
	});
	if (
		analysis.residuals.length > 0 ||
		analysis.staticWinners.length === 0 ||
		analysis.dynamicWinners.length === 0 ||
		hasDuplicateCssObjectKeys(argument) ||
		new Set(analysis.entries.map((entry) => entry.key)).size !== analysis.entries.length
	)
		return undefined;
	const staticClass = compileStatic([analysis.staticWinners]);
	if (staticClass === null || staticClass.length === 0) return undefined;
	const dynamicStyle = renderDynamicStyleObject(code, analysis.dynamicWinners);
	if (dynamicStyle === undefined) return undefined;
	return `([${JSON.stringify(staticClass)}, ${carrierName}.class(${dynamicStyle})].filter(Boolean).join(" "))`;
};

const hasTopLevelLiteralProperty = (node: OxcNode): boolean =>
	((node as { properties?: unknown[] }).properties ?? []).some((property) => {
		const entry = property as {
			type?: string;
			value?: { type?: string };
		};
		return entry.type === NodeKind.Property && entry.value?.type === NodeKind.Literal;
	});

const literalGroup = (
	argument: unknown,
	literalConstants: ReadonlyMap<string, unknown>,
	evaluateCall: LiteralCallEvaluator,
): Record<string, StyleObject> | undefined => {
	const value = evalLiteral(argument as never, literalConstants, evaluateCall);
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const entries = Object.entries(value).filter(
		(entry): entry is [string, object] => typeof entry[1] === "object" && entry[1] !== null,
	);
	return entries.length === Object.keys(value).length
		? (Object.fromEntries(entries) as Record<string, StyleObject>)
		: undefined;
};

export const markCssFactoryCallsPure = (code: string, id: string): string => {
	if (!SOURCE_SCANNER_SERVICE.isScriptFile(id) || !mayContainCssFactoryImport(code)) return code;
	const program = toOxcNode(
		SOURCE_SCANNER_SERVICE.parse({
			file: id,
			source: code,
			language: SOURCE_SCANNER_SERVICE.languageForFile(id),
		}).program,
	);
	const bindings = findCssFactoryBindingsInProgram(program);
	if (bindings.length === 0) return code;
	const factoryNames = new Set(bindings.map((binding) => binding.local));
	const starts: number[] = [];
	walk(program, (node) => {
		if (node.type !== NodeKind.CallExpression) return;
		const call = node as {
			start?: number;
			callee?: { type?: string; name?: string };
		};
		if (
			call.start === undefined ||
			call.callee?.type !== NodeKind.Identifier ||
			!factoryNames.has(call.callee.name ?? "")
		)
			return;
		const prefix = code.slice(Math.max(0, call.start - 32), call.start);
		if (prefix.includes("@__PURE__")) return;
		starts.push(call.start);
	});
	return applySourceEdits(
		code,
		starts.map((start) => ({ start, end: start, text: "/* @__PURE__ */ " })),
	);
};
