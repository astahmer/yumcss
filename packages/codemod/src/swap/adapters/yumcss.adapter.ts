import {
	SemanticConditionKindTag,
	inferSemanticConditionKind,
	StyleProgramResidualKindTag,
	StyleRuleKindTag,
	StyleValueKindTag,
	type SemanticConditionKind,
} from "../semantic-ir.ts";
import {
	CodemodAdapterKit,
	defineCodemodAdapter,
	type CallPattern,
	type AdapterRenderers,
	type AdapterSourceObjectOptions,
} from "../external-adapters.ts";
import { AdapterParser } from "../adapter-parser.ts";
import { SourcePass } from "../../source-pass-utils.ts";
import type {
	AdapterConfigContext,
	AdapterConditionCatalog,
	AdapterEmitContext,
	AdapterGeneratedFile,
	AdapterParseContext,
	AdapterParseResult,
	AdapterProjectBindings,
	AdapterProjectConfig,
	AdapterTargetMigrationPolicy,
	AdapterTokenPolicy,
} from "../adapter-contract.ts";
import {
	styleProgramFromSourceObject,
	styleProgramFromRules,
	type StyleCondition,
	type StyleProgram,
	type StyleRule,
	type StyleValue,
} from "../semantic-ir.ts";
import { StyleProgramAnalysis } from "../style-program-analysis.ts";
import {
	CodemodAdapterId,
	AdapterCapabilityTag,
	CodemodCallPatternFormTag,
	CodemodCallPatternKindTag,
	CodemodPatternId,
	CodemodStyleIdentity,
	StyleProgramCompositionKind,
	StyleProgramEmissionHint,
	StyleHostRepresentationKind,
	StyleNamedRuleStrategy,
} from "../identifiers.ts";
import { SOURCE_SCANNER_SERVICE, SourceBindingKind, SourceBindings } from "yumcss/source";
import { NodeKind, walkWithParent, type OxcNode } from "yumcss/tw/literal";
import { presetConditions } from "yumcss/preset";
import { JsxStyleHost } from "../jsx-style-host.ts";
import { BuiltinHostFramework } from "../host-adapters.ts";
import {
	canonicalYumCSSConditionName,
	isYumCSSConditionName,
	yumcssConditionNameForSelector,
} from "../yumcss-conditions.ts";
import {
	componentAttrsExpressionForSubject,
	componentPropNamesForSubject,
	componentPropsExpressionForSubject,
	vueComponentPropsExpressionForSubject,
	componentExpressionForSubject,
	getHostComponentRewriter,
	hasComponentAttributeUse,
	intrinsicTagForSubject,
} from "../host-component-rewriter.ts";
import {
	formatTokenReference,
	normalizeTokenKey,
	TokenCatalog,
	TokenReferenceFormat,
	materializeSourceTokenValues,
} from "../tokens.ts";
import type { ProjectModuleLoader } from "../project-module-loader.ts";
import {
	dirnameDocumentPath,
	isAbsoluteDocumentPath,
	joinDocumentPath,
	relativeDocumentPath,
} from "../../path-utils.ts";
import {
	captureSlotRecipeSlots,
	preserveUnsupportedRecipeFields,
	preserveUnsupportedSlotRecipeFields,
	yumcssSlotRecipeSourceObjectOptions,
	recipeDefinitionObject,
	recipeSourceObjectOptions,
} from "./recipe-source.ts";

const componentAttrsMayChooseHost = (subject: string): boolean => {
	const attributes = componentAttrsExpressionForSubject(subject);
	if (attributes === undefined) return false;
	return /(?:\bas\s*(?::|\(|[,}])|["']as["']\s*:|\[\s*["']as["']\s*\]\s*:|\[[^\]]+\]\s*:|\.\.\.)/u.test(
		attributes,
	);
};

const forwardedPropPredicate = (
	program: StyleProgram,
	excludedNames: readonly string[] = [],
): string => {
	const predicates = [
		...(excludedNames.length === 0 ? [] : [`!${JSON.stringify(excludedNames)}.includes(key)`]),
		...(program.source?.hostPropFilter?.prefixes ?? []).map(
			(prefix) => `!key.startsWith(${JSON.stringify(prefix)})`,
		),
	];
	return predicates.length === 0 ? "true" : predicates.join(" && ");
};

const forwardedPropsExpression = (predicate: string): string =>
	predicate === "true"
		? "{ ...rest, ...attrsProps }"
		: `Object.fromEntries([...Object.entries(rest), ...Object.entries(attrsProps)].filter(([key]) => ${predicate}))`;

const YUMCSS_TARGET_POLICY: AdapterTargetMigrationPolicy = {
	preflight: ({ program }) => {
		const subject = program.source?.subject;
		if (subject === undefined) return [];
		if (componentAttrsMayChooseHost(subject))
			return [
				{
					kind: "host-framework",
					text: subject,
					hint: "YumCSS preserves attrs-selected hosts until the concrete host and its ref type can be verified",
				},
			];
		const attributes = componentAttrsExpressionForSubject(subject);
		if (attributes === undefined || runtimeObjectBody(attributes) !== undefined) return [];
		return [
			{
				kind: "host-framework",
				text: subject,
				hint: "YumCSS preserves callback or non-object attrs until their returned host props can be verified",
			},
		];
	},
	handlesHostRewrites: true,
	handlesFrameworkSemantics: true,
	// YumCSS owns the final host. Source factories are projected to verified
	// intrinsic elements; preserving a foreign factory would keep the source
	// ecosystem alive after a supposedly complete migration.
	demotesFactoryHosts: true,
	hostRepresentation: StyleHostRepresentationKind.Class,
	standaloneHostRepresentation: StyleHostRepresentationKind.Component,
	preservesResidualKindsForRepresentation: () => [StyleProgramResidualKindTag.UnknownUtility],
	resolveHostRepresentation: ({
		program,
		hasHostContext,
		framework,
		sourceFramework,
		source,
		binding,
	}) => {
		const subject = program.source?.subject;
		const componentFramework = framework ?? sourceFramework ?? program.source?.framework;
		if (
			subject !== undefined &&
			componentFramework === BuiltinHostFramework.Vue &&
			StyleProgramAnalysis.hasDynamic(program)
		)
			return StyleHostRepresentationKind.Component;
		if (
			subject !== undefined &&
			(componentAttrsExpressionForSubject(subject) !== undefined ||
				(source !== undefined &&
					binding !== undefined &&
					hasComponentAttributeUse({
						source,
						binding,
						attribute: "as",
						file: program.source?.file,
					})))
		)
			return StyleHostRepresentationKind.Component;
		if (hasHostContext || program.source?.subject === undefined)
			return StyleHostRepresentationKind.Class;
		if (
			componentFramework === BuiltinHostFramework.React ||
			componentFramework === BuiltinHostFramework.Preact ||
			componentFramework === BuiltinHostFramework.Solid ||
			componentFramework === BuiltinHostFramework.Vue
		)
			return StyleHostRepresentationKind.Component;
		return StyleHostRepresentationKind.Class;
	},
	rewriteComponent: ({
		code,
		source,
		file,
		binding,
		tag,
		framework,
		program,
		emittedExpression,
		representation,
	}) => {
		if (
			framework !== BuiltinHostFramework.React &&
			framework !== BuiltinHostFramework.Preact &&
			framework !== BuiltinHostFramework.Solid &&
			framework !== BuiltinHostFramework.Vue
		)
			return {
				code,
				residuals: [
					{
						kind: "host-framework",
						text: binding,
						hint: `YumCSS static component projection requires a supported host, got ${framework}`,
					},
				],
			};
		if (representation === StyleHostRepresentationKind.Component)
			return code !== source ||
				(program.source?.subject !== undefined &&
					componentAttrsExpressionForSubject(program.source.subject) !== undefined)
				? { code, residuals: [] }
				: {
						code,
						residuals: [
							{
								kind: "host-framework",
								text: binding,
								hint: "YumCSS emits the standalone styled subject as a component",
							},
						],
					};
		if (code === source) return { code, residuals: [] };
		const rewriter = getHostComponentRewriter(framework);
		if (rewriter === undefined)
			return {
				code,
				residuals: [
					{
						kind: "host-framework",
						text: binding,
						hint: `YumCSS class projection has no host rewriter for ${framework}`,
					},
				],
			};
		const rewritten = rewriter.rewrite({
			source: code,
			file,
			binding,
			tag,
			framework,
			classExpression: StyleProgramAnalysis.hasDynamic(program) ? `${binding}.class` : binding,
			...(StyleProgramAnalysis.hasDynamic(program) ? { styleExpression: `${binding}.style` } : {}),
		});
		if (rewritten.residuals.length === 0)
			return {
				code: rewritten.code,
				imports: [
					...(rewritten.imports ?? []),
					...(rewritten.needsCx
						? ['import { createCx } from "yumcss/cx";', "const cx = createCx();"]
						: []),
				],
				residuals: [],
			};
		if (rewriter.rewriteDeclaration === undefined)
			return { code: rewritten.code, residuals: rewritten.residuals };
		const declaration = rewriter.rewriteDeclaration({
			source: code,
			file,
			binding,
			tag,
			framework,
			classExpression: emittedExpression,
		});
		return {
			code: declaration.code,
			imports: [
				...(declaration.imports ?? []),
				...(declaration.needsCx
					? ['import { createCx } from "yumcss/cx";', "const cx = createCx();"]
					: []),
			],
			residuals: declaration.residuals,
		};
	},
	requiresHostWrapper: ({ source, binding }) => {
		const escaped = binding.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return (
			/\b(?:from\s+|import\s*\()?['"]styled-components['"]/.test(source) &&
			(new RegExp(`styled\\s*\\(\\s*${escaped}\\s*\\)`).test(source) ||
				new RegExp(`(?:const|let|var)\\s+${escaped}\\s*=\\s*styled(?:\\.|\\s*\\()`).test(source) ||
				new RegExp(`<${escaped}(?:\\s|/?>)`).test(source))
		);
	},
	handlesRawTemplate: () => true,
	handlesTemplateFragment: (program) => program.source?.pattern === CodemodPatternId.CssTemplate,
};

function runtimeValue(value: StyleProgram["declarations"][number]["value"]): string {
	if (value.kind === StyleValueKindTag.Dynamic) return value.expression;
	if (value.kind === StyleValueKindTag.Token) return JSON.stringify(value.authored);
	return JSON.stringify(value.value);
}

function delimitedRuntimeExpression(
	source: string,
	start: number,
	open: string,
	close: string,
): number | undefined {
	let depth = 0;
	let quote: string | undefined;
	for (let index = start; index < source.length; index++) {
		const character = source[index]!;
		if (quote !== undefined) {
			if (character === "\\") index++;
			else if (character === quote) quote = undefined;
			continue;
		}
		if (character === '"' || character === "'" || character === "`") {
			quote = character;
			continue;
		}
		if (character === open) depth++;
		if (character === close && --depth === 0) return index + 1;
	}
	return undefined;
}

function splitRuntimeList(source: string): readonly string[] {
	const parts: string[] = [];
	let start = 0;
	let braces = 0;
	let brackets = 0;
	let parens = 0;
	let quote: string | undefined;
	for (let index = 0; index < source.length; index++) {
		const character = source[index]!;
		if (quote !== undefined) {
			if (character === "\\") index++;
			else if (character === quote) quote = undefined;
			continue;
		}
		if (character === '"' || character === "'" || character === "`") {
			quote = character;
			continue;
		}
		if (character === "{") braces++;
		else if (character === "}") braces--;
		else if (character === "[") brackets++;
		else if (character === "]") brackets--;
		else if (character === "(") parens++;
		else if (character === ")") parens--;
		else if (character === "," && braces === 0 && brackets === 0 && parens === 0) {
			parts.push(source.slice(start, index).trim());
			start = index + 1;
		}
	}
	const last = source.slice(start).trim();
	if (last !== "") parts.push(last);
	return parts;
}

function runtimeObjectBody(value: string): string | undefined {
	const trimmed = value.trim();
	if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
	return trimmed.slice(1, -1);
}

function runtimeObjectField(body: string, name: string): string | undefined {
	for (const part of splitRuntimeList(body)) {
		const colon = part.indexOf(":");
		if (colon < 0) continue;
		const key = part
			.slice(0, colon)
			.trim()
			.replace(/^['"]|['"]$/g, "");
		if (key === name) return part.slice(colon + 1).trim();
	}
	return undefined;
}

function runtimeString(
	value: string | undefined,
	bindings: ReadonlyMap<string, string>,
): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	const bound = bindings.get(trimmed);
	if (bound !== undefined) return bound;
	if (!/^['"]/.test(trimmed)) return undefined;
	try {
		return JSON.parse(trimmed) as string;
	} catch {
		return trimmed.slice(1, -1);
	}
}

function runtimeStyleValue(
	value: string | undefined,
	bindings: ReadonlyMap<string, string>,
): StyleValue {
	const trimmed = value?.trim() ?? "undefined";
	const bound = bindings.get(trimmed);
	if (bound !== undefined) return { kind: StyleValueKindTag.Literal, value: bound };
	if (trimmed === "true" || trimmed === "false")
		return { kind: StyleValueKindTag.Literal, value: trimmed === "true" };
	if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed))
		return { kind: StyleValueKindTag.Literal, value: Number(trimmed) };
	const stringValue = runtimeString(trimmed, bindings);
	if (stringValue !== undefined) return { kind: StyleValueKindTag.Literal, value: stringValue };
	return { kind: StyleValueKindTag.Dynamic, expression: trimmed };
}

function runtimeArrayItems(value: string | undefined): readonly string[] {
	if (value === undefined) return [];
	const trimmed = value.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [];
	return splitRuntimeList(trimmed.slice(1, -1));
}

function runtimeRuleKind(
	value: string | undefined,
	bindings: ReadonlyMap<string, string>,
): StyleRule["kind"] | undefined {
	const kind = runtimeString(value, bindings);
	switch (kind) {
		case StyleRuleKindTag.Style:
		case StyleRuleKindTag.Global:
		case StyleRuleKindTag.Keyframes:
		case StyleRuleKindTag.FontFace:
		case StyleRuleKindTag.Layer:
		case StyleRuleKindTag.Supports:
		case StyleRuleKindTag.Property:
			return kind;
		default:
			return undefined;
	}
}

function runtimeRule(
	value: string,
	bindings: ReadonlyMap<string, string>,
	order: number,
): StyleRule | undefined {
	const body = runtimeObjectBody(value);
	if (body === undefined) return undefined;
	const kind = runtimeRuleKind(runtimeObjectField(body, "kind"), bindings);
	if (kind === undefined) return undefined;
	const declarations = runtimeArrayItems(runtimeObjectField(body, "declarations")).flatMap(
		(item) => {
			const declaration = runtimeObjectBody(item);
			if (declaration === undefined) return [];
			const property = runtimeString(runtimeObjectField(declaration, "property"), bindings);
			if (property === undefined) return [];
			return [
				{
					conditions: [],
					property,
					value: runtimeStyleValue(runtimeObjectField(declaration, "value"), bindings),
				},
			];
		},
	);
	const conditions = runtimeArrayItems(runtimeObjectField(body, "conditions")).flatMap((item) => {
		const value = runtimeString(item, bindings);
		if (value === undefined) return [];
		return [
			{
				kind: inferSemanticConditionKind(value),
				name: value,
				value,
				raw: value,
			},
		];
	});
	const children = runtimeArrayItems(runtimeObjectField(body, "children")).flatMap(
		(item, index) => {
			const child = runtimeRule(item, bindings, index);
			return child === undefined ? [] : [child];
		},
	);
	const selector = runtimeString(runtimeObjectField(body, "selector"), bindings);
	const name = runtimeString(runtimeObjectField(body, "name"), bindings);
	const layer = runtimeString(runtimeObjectField(body, "layer"), bindings);
	return {
		kind,
		...(selector === undefined ? {} : { selector }),
		...(name === undefined ? {} : { name }),
		...(layer === undefined ? {} : { layer }),
		conditions,
		declarations,
		children,
		order,
	};
}

function runtimeBindingValues(source: string): ReadonlyMap<string, string> {
	const values = new Map<string, string>();
	for (const match of source.matchAll(
		/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(["'][^"']*["'])/gu,
	)) {
		const name = match[1];
		const value = match[2];
		if (name !== undefined && value !== undefined) {
			const parsed = runtimeString(value, new Map());
			if (parsed !== undefined) values.set(name, parsed);
		}
	}
	return values;
}

function runtimeSemanticRuleMatches(
	source: string,
	context: AdapterParseContext,
): AdapterParseResult {
	const matches: Array<AdapterParseResult["matches"][number]> = [];
	const residuals: Array<AdapterParseResult["residuals"][number]> = [];
	const bindings = runtimeBindingValues(source);
	for (const call of source.matchAll(/\b[A-Za-z_$][\w$]*\.sheet\.registerSemanticRules\s*\(/gu)) {
		const callStart = call.index ?? 0;
		const openParen = source.indexOf("(", callStart);
		const arrayStart = source.indexOf("[", openParen);
		if (openParen < 0 || arrayStart < 0) continue;
		const arrayEnd = delimitedRuntimeExpression(source, arrayStart, "[", "]");
		const callEnd = delimitedRuntimeExpression(source, openParen, "(", ")");
		if (arrayEnd === undefined || callEnd === undefined) continue;
		const rules = splitRuntimeList(source.slice(arrayStart + 1, arrayEnd - 1)).flatMap(
			(item, index) => {
				const parsed = runtimeRule(item, bindings, index);
				return parsed === undefined ? [] : [parsed];
			},
		);
		if (rules.length === 0) {
			residuals.push({
				kind: StyleProgramResidualKindTag.Parse,
				text: source.slice(callStart, callEnd),
				hint: "YumCSS runtime semantic rules could not be read back",
			});
			continue;
		}
		let start = callStart;
		let end = callEnd;
		const prefix = "() => (";
		if (
			callStart >= prefix.length &&
			source.slice(callStart - prefix.length, callStart) === prefix
		) {
			start = callStart - prefix.length;
			const outerEnd = delimitedRuntimeExpression(source, callStart - 1, "(", ")");
			if (outerEnd !== undefined) end = outerEnd;
		} else if (callStart > 0 && source[callStart - 1] === "(") {
			start = callStart - 1;
			const outerEnd = delimitedRuntimeExpression(source, start, "(", ")");
			if (outerEnd !== undefined) end = outerEnd;
		} else {
			const iifeStart = source.lastIndexOf("(() => {", callStart);
			const iifeEnd = source.indexOf("})()", callEnd);
			if (iifeStart >= 0 && iifeEnd >= callEnd) {
				start = iifeStart;
				end = iifeEnd + 4;
			}
		}
		const sourceMap = {
			file: context.file,
			start,
			end,
			adapter: context.config.adapter,
			pattern: CodemodPatternId.RuntimeSemanticRules,
		};
		matches.push({
			start,
			end,
			sourceText: source.slice(start, end),
			program: styleProgramFromRules(rules, { source: sourceMap }),
		});
	}
	return { matches, residuals };
}

const YUMCSS_TOKEN_GROUPS: ReadonlyArray<readonly [RegExp, string]> = [
	[/color$/i, "colors"],
	[/^background$/i, "colors"],
	[/^(?:background|border|outline|text)Color$/i, "colors"],
	[/^(?:fill|stroke)$/i, "colors"],
	[/radius$/i, "radii"],
	[/^(?:font)?size$/i, "fontSizes"],
	[/^fontWeight$/i, "fontWeights"],
	[/^lineHeight$/i, "lineHeights"],
	[/^letterSpacing$/i, "letterSpacings"],
	[/^fontFamily$/i, "fonts"],
	[/shadow$/i, "shadows"],
	[/^(?:zIndex)$/i, "zIndices"],
	[/^(?:padding|margin|gap|inset)/i, "spacing"],
	[/^(?:width|height|minWidth|maxWidth|minHeight|maxHeight)$/i, "sizes"],
];

function yumcssTokenGroup(property: string): string | undefined {
	return YUMCSS_TOKEN_GROUPS.find(([pattern]) => pattern.test(property))?.[1];
}

function yumcssSourceValue(
	value: StyleValue,
	property: string,
	context: AdapterParseContext,
): StyleValue {
	if (value.kind !== StyleValueKindTag.Literal || typeof value.value !== "string") return value;
	const group = yumcssTokenGroup(property);
	const catalog = TokenCatalog.fromContract(context.config.tokenCatalog);
	if (group === undefined || catalog === undefined) return value;
	const normalized = normalizeTokenKey(value.value);
	const reference = normalized.startsWith(`${group}.`)
		? normalized.slice(group.length + 1)
		: normalized;
	const match = catalog.findByReference([group], reference);
	return match === undefined
		? value
		: {
				kind: StyleValueKindTag.Token,
				ref: match.ref,
				authored: value.value,
				resolved: match.resolved,
			};
}

/**
 * Prefer a known YumCSS preset token over repeating its resolved literal.
 * The lookup is property-aware: a color may only recover a color token, not a
 * coincidentally equal spacing token. The resolved value stays on the
 * semantic node so validation still compares CSS meaning; the authored token
 * spelling is what the target source receives. Unknown values remain
 * untouched rather than being guessed.
 */
function preserveKnownPresetTokens(
	program: StyleProgram,
	context: AdapterEmitContext | undefined,
): StyleProgram {
	const catalog =
		TokenCatalog.fromContract(context?.config.tokenCatalog) ??
		TokenCatalog.fromAnyTokens(context?.meta?.tokens) ??
		(context?.project === undefined
			? undefined
			: TokenCatalog.fromContract(context.sourceConfig?.tokenCatalog));
	if (catalog !== undefined)
		return catalog.preserveProgram(program, yumcssTokenGroup, (match) =>
			formatTokenReference(match, context?.tokenReferenceFormat ?? TokenReferenceFormat.Preserve),
		);
	return program.source?.adapter === CodemodAdapterId.YumCSS
		? program
		: materializeSourceTokenValues(program);
}

function unresolvedForeignTokenResiduals(program: StyleProgram): StyleProgram["residuals"] {
	if (program.source?.adapter === CodemodAdapterId.YumCSS) return [];
	const residuals: StyleProgram["residuals"][number][] = [];
	const addResidual = (residual: StyleProgram["residuals"][number]) => {
		if (
			residuals.some(
				(existing) => existing.kind === residual.kind && existing.text === residual.text,
			)
		)
			return;
		residuals.push(residual);
	};
	const visit = (rule: StyleRule): void => {
		for (const declaration of rule.declarations) {
			const tokenValue = declaration.value;
			if (tokenValue.kind !== StyleValueKindTag.Token || tokenValue.resolved !== undefined)
				continue;
			const existing = program.residuals.find(
				(residual) =>
					residual.kind === AdapterCapabilityTag.TokenValues &&
					residual.text === tokenValue.authored,
			);
			if (existing !== undefined) {
				addResidual(existing);
				continue;
			}
			addResidual({
				kind: AdapterCapabilityTag.TokenValues,
				text: tokenValue.authored,
				hint: `source token ${tokenValue.ref} has no verified target value`,
			});
		}
		for (const child of rule.children) visit(child);
	};
	for (const rule of program.rules) visit(rule);
	return residuals;
}

const conditionQuery = (kind: string, value: string): string => {
	const prefix = `@${kind} `;
	return value.startsWith(prefix) ? value.slice(prefix.length) : value;
};

const conditionCatalogEntries = (
	conditionCatalog: AdapterConditionCatalog | undefined,
): readonly [string, string][] => {
	const catalogs = [presetConditions, conditionCatalog];
	const entries = new Map<string, string>();
	for (const catalog of catalogs) {
		if (catalog === undefined) continue;
		for (const [name, value] of Object.entries(catalog)) {
			if (typeof value === "string") entries.set(name, value);
			else if (Array.isArray(value))
				for (const item of value) if (typeof item === "string") entries.set(name, item);
		}
	}
	return [...entries];
};

const yumcssConditionOptions = (
	conditionCatalog: AdapterConditionCatalog | undefined,
): {
	readonly conditionKinds: Readonly<Record<string, SemanticConditionKind>>;
	readonly conditionValues: Readonly<Record<string, string>>;
} => {
	const conditionKinds: Record<string, SemanticConditionKind> = {};
	const conditionValues: Record<string, string> = {};
	for (const [name, value] of conditionCatalogEntries(conditionCatalog)) {
		const normalized = name.replace(/^_/, "");
		conditionKinds[normalized] = inferSemanticConditionKind(value);
		conditionValues[normalized] = value.replace(/^@(media|container|supports)\s+/u, "");
	}
	return { conditionKinds, conditionValues };
};

const conditionCatalogMatch = (
	condition: StyleCondition,
	entries: readonly [string, string][],
): string | undefined => {
	if (condition.kind === SemanticConditionKindTag.Named) {
		const authoredNames = new Set([
			condition.name,
			condition.raw,
			canonicalYumCSSConditionName(condition.name),
			condition.raw === undefined ? undefined : canonicalYumCSSConditionName(condition.raw),
		]);
		return entries.find(([name]) => authoredNames.has(name))?.[0];
	}
	const authored = condition.value ?? condition.raw ?? condition.name;
	const expected =
		condition.kind === SemanticConditionKindTag.Media ||
		condition.kind === SemanticConditionKindTag.Container ||
		condition.kind === SemanticConditionKindTag.Supports
			? conditionQuery(condition.kind, authored)
			: authored;
	const candidates = entries.filter(([, value]) => {
		const candidate =
			condition.kind === SemanticConditionKindTag.Media ||
			condition.kind === SemanticConditionKindTag.Container ||
			condition.kind === SemanticConditionKindTag.Supports
				? conditionQuery(condition.kind, value)
				: value;
		return candidate === expected;
	});
	const wantsNativeAlias = condition.raw?.startsWith("_") === true;
	candidates.sort(([left], [right]) => {
		const leftAlias = left.startsWith("_") === wantsNativeAlias;
		const rightAlias = right.startsWith("_") === wantsNativeAlias;
		return Number(rightAlias) - Number(leftAlias);
	});
	return candidates[0]?.[0];
};

const conditionCatalogValue = (
	name: string,
	entries: readonly [string, string][],
): string | undefined => entries.find(([candidate]) => candidate === name)?.[1];

const isSafeNestedSelector = (condition: StyleCondition): boolean => {
	if (condition.kind !== SemanticConditionKindTag.Selector) return false;
	const selector = condition.value ?? condition.raw ?? condition.name;
	return selector.trim() !== "";
};

type YumCSSConditionResult = {
	readonly condition?: StyleCondition;
	readonly residual?: StyleProgram["residuals"][number];
};

const yumcssCondition = (
	condition: StyleCondition,
	entries: readonly [string, string][],
): YumCSSConditionResult => {
	const named = (name: string): StyleCondition => {
		const preserveResolvedValue = condition.kind !== SemanticConditionKindTag.Named;
		const catalogValue = conditionCatalogValue(name, entries);
		const value = preserveResolvedValue
			? (condition.value ??
				catalogValue?.replace(/^@(media|container|supports)\s+/u, "") ??
				condition.name)
			: undefined;
		return {
			kind: preserveResolvedValue ? condition.kind : SemanticConditionKindTag.Named,
			name,
			...(value === undefined ? {} : { value }),
		};
	};
	if (condition.kind === SemanticConditionKindTag.Named && condition.name === "base") return {};
	const authoredName = condition.raw ?? condition.name;
	const canonicalName = canonicalYumCSSConditionName(authoredName);
	if (isYumCSSConditionName(canonicalName)) return { condition: named(canonicalName) };
	if (
		condition.kind === SemanticConditionKindTag.Selector ||
		condition.kind === SemanticConditionKindTag.Pseudo
	) {
		const selector = condition.value ?? condition.name;
		const selectorName = yumcssConditionNameForSelector(
			selector.startsWith("&") ? selector : `&${selector}`,
		);
		if (selectorName !== undefined) return { condition: named(selectorName) };
	}
	const match = conditionCatalogMatch(condition, entries);
	if (match !== undefined) return { condition: named(match) };
	if (
		condition.kind === SemanticConditionKindTag.Media ||
		condition.kind === SemanticConditionKindTag.Container ||
		condition.kind === SemanticConditionKindTag.Supports
	)
		return { condition };
	if (isSafeNestedSelector(condition)) return { condition };
	return {
		residual: {
			kind: StyleProgramResidualKindTag.Capability,
			text: condition.raw ?? condition.value ?? condition.name,
			hint: "condition is not declared by the YumCSS preset or project condition catalog",
		},
	};
};

function normalizeYumCSSConditions(
	program: StyleProgram,
	context: AdapterEmitContext | undefined,
	onResidual?: (residual: StyleProgram["residuals"][number]) => void,
): StyleProgram {
	const entries = conditionCatalogEntries(context?.config.conditionCatalog);
	if (entries.length === 0) return program;
	const preservedConditionPrefix =
		program.compositions?.some(
			(composition) =>
				composition.kind === StyleProgramCompositionKind.Recipe ||
				composition.kind === StyleProgramCompositionKind.Slot,
		) === true
			? 2
			: 0;
	const normalize = (conditions: readonly StyleCondition[]): readonly StyleCondition[] =>
		conditions.flatMap((condition, index) => {
			if (index < preservedConditionPrefix) return [condition];
			const normalized = yumcssCondition(condition, entries);
			if (normalized.residual !== undefined) onResidual?.(normalized.residual);
			return normalized.condition === undefined ? [] : [normalized.condition];
		});
	const declaration = (item: StyleProgram["declarations"][number]) => ({
		...item,
		conditions: normalize(item.conditions),
	});
	const rule = (item: StyleProgram["rules"][number]): StyleProgram["rules"][number] => ({
		...item,
		conditions: normalize(item.conditions),
		declarations: item.declarations.map(declaration),
		children: item.children.map(rule),
	});
	return {
		...program,
		declarations: program.declarations.map(declaration),
		rules: program.rules.map(rule),
	};
}

const YUMCSS_TOKEN_POLICY: AdapterTokenPolicy = {
	schema: "yumcss.adapter-token-policy/1",
	preserve: (program, context) => preserveKnownPresetTokens(program, context),
};

function yumcssConfig(
	context: AdapterConfigContext,
	conditionCatalog?: AdapterConditionCatalog,
): AdapterProjectConfig {
	return {
		adapter: CodemodAdapterId.YumCSS,
		root: context.root,
		files: [context.file],
		values: {},
		...(conditionCatalog === undefined ? {} : { conditionCatalog }),
	};
}

type PresetModule = Record<string, unknown>;

async function importGeneratedPreset(
	bridgePath: string,
	bridgeSource: string,
	context: AdapterConfigContext,
	loader: ProjectModuleLoader,
): Promise<Record<string, Record<string, unknown>> | undefined> {
	const binding = /\bpreset\s*:\s*([A-Za-z_$][\w$]*)/u.exec(bridgeSource)?.[1];
	if (binding === undefined) return undefined;
	for (const match of bridgeSource.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/gu)) {
		const imported = match[1]
			?.split(",")
			.map((part) => part.trim().split(/\s+as\s+/u))
			.find((parts) => (parts[1] ?? parts[0]) === binding);
		if (imported === undefined || context.root === undefined) continue;
		const specifier = match[2]!;
		let module: PresetModule | undefined;
		if (specifier.startsWith(".")) {
			const path = joinDocumentPath(dirnameDocumentPath(bridgePath), specifier);
			for (const candidate of [path, `${path}.ts`, `${path}.tsx`, `${path}.js`, `${path}.mjs`]) {
				module = await loader.importFile<PresetModule>(candidate);
				if (module !== undefined) break;
			}
		} else {
			module = await loader.importPackage<PresetModule>(specifier, context.root);
		}
		const preset = module?.[imported[0]!] as { tokens?: unknown } | undefined;
		if (preset?.tokens === null || typeof preset?.tokens !== "object") continue;
		return preset.tokens as Record<string, Record<string, unknown>>;
	}
	return undefined;
}

async function officialYumCSSConfig(
	context: AdapterConfigContext,
	loader: ProjectModuleLoader,
	conditionCatalog?: AdapterConditionCatalog,
): Promise<AdapterProjectConfig> {
	const fallback = yumcssConfig(context, conditionCatalog);
	if (context.root === undefined || context.readFile === undefined) return fallback;
	const sourceFile = isAbsoluteDocumentPath(context.file)
		? context.file
		: joinDocumentPath(context.root, context.file);
	const directories: string[] = [];
	let directory = dirnameDocumentPath(sourceFile);
	for (;;) {
		if (!directories.includes(directory)) directories.push(directory);
		if (directory === context.root || directory === "." || directory === "/") break;
		directory = dirnameDocumentPath(directory);
	}
	for (const candidateDirectory of directories) {
		const interopPath = joinDocumentPath(candidateDirectory, "yumcss.interop.json");
		const interopSource = context.readFile(interopPath);
		if (interopSource === undefined) continue;
		try {
			const interop = JSON.parse(interopSource) as {
				generatedFrom?: { bridge?: string };
			};
			const bridgePath = joinDocumentPath(
				candidateDirectory,
				interop.generatedFrom?.bridge ?? "bridge.ts",
			);
			const bridgeSource = context.readFile(bridgePath);
			if (bridgeSource === undefined)
				throw new Error(`generated bridge not found at ${bridgePath}`);
			const tokens = await importGeneratedPreset(bridgePath, bridgeSource, context, loader);
			if (tokens === undefined)
				throw new Error("generated bridge does not expose a loadable preset");
			const tokenCatalog = TokenCatalog.fromNested(tokens)?.contract;
			if (tokenCatalog === undefined)
				throw new Error("generated preset does not contain statically resolvable tokens");
			return {
				...fallback,
				files: [...fallback.files, interopPath, bridgePath],
				tokenCatalog,
				values: {
					yumcssInteropPath: interopPath,
					yumcssBridgePath: bridgePath,
					officialConfigPackage: "yumcss interop artifact",
				},
			};
		} catch (error) {
			return {
				...fallback,
				residuals: [
					{
						kind: StyleProgramResidualKindTag.Configuration,
						text: "YumCSS generated design-system metadata",
						hint: `YumCSS interop loading failed: ${error instanceof Error ? error.message : String(error)}`,
					},
				],
			};
		}
	}
	return fallback;
}

function generatedCssBinding(
	source: string | undefined,
	document?: AdapterEmitContext["document"],
): string {
	const input = source ?? "";
	if (source === undefined && document?.program === undefined) return "css";
	const scanned = document ?? SOURCE_SCANNER_SERVICE.scan({ file: "migration.tsx", source: input });
	const reservedNames = new Set<string>();
	const nextUnused = (baseName: string): string => {
		if (!reservedNames.has(baseName)) return baseName;
		let suffix = 2;
		while (reservedNames.has(baseName + suffix)) suffix += 1;
		return baseName + suffix;
	};
	const program = scanned.program;
	if (program === undefined) {
		for (const match of input.matchAll(/[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}]*/gu))
			reservedNames.add(match[0]);
		return nextUnused("targetCss");
	}
	const bindings = SourceBindings.fromProgram(program);
	for (const name of bindings.declaredNames) reservedNames.add(name);
	for (const binding of bindings.bindings) reservedNames.add(binding.localName);
	const generatedFactoryBindings: string[] = [];
	const isOxcNode = (value: unknown): value is OxcNode =>
		value !== null &&
		typeof value === "object" &&
		"type" in value &&
		typeof value.type === "string";
	walkWithParent(program, (node) => {
		const start = node.start;
		const inImportSpecifier =
			typeof start === "number" &&
			bindings.bindings.some(
				(binding) => start >= binding.range.start && start < binding.range.end,
			);
		if (node.type === NodeKind.Identifier && typeof node.name === "string" && !inImportSpecifier)
			reservedNames.add(node.name);
		if (node.type !== NodeKind.VariableDeclarator) return;
		const identifier = isOxcNode(node.id) ? node.id : undefined;
		const initializer = isOxcNode(node.init) ? node.init : undefined;
		const callee =
			initializer !== undefined && isOxcNode(initializer.callee) ? initializer.callee : undefined;
		if (
			identifier?.type === NodeKind.Identifier &&
			typeof identifier.name === "string" &&
			initializer?.type === NodeKind.CallExpression &&
			callee?.type === NodeKind.Identifier &&
			(callee.name === "createUnsafeCss" || callee.name === "createRuntimeCss")
		)
			generatedFactoryBindings.push(identifier.name);
	});
	if (generatedFactoryBindings[0] !== undefined) return generatedFactoryBindings[0];
	if (reservedNames.has("css")) return nextUnused("targetCss");
	return nextUnused("css");
}

function renameGeneratedCssBinding(
	emission: { text: string; imports: readonly string[] },
	binding: string,
): { text: string; imports: readonly string[] } {
	if (binding === "css") return emission;
	const rename = (source: string): string =>
		SourcePass.renameIdentifier(source, "migration.tsx", "css", binding);
	return { text: rename(emission.text), imports: emission.imports.map(rename) };
}

function projectImportSpecifier(file: string, modulePath: string): string {
	const withoutExtension = modulePath.replace(/\.(?:[cm]?tsx?|jsx?)$/u, "");
	let specifier = relativeDocumentPath(dirnameDocumentPath(file), withoutExtension);
	if (!specifier.startsWith(".")) specifier = `./${specifier}`;
	return specifier;
}

/** Replace per-file YumCSS factories with the project-owned shared modules. */
function useProjectBindings(
	emission: { text: string; imports: readonly string[] },
	binding: string,
	file: string,
	project: AdapterProjectBindings | undefined,
): { text: string; imports: readonly string[] } {
	if (project === undefined) return emission;
	const runtime = emission.imports.some((statement) =>
		/from\s+["']yumcss\/css\/runtime["']/u.test(statement),
	);
	const unsafe = emission.imports.some((statement) =>
		/from\s+["']yumcss\/unsafe\/css["']/u.test(statement),
	);
	const cssModule = runtime ? project.runtimeCssModule : unsafe ? undefined : project.cssModule;
	const exportedBinding = runtime ? (project.runtimeCssBinding ?? "runtimeCss") : "css";
	const localBinding = runtime ? "runtimeCss" : binding;
	let text = emission.text;
	let imports = [...emission.imports];
	if (cssModule !== undefined) {
		imports = imports.filter(
			(statement) =>
				!/(?:from\s+["']yumcss\/(?:css(?:\/runtime)?|unsafe\/css|preset)["'])/u.test(statement) &&
				!new RegExp(`^const\\s+${localBinding}\\s*=\\s*create(?:Runtime|Unsafe)?Css\\(`, "u").test(
					statement.trim(),
				),
		);
		const specifier = projectImportSpecifier(file, cssModule);
		imports.push(
			exportedBinding === localBinding
				? `import { ${exportedBinding} } from "${specifier}";`
				: `import { ${exportedBinding} as ${localBinding} } from "${specifier}";`,
		);
	}
	if (project.cxModule !== undefined) {
		imports = imports.filter(
			(statement) =>
				!/(?:from\s+["']yumcss\/cx["']|^const\s+(?:cx|yumcssCx)\s*=\s*createCx\(\s*\);?)/u.test(
					statement.trim(),
				),
		);
		text = text.replace(/\byumcssCx\b/gu, "cx");
		imports.push(`import { cx } from "${projectImportSpecifier(file, project.cxModule)}";`);
	}
	return { text, imports };
}

function hasThemeContextValues(program: StyleProgram, source: string | undefined): boolean {
	if (source === undefined || !source.includes("ThemeProvider")) return false;
	return program.rules.some(
		(rule) =>
			rule.declarations.some((declaration) => {
				if (declaration.value.kind !== StyleValueKindTag.Dynamic) return false;
				const binding = declaration.value.expression.trim();
				if (/\btheme\b/.test(binding)) return true;
				if (!/^[A-Za-z_$][\w$]*$/.test(binding)) return false;
				const escaped = binding.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
				return new RegExp(
					`(?:const|let|var)\\s+${escaped}\\s*=\\s*theme(?:\\.variants)?\\s*\\(`,
				).test(source);
			}) || hasThemeContextValues({ ...program, rules: rule.children }, source),
	);
}

function sourceBindingIsStatic(expression: string, source: string | undefined): boolean {
	if (!/^[A-Za-z_$][\w$]*$/.test(expression) || source === undefined) return false;
	const escaped = expression.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const declaration = new RegExp(`(?:const|let|var)\\s+${escaped}\\s*=\\s*([^;]+)`).exec(
		source,
	)?.[1];
	if (declaration === undefined || /[`]|=>|\bfunction\b/.test(declaration)) return false;
	const value = declaration.trim();
	return (
		/^(?:["'`]|[-+]?\d|true\b|false\b|null\b|[([{])/.test(value) ||
		/\bregisterSemanticRules\s*\(/.test(value)
	);
}

function isStaticTemplateExpression(expression: string, source?: string): boolean {
	return (
		/^(?:theme|font)\b/.test(expression) ||
		/^rem\s*\(/.test(expression) ||
		/^(?:[-+]?\d|["'`])/.test(expression) ||
		sourceBindingIsStatic(expression, source)
	);
}

function isStaticSubjectExpression(expression: string): boolean {
	return (
		/^[A-Z_$][\w$]*$/.test(expression) ||
		/^(?:\(\s*[^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*[A-Z_$][\w$]*$/.test(expression)
	);
}

function composedBaseClassName(
	subject: string,
	context: AdapterEmitContext | undefined,
): string | undefined {
	const base = componentExpressionForSubject(subject);
	const source = context?.document?.document.source;
	const file = context?.file;
	if (
		base === undefined ||
		!/^[A-Za-z_$][\w$]*$/.test(base) ||
		source === undefined ||
		file === undefined
	)
		return undefined;
	const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(
		`(?:export\\s+)?(?:const|let|var)\\s+${escaped}\\s*=\\s*styled(?:\\.|\\s*\\()`,
	).test(source)
		? CodemodStyleIdentity.className(file, base)
		: undefined;
}

function isComposedBase(binding: string, context: AdapterEmitContext | undefined): boolean {
	const source = context?.document?.document.source;
	if (source === undefined) return false;
	const escaped = binding.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`styled\\s*\\(\\s*${escaped}\\s*\\)`).test(source);
}

/**
 * Styled-components lowers a subject component's base rules to zero
 * specificity before a derived styled component adds its own rules. Keep
 * that cascade contract in the semantic object passed to YumCSS, including
 * dynamic declarations whose values are carried by css.vars().
 */
function lowerComposedBaseProgram(
	program: StyleProgram,
	context: AdapterEmitContext | undefined,
): StyleProgram {
	if (context?.host?.binding === undefined || !isComposedBase(context.host.binding, context))
		return program;
	const rules = program.rules.map((rule) =>
		rule.kind === StyleRuleKindTag.Style ? { ...rule, selector: ":where(&)" } : rule,
	);
	return {
		...program,
		declarations: [],
		rules: [
			{
				kind: StyleRuleKindTag.Style,
				conditions: [],
				declarations: [],
				children: rules,
				order: -1,
			},
		],
	};
}

function hasUnsafeTemplateDynamic(template: string, source?: string): boolean {
	for (let index = 0; index < template.length; index++) {
		if (template[index] !== "$" || template[index + 1] !== "{") continue;
		const block = SourcePass.matchBlock(template, index + 1);
		if (block === null) continue;
		const expression = block.body.trim();
		if (
			/=>|^function\b/.test(expression) ||
			/^(?:p|props|attrs)\b/.test(expression) ||
			(/^[A-Za-z_$][\w$]*$/.test(expression) &&
				!isStaticTemplateExpression(expression, source) &&
				!isStaticSubjectExpression(expression))
		)
			return true;
		index = block.end - 1;
	}
	return false;
}

function hasComponentSelectorInterpolation(template: string): boolean {
	const isSelectorPosition = (end: number): boolean => {
		for (let index = end; index < template.length; index++) {
			const character = template[index];
			if (character === ";" || character === "}") return false;
			if (character === "{") return true;
		}
		return false;
	};
	for (let index = 0; index < template.length; index++) {
		if (template[index] !== "$" || template[index + 1] !== "{") continue;
		const block = SourcePass.matchBlock(template, index + 1);
		if (block === null) continue;
		if (isSelectorPosition(block.end)) return true;
		index = block.end - 1;
	}
	return false;
}

function cssBlockEnd(source: string, open: number): number | undefined {
	let depth = 1;
	for (let index = open + 1; index < source.length; index++) {
		if (source[index] === "$" && source[index + 1] === "{") {
			const interpolation = SourcePass.matchBlock(source, index + 1);
			if (interpolation !== null) {
				index = interpolation.end - 1;
				continue;
			}
		}
		if (source[index] === '"' || source[index] === "'") {
			const quote = source[index];
			index++;
			while (index < source.length && source[index] !== quote) {
				if (source[index] === "\\") index++;
				index++;
			}
			continue;
		}
		if (source[index] === "{") depth++;
		if (source[index] === "}" && --depth === 0) return index;
	}
	return undefined;
}

function augmentAncestorSelectors(template: string, rootSelector: string): string {
	const isInsideAtRule = (position: number): boolean => {
		const atRuleStack: boolean[] = [];
		let pendingAtRule = false;
		let quote: string | undefined;
		for (let index = 0; index < position; index++) {
			const character = template[index];
			if (quote !== undefined) {
				if (character === "\\") index++;
				else if (character === quote) quote = undefined;
				continue;
			}
			if (character === '"' || character === "'") {
				quote = character;
				continue;
			}
			if (character === "@") {
				pendingAtRule = true;
				continue;
			}
			if (character === "{") {
				atRuleStack.push(pendingAtRule);
				pendingAtRule = false;
				continue;
			}
			if (character === "}") {
				atRuleStack.pop();
				pendingAtRule = false;
				continue;
			}
			if (pendingAtRule && (character === ";" || character === "\n")) pendingAtRule = false;
		}
		return atRuleStack.some(Boolean);
	};
	const lifted: string[] = [];
	const selectorPattern = /((?:\$\{[^{}]+\}|[^\n{}])*&(?:\$\{[^{}]+\}|[^\n{}])*)\s*\{/g;
	for (const match of template.matchAll(selectorPattern)) {
		const selector = match[1]?.trim();
		if (selector === undefined || selector.startsWith("@") || selector.includes("@")) continue;
		if (isInsideAtRule(match.index ?? 0)) continue;
		// The selector may contain a JavaScript interpolation (`${Label}`). Use
		// the trailing brace consumed by the full match rather than searching
		// backwards, which can select the interpolation's opening brace when a
		// parser changes the match boundary.
		const open = (match.index ?? 0) + match[0].length - 1;
		const end = cssBlockEnd(template, open);
		if (end === undefined) continue;
		lifted.push(`${selector.replaceAll("&", rootSelector)}{${template.slice(open + 1, end)}}`);
	}
	return `${rootSelector}{${template}}${lifted.join("")}`;
}

function mapRuntimeProps(program: StyleProgram, parameter = "props"): StyleProgram {
	const expressionWithProps = (expression: string): string => {
		if (!expression.includes("=>") && !/\bfunction\b/.test(expression)) return expression;
		if (!expression.startsWith("`") || !expression.endsWith("`"))
			return /=>|\bfunction\b/.test(expression) ? `(${expression})(${parameter})` : expression;
		let output = "";
		let cursor = 0;
		for (let index = 0; index < expression.length; index++) {
			if (expression[index] !== "$" || expression[index + 1] !== "{") continue;
			const block = SourcePass.matchBlock(expression, index + 1);
			if (block === null) continue;
			output += expression.slice(cursor, index) + "${";
			const value = block.body.trim();
			output += /=>|\bfunction\b/.test(value) ? `(${value})(${parameter})` : value;
			output += "}";
			index = block.end - 1;
			cursor = block.end;
		}
		return output + expression.slice(cursor);
	};
	const declaration = (item: StyleProgram["declarations"][number]) => ({
		...item,
		value:
			item.value.kind === StyleValueKindTag.Dynamic && /=>|\bfunction\b/.test(item.value.expression)
				? { ...item.value, expression: expressionWithProps(item.value.expression) }
				: item.value,
	});
	const rule = (item: StyleProgram["rules"][number]): StyleProgram["rules"][number] => ({
		...item,
		declarations: item.declarations.map(declaration),
		children: item.children.map(rule),
	});
	return {
		...program,
		declarations: program.declarations.map(declaration),
		rules: program.rules.map(rule),
	};
}

function mapThemeRuntimeValues(
	program: StyleProgram,
	source: string | undefined,
	parameter = "props",
): StyleProgram {
	const themeBindings = new Set<string>();
	if (source !== undefined) {
		for (const match of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*theme\s*\(/g))
			themeBindings.add(match[1]!);
	}
	const declaration = (item: StyleProgram["declarations"][number]) => {
		if (
			item.value.kind !== StyleValueKindTag.Dynamic ||
			!themeBindings.has(item.value.expression.trim())
		)
			return item;
		const binding = item.value.expression.trim();
		return {
			...item,
			value: {
				...item.value,
				expression: `(typeof ${binding} === "function" ? ${binding}(${parameter}) : ${binding})`,
			},
		};
	};
	const rule = (item: StyleProgram["rules"][number]): StyleProgram["rules"][number] => ({
		...item,
		declarations: item.declarations.map(declaration),
		children: item.children.map(rule),
	});
	return {
		...program,
		declarations: program.declarations.map(declaration),
		rules: program.rules.map(rule),
	};
}

const uniqueGeneratedTypeBinding = (source: string | undefined, base: string): string => {
	let candidate = base;
	let suffix = 0;
	while (source?.includes(candidate) === true) {
		suffix++;
		candidate = `${base}${suffix}`;
	}
	return candidate;
};

function runtimeComponent(
	program: StyleProgram,
	programObject: AdapterRenderers["programObject"],
	context: AdapterEmitContext | undefined,
): { text: string; imports: readonly string[]; componentExpression: true } | undefined {
	const host = context?.host;
	const subject = host?.subject ?? program.source?.subject;
	const tag = subject === undefined ? undefined : intrinsicTagForSubject(subject);
	const framework = host?.framework ?? program.source?.framework;
	const componentExpression =
		subject === undefined ? undefined : componentExpressionForSubject(subject);
	const inheritedClass =
		subject === undefined ? undefined : composedBaseClassName(subject, context);
	const componentAttrs =
		host?.subjectAttrs ??
		(subject === undefined ? undefined : componentAttrsExpressionForSubject(subject));
	const componentPropNames =
		subject === undefined ? undefined : componentPropNamesForSubject(subject);
	const componentProps =
		subject === undefined ? undefined : vueComponentPropsExpressionForSubject(subject);
	const sourceProps =
		subject === undefined ? undefined : componentPropsExpressionForSubject(subject);
	const reactTypeBinding =
		framework === BuiltinHostFramework.React &&
		context?.document?.document.source?.includes("React") === true
			? uniqueGeneratedTypeBinding(context.document.document.source, "__yumcssReact")
			: "React";
	if ((componentExpression === undefined && tag === undefined) || framework === undefined)
		return undefined;
	const needsThemeContext = hasThemeContextValues(program, context?.document?.document.source);
	const object = programObject(mapRuntimeProps(program));
	if (framework === BuiltinHostFramework.Vue) {
		const propsOption = componentProps === undefined ? "" : `props: ${componentProps}, `;
		const forwardedProps =
			componentProps !== undefined && sourceProps === undefined ? "..._props, " : "";
		const themeSetup = needsThemeContext ? "const theme = useTheme(); " : "";
		const propsTheme = needsThemeContext ? ", theme" : "";
		const authoredAttrs =
			componentAttrs === undefined
				? undefined
				: /=>|\bfunction\b/.test(componentAttrs)
					? `(${componentAttrs})(props.value)`
					: `(${componentAttrs})`;
		const authoredAttrsSetup =
			authoredAttrs === undefined ? "" : `const styledAttrs = computed(() => ${authoredAttrs}); `;
		const authoredAttrsValue = authoredAttrs === undefined ? "{}" : "styledAttrs.value";
		const authoredClass = authoredAttrs === undefined ? "" : ", styledAttrs.value.class";
		const authoredStyle = authoredAttrs === undefined ? "" : ", styledAttrs.value.style";
		const vueObject = programObject(mapRuntimeProps(program, "props.value"));
		return {
			text: `defineComponent({ ${propsOption}inheritAttrs: false, setup(_props, { attrs: rawAttrs, slots }) { ${themeSetup}const attrs = rawAttrs; const props = computed(() => ({ ..._props, ...attrs${propsTheme} })); ${authoredAttrsSetup}const style = computed(() => runtimeCss.vars(${vueObject})); return () => h(${JSON.stringify(tag)}, { ${forwardedProps}...attrs, ...${authoredAttrsValue}, class: [style.value.class, attrs.class${authoredClass}], style: [style.value.style, attrs.style${authoredStyle}] }, slots.default?.()); } })`,
			componentExpression: true,
			imports: [
				'import { computed, defineComponent, h } from "vue";',
				'import { createRuntimeCss } from "yumcss/css/runtime";',
				'import { defaultPreset } from "yumcss/preset/default";',
				"const runtimeCss = createRuntimeCss(defaultPreset);",
				...(needsThemeContext ? ['import { useTheme } from "@vue-styled-components/core";'] : []),
			],
		};
	}
	if (
		framework !== BuiltinHostFramework.Solid &&
		framework !== BuiltinHostFramework.React &&
		framework !== BuiltinHostFramework.Preact
	)
		return undefined;
	const solidThemeModule =
		framework === BuiltinHostFramework.Solid && needsThemeContext
			? /import\s*\{[^}]*\bThemeProvider\b[^}]*\}\s*from\s*["']([^"']+)["']/u.exec(
					context?.document?.document.source ?? "",
				)?.[1]
			: undefined;
	const solidThemeMember = solidThemeModule === undefined ? "" : "readonly theme?: DefaultTheme; ";
	const themeAssignment =
		solidThemeModule === undefined
			? ""
			: "props = { ...props, theme: props.theme ?? useTheme() }; ";
	const importsFromThemeModule = (name: string): boolean =>
		new RegExp(
			`import\\s*(?:type\\s*)?\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*["']${solidThemeModule?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`,
			"u",
		).test(context?.document?.document.source ?? "");
	const themeImports =
		solidThemeModule === undefined
			? []
			: [
					...(importsFromThemeModule("useTheme")
						? []
						: [`import { useTheme } from ${JSON.stringify(solidThemeModule)};`]),
					...(importsFromThemeModule("DefaultTheme")
						? []
						: [`import type { DefaultTheme } from ${JSON.stringify(solidThemeModule)};`]),
				];
	const propsType =
		framework === BuiltinHostFramework.React
			? `{ readonly as?: ${reactTypeBinding}.ElementType; readonly className?: string; readonly style?: ${reactTypeBinding}.CSSProperties; readonly children?: ${reactTypeBinding}.ReactNode; readonly [key: string]: unknown }`
			: framework === BuiltinHostFramework.Preact
				? `{ readonly as?: JSX.ElementType; readonly className?: string; readonly style?: JSX.CSSProperties; readonly children?: JSX.Element; readonly [key: string]: unknown }`
				: `{ readonly as?: string | ((props: Record<string, unknown>) => JSX.Element); readonly class?: string; readonly style?: JSX.CSSProperties; readonly children?: JSX.Element; ${solidThemeMember}readonly [key: string]: unknown }`;
	const propsParameter = `props: ${propsType}`;
	const forwardsRef =
		framework === BuiltinHostFramework.React || framework === BuiltinHostFramework.Preact;
	const forwardRefBinding = "__yumcssForwardRef";
	const forwardRefType =
		framework === BuiltinHostFramework.React
			? `<${tag === undefined ? "unknown" : `${reactTypeBinding}.ComponentRef<${JSON.stringify(tag)}>`}, ${propsType}>`
			: `<HTMLElement, ${propsType}>`;
	const componentStart = forwardsRef
		? `${forwardRefBinding}${forwardRefType}((${propsParameter}, ref) => {`
		: `(${propsParameter}) => { ${themeAssignment}`.trimEnd();
	const componentEnd = forwardsRef ? ")" : "";
	const forwardedRef = forwardsRef ? "ref={ref} " : "";
	const classAttribute = framework === BuiltinHostFramework.Solid ? "class" : "className";
	const hostTypeImports =
		framework === BuiltinHostFramework.React
			? [`import type * as ${reactTypeBinding} from "react";`]
			: framework === BuiltinHostFramework.Preact
				? ['import type { JSX } from "preact";']
				: framework === BuiltinHostFramework.Solid
					? ['import type { JSX } from "solid-js";', ...themeImports]
					: [];
	const forwardRefImports =
		framework === BuiltinHostFramework.React
			? [`import { forwardRef as ${forwardRefBinding} } from "react";`]
			: framework === BuiltinHostFramework.Preact
				? [`import { forwardRef as ${forwardRefBinding} } from "preact/compat";`]
				: [];
	const attrsValue =
		componentAttrs === undefined
			? "{}"
			: /=>|\bfunction\b/.test(componentAttrs)
				? `(${componentAttrs})(props)`
				: `(${componentAttrs})`;
	const forwardedFilter = forwardedPropPredicate(program, componentPropNames ?? []);
	const mergedClass =
		inheritedClass === undefined
			? `runtimeCss.props(style, attrs.${classAttribute}, props.${classAttribute}).className`
			: `composedCx.vars(style, ${JSON.stringify(inheritedClass)}, attrs.${classAttribute}, props.${classAttribute}).class`;
	const composedCxBinding =
		inheritedClass === undefined ? "" : "const composedCx = createCx({ css: runtimeCss }); ";
	if (tag === undefined) {
		return {
			text: `${componentStart} ${composedCxBinding}const style = runtimeCss.vars(${object}); const attrs: ${propsType} = ${attrsValue}; const { as: _as, ...rest } = props; const { as: _attrsAs, ...attrsProps } = attrs; const ResolvedComponent = attrs.as ?? props.as ?? (${componentExpression}); const forwarded = ${forwardedPropsExpression(forwardedFilter)}; return <ResolvedComponent {...forwarded} ${forwardedRef}${classAttribute}={${mergedClass}} style={{ ...props.style, ...style.style, ...attrs.style }} />; }${componentEnd}`,
			componentExpression: true,
			imports: [
				...hostTypeImports,
				...forwardRefImports,
				...(inheritedClass === undefined ? [] : ['import { createCx } from "yumcss/cx";']),
				'import { createRuntimeCss } from "yumcss/css/runtime";',
				'import { defaultPreset } from "yumcss/preset/default";',
				"const runtimeCss = createRuntimeCss(defaultPreset);",
			],
		};
	}
	const solidIntrinsic = framework === BuiltinHostFramework.Solid;
	const renderedComponent = solidIntrinsic
		? `<Dynamic component={ResolvedComponent} {...forwarded} ${forwardedRef}${classAttribute}={${mergedClass}} style={{ ...props.style, ...style.style, ...attrs.style }} />`
		: `<ResolvedComponent {...forwarded} ${forwardedRef}${classAttribute}={${mergedClass}} style={{ ...props.style, ...style.style, ...attrs.style }} />`;
	return {
		text: `${componentStart} ${composedCxBinding}const style = runtimeCss.vars(${object}); const attrs: ${propsType} = ${attrsValue}; const ResolvedComponent = attrs.as ?? props.as ?? ${JSON.stringify(tag)}; const { as: _as, ...rest } = props; const { as: _attrsAs, ...attrsProps } = attrs; const forwarded = ${forwardedPropsExpression(forwardedFilter)}; return ${renderedComponent}; }${componentEnd}`,
		componentExpression: true,
		imports: [
			...hostTypeImports,
			...forwardRefImports,
			...(solidIntrinsic ? ['import { Dynamic } from "solid-js/web";'] : []),
			...(inheritedClass === undefined ? [] : ['import { createCx } from "yumcss/cx";']),
			'import { createRuntimeCss } from "yumcss/css/runtime";',
			'import { defaultPreset } from "yumcss/preset/default";',
			"const runtimeCss = createRuntimeCss(defaultPreset);",
		],
	};
}

/**
 * Preserve a styled component's host API without retaining a CSS runtime.
 * Static declarations are emitted through `css.class`; only the component
 * wrapper remains because consumers may import the styled binding from other
 * modules that are outside the current codemod file.
 */
function generatedBinding(source: string | undefined, base: string): string {
	const existing = source ?? "";
	let candidate = base;
	let suffix = 2;
	while (new RegExp(`\\b${candidate}\\b`, "u").test(existing)) {
		candidate = `${base}${suffix}`;
		suffix++;
	}
	return candidate;
}

const YUMCSS_SLOT_MODULE_PATH = "__yumcss/slot.tsx";
const YUMCSS_SLOT_MODULE_CONTENT = `import { createElement, forwardRef } from "react";
import type { ComponentPropsWithoutRef, ComponentRef, CSSProperties, ElementType, ReactElement, Ref } from "react";

type YumCSSSlotTransientProps<Prefix extends string> = {
	readonly [key in \`\${Prefix}\${string}\`]?: unknown;
};
type YumCSSSlotProps<Component extends ElementType, Prefix extends string> = Omit<ComponentPropsWithoutRef<Component>, "as" | "className"> & YumCSSSlotTransientProps<Prefix> & {
	readonly as?: Component;
	readonly className?: string;
	readonly ref?: Ref<ComponentRef<Component>>;
};
type YumCSSSlotComponent<DefaultComponent extends ElementType, Prefix extends string> = <Component extends ElementType = DefaultComponent>(
	props: YumCSSSlotProps<Component, Prefix>,
) => ReactElement | null;
type YumCSSSlotRuntimeProps = Record<string, unknown> & {
	readonly as?: ElementType;
	readonly className?: string;
	readonly style?: CSSProperties;
};
type YumCSSSlotOptions<DefaultComponent extends ElementType, Prefix extends string> = {
	readonly defaultComponent: DefaultComponent;
	readonly style: string;
	readonly stableClass: string;
	readonly inheritedClass?: string;
	readonly classAttribute: string;
	readonly filteredPropPrefixes: readonly Prefix[];
	readonly attrs: Readonly<Record<string, unknown>> & {
		readonly as?: ElementType;
		readonly className?: string;
		readonly style?: CSSProperties;
	};
	readonly joinClass: (...values: (string | undefined)[]) => string;
};
const isYumCSSSlotElementType = (value: unknown): value is ElementType =>
	typeof value === "string" ||
	typeof value === "function" ||
	typeof value === "symbol" ||
	(typeof value === "object" && value !== null);

export const __yumcssSlot = <DefaultComponent extends ElementType, Prefix extends string = never>({
	defaultComponent,
	style,
	stableClass,
	inheritedClass,
	classAttribute,
	filteredPropPrefixes,
	attrs,
	joinClass,
}: YumCSSSlotOptions<DefaultComponent, Prefix>) => {
	const component = forwardRef<unknown, YumCSSSlotRuntimeProps>((props, ref) => {
		const Component = isYumCSSSlotElementType(props.as) ? props.as : defaultComponent;
		const { as: _as, ...rest } = props;
		const { as: _attrsAs, ...attrsProps } = attrs;
		const forwarded =
			filteredPropPrefixes.length === 0
				? { ...rest, ...attrsProps }
				: Object.fromEntries(
						[...Object.entries(rest), ...Object.entries(attrsProps)].filter(
							([key]) => !filteredPropPrefixes.some((prefix) => key.startsWith(prefix)),
						),
					);
		const attrsClassName = typeof attrs.className === "string" ? attrs.className : undefined;
		const propsClassName = typeof props.className === "string" ? props.className : undefined;
		return createElement(Component, {
			...forwarded,
			ref,
			[classAttribute]: joinClass(
				style,
				stableClass,
				inheritedClass,
				attrsClassName,
				propsClassName,
			),
		});
	});
	return Object.assign(component as unknown as YumCSSSlotComponent<DefaultComponent, Prefix>, {
		__yumcssClassName: stableClass,
	});
};
`;
const YUMCSS_PREACT_SLOT_MODULE_PATH = "__yumcss/preact-slot.tsx";
const YUMCSS_PREACT_SLOT_MODULE_CONTENT = `import { createElement, forwardRef } from "preact/compat";
import type { ComponentProps, ComponentType, JSX, Ref } from "preact";

type YumCSSSlotTarget = ComponentType<any> | keyof JSX.IntrinsicElements;
type YumCSSRefTarget<Component extends YumCSSSlotTarget> = ComponentProps<Component> extends {
	readonly ref?: Ref<infer Target>;
}
	? Target
	: unknown;
type YumCSSSlotTransientProps<Prefix extends string> = {
	readonly [key in \`\${Prefix}\${string}\`]?: unknown;
};
type YumCSSSlotProps<Component extends YumCSSSlotTarget, Prefix extends string> = Omit<
	ComponentProps<Component>,
	"as" | "class" | "className"
	> & YumCSSSlotTransientProps<Prefix> & {
	readonly as?: Component;
	readonly className?: string;
	readonly ref?: Ref<YumCSSRefTarget<Component>>;
};
type YumCSSSlotComponent<DefaultComponent extends YumCSSSlotTarget, Prefix extends string> = <
	Component extends YumCSSSlotTarget = DefaultComponent,
>(props: YumCSSSlotProps<Component, Prefix>) => JSX.Element | null;
type YumCSSSlotRuntimeProps = Record<string, unknown> & {
	readonly as?: YumCSSSlotTarget;
	readonly className?: string;
};
type YumCSSSlotOptions<DefaultComponent extends YumCSSSlotTarget, Prefix extends string> = {
	readonly defaultComponent: DefaultComponent;
	readonly style: string;
	readonly stableClass: string;
	readonly inheritedClass?: string;
	readonly classAttribute: string;
	readonly filteredPropPrefixes: readonly Prefix[];
	readonly attrs: Readonly<Record<string, unknown>> & {
		readonly as?: YumCSSSlotTarget;
		readonly className?: string;
	};
	readonly joinClass: (...values: (string | undefined)[]) => string;
};
const isYumCSSSlotTarget = (value: unknown): value is YumCSSSlotTarget =>
	typeof value === "string" || typeof value === "function";

export const __yumcssSlot = <DefaultComponent extends YumCSSSlotTarget, Prefix extends string = never>({
	defaultComponent,
	style,
	stableClass,
	inheritedClass,
	classAttribute,
	filteredPropPrefixes,
	attrs,
	joinClass,
}: YumCSSSlotOptions<DefaultComponent, Prefix>) => {
	const component = forwardRef<unknown, YumCSSSlotRuntimeProps>((props, ref) => {
		const Component = isYumCSSSlotTarget(props.as) ? props.as : defaultComponent;
		const { as: _as, ...rest } = props;
		const { as: _attrsAs, ...attrsProps } = attrs;
		const forwarded =
			filteredPropPrefixes.length === 0
				? { ...rest, ...attrsProps }
				: Object.fromEntries(
						[...Object.entries(rest), ...Object.entries(attrsProps)].filter(
							([key]) => !filteredPropPrefixes.some((prefix) => key.startsWith(prefix)),
						),
					);
		return createElement(Component, {
			...forwarded,
			ref,
			[classAttribute]: joinClass(style, stableClass, inheritedClass, attrs.className, props.className),
		});
	});
	return Object.assign(component as unknown as YumCSSSlotComponent<DefaultComponent, Prefix>, {
		__yumcssClassName: stableClass,
	});
};
`;
const YUMCSS_SOLID_SLOT_MODULE_PATH = "__yumcss/solid-slot.tsx";
const YUMCSS_SOLID_SLOT_MODULE_CONTENT = `import { Dynamic } from "solid-js/web";

type YumCSSSlotProps = Record<string, any> & { as?: any };
type YumCSSSlotOptions = {
	readonly defaultComponent: any;
	readonly style: string;
	readonly stableClass: string;
	readonly inheritedClass?: string;
	readonly classAttribute: string;
	readonly filteredPropPrefixes: readonly string[];
	readonly attrs: Record<string, any>;
	readonly joinClass: (...values: any[]) => string;
};

export const __yumcssSlot = ({
	defaultComponent,
	style,
	stableClass,
	inheritedClass,
	classAttribute,
	filteredPropPrefixes,
	attrs,
	joinClass,
}: YumCSSSlotOptions) => {
	const component = (props: YumCSSSlotProps) => {
		const Component = attrs.as ?? props.as ?? defaultComponent;
		const { as: _as, ...rest } = props;
	const { as: _attrsAs, ...attrsProps } = attrs;
		const forwarded = filteredPropPrefixes.length === 0 ? { ...rest, ...attrsProps } : Object.fromEntries([...Object.entries(rest), ...Object.entries(attrsProps)].filter(([key]) => !filteredPropPrefixes.some((prefix) => key.startsWith(prefix))));
		return <Dynamic component={Component} {...forwarded} {...{ [classAttribute]: joinClass(style, stableClass, inheritedClass, attrs[classAttribute], props[classAttribute]) }} />;
	};
	component.__yumcssClassName = stableClass;
	return component;
};
`;

const YUMCSS_RECIPE_MODULE_PATH = "__yumcss/recipe.ts";
const YUMCSS_RECIPE_MODULE_CONTENT = `import type { StyleObject } from "yumcss/types/typings";

type RecipeSelection = Readonly<Record<string, string | boolean | undefined>>;
type StyleRecord = StyleObject;
type SlotStyleMap = Readonly<Record<string, StyleRecord>>;
type SlotVariantMap = Readonly<Record<string, SlotStyleMap>>;
type SlotVariants = Readonly<Record<string, SlotVariantMap>>;
type RecipeDefinition = {
  readonly base?: StyleRecord;
  readonly variants?: Readonly<Record<string, Readonly<Record<string, StyleRecord>>>>;
  readonly defaultVariants?: RecipeSelection;
  readonly compoundVariants?: readonly { readonly when: Readonly<Record<string, string | boolean>>; readonly style: StyleRecord }[];
};
type SlotRecipeDefinition = RecipeDefinition & {
  readonly slots: SlotStyleMap;
  readonly slotVariants?: SlotVariants;
};
type CssClass = { readonly class: (...styles: StyleRecord[]) => string };

const selectedValues = (definition: RecipeDefinition, selection: RecipeSelection) => {
  const values: Record<string, string | boolean> = {};
  for (const [name, variants] of Object.entries(definition.variants ?? {})) {
    const value = selection[name] ?? definition.defaultVariants?.[name];
    if (value !== undefined && variants[String(value)] !== undefined) values[name] = value;
  }
  return values;
};

const matches = (
  selection: RecipeSelection,
  conditions: Readonly<Record<string, string | boolean>>,
) => Object.entries(conditions).every(([key, value]) => selection[key] === value);

export const createRecipe = (css: CssClass, definition: RecipeDefinition) =>
  (selection: RecipeSelection = {}) => {
    const values = selectedValues(definition, selection);
	const styles: StyleRecord[] = [];
    if (definition.base !== undefined) styles.push(definition.base);
    for (const [name, value] of Object.entries(values)) {
      const style = definition.variants?.[name]?.[String(value)];
      if (style !== undefined) styles.push(style);
    }
    for (const compound of definition.compoundVariants ?? []) {
      if (matches({ ...values, ...selection }, compound.when)) styles.push(compound.style);
    }
    const generated = css.class(...styles);
    const extra = selection.className;
    return extra === undefined || extra === "" ? generated : generated + " " + extra;
  };

export const createSlotRecipe = (css: CssClass, definition: SlotRecipeDefinition) =>
  (selection: RecipeSelection = {}) => {
    const values = selectedValues(definition, selection);
    const output: Record<string, string> = {};
    for (const [slot, base] of Object.entries(definition.slots)) {
		const styles: StyleRecord[] = [base];
      for (const [name, value] of Object.entries(values)) {
        const style = definition.slotVariants?.[name]?.[String(value)]?.[slot];
        if (style !== undefined) styles.push(style);
      }
      output[slot] = css.class(...styles);
    }
    return output;
  };
`;

function sharedSlotModule(
	context: AdapterEmitContext | undefined,
	framework: BuiltinHostFramework,
): { readonly importPath: string; readonly file: AdapterGeneratedFile } | undefined {
	const root = context?.config.root;
	const file = context?.file;
	if (root === undefined || file === undefined) return undefined;
	const projectFile = isAbsoluteDocumentPath(file) ? relativeDocumentPath(root, file) : file;
	const modulePath =
		framework === BuiltinHostFramework.Solid
			? YUMCSS_SOLID_SLOT_MODULE_PATH
			: framework === BuiltinHostFramework.Preact
				? YUMCSS_PREACT_SLOT_MODULE_PATH
				: YUMCSS_SLOT_MODULE_PATH;
	const moduleContent =
		framework === BuiltinHostFramework.Solid
			? YUMCSS_SOLID_SLOT_MODULE_CONTENT
			: framework === BuiltinHostFramework.Preact
				? YUMCSS_PREACT_SLOT_MODULE_CONTENT
				: YUMCSS_SLOT_MODULE_CONTENT;
	let importPath = relativeDocumentPath(
		dirnameDocumentPath(projectFile),
		modulePath.replace(/\.(?:[cm]?tsx?|jsx?)$/u, ""),
	);
	if (!importPath.startsWith(".")) importPath = `./${importPath}`;
	return {
		importPath,
		file: {
			path: modulePath,
			purpose: "shared static component slot helper",
			content: moduleContent,
		},
	};
}

function sharedRecipeModule(
	context: AdapterEmitContext | undefined,
): { readonly importPath: string; readonly file: AdapterGeneratedFile } | undefined {
	const root = context?.config.root;
	const file = context?.file;
	if (file === undefined) return undefined;
	if (isAbsoluteDocumentPath(file) && root === undefined) return undefined;
	const projectFile = isAbsoluteDocumentPath(file) ? relativeDocumentPath(root!, file) : file;
	let importPath = relativeDocumentPath(
		dirnameDocumentPath(projectFile),
		YUMCSS_RECIPE_MODULE_PATH.replace(/\.(?:[cm]?tsx?|jsx?)$/u, ""),
	);
	if (!importPath.startsWith(".")) importPath = `./${importPath}`;
	return {
		importPath,
		file: {
			path: YUMCSS_RECIPE_MODULE_PATH,
			purpose: "shared recipe runtime used by migrated source",
			content: YUMCSS_RECIPE_MODULE_CONTENT,
		},
	};
}

function recipeRuntime(
	context: AdapterEmitContext | undefined,
	imported: "createRecipe" | "createSlotRecipe",
): {
	readonly binding: string;
	readonly imports: readonly string[];
	readonly generatedStatements: readonly string[];
	readonly generatedFiles?: readonly AdapterGeneratedFile[];
} {
	const binding = generatedBinding(context?.document?.document.source, `__yumcss${imported}`);
	const sharedModule = sharedRecipeModule(context);
	if (sharedModule !== undefined) {
		return {
			binding,
			imports: [`import { ${imported} as ${binding} } from "${sharedModule.importPath}";`],
			generatedStatements: [],
			generatedFiles: [sharedModule.file],
		};
	}
	const inlineContent = YUMCSS_RECIPE_MODULE_CONTENT.replaceAll(
		"export const createRecipe",
		`const ${imported === "createRecipe" ? binding : "createRecipe"}`,
	).replaceAll(
		"export const createSlotRecipe",
		`const ${imported === "createSlotRecipe" ? binding : "createSlotRecipe"}`,
	);
	return {
		binding,
		imports: [],
		generatedStatements: [inlineContent],
	};
}

function staticComponent(
	program: StyleProgram,
	programObject: AdapterRenderers["programObject"],
	context: AdapterEmitContext | undefined,
):
	| {
			text: string;
			imports: readonly string[];
			generatedStatements: readonly string[];
			generatedFiles?: readonly AdapterGeneratedFile[];
	  }
	| undefined {
	const host = context?.host;
	const subject = host?.subject ?? program.source?.subject;
	const framework = host?.framework ?? program.source?.framework;
	if (host?.binding === undefined || subject === undefined || framework === undefined)
		return undefined;
	if (
		program.rules.some(function containsDynamic(rule): boolean {
			return (
				rule.declarations.some(
					(declaration) => declaration.value.kind === StyleValueKindTag.Dynamic,
				) || rule.children.some(containsDynamic)
			);
		})
	)
		return undefined;
	if (
		framework !== BuiltinHostFramework.React &&
		framework !== BuiltinHostFramework.Preact &&
		framework !== BuiltinHostFramework.Solid &&
		framework !== BuiltinHostFramework.Vue
	)
		return undefined;
	const tag = intrinsicTagForSubject(subject);
	const base = componentExpressionForSubject(subject);
	if (tag === undefined && base === undefined) return undefined;
	const classAttribute = framework === BuiltinHostFramework.Solid ? "class" : "className";
	const attrs = host.subjectAttrs ?? componentAttrsExpressionForSubject(subject);
	const componentPropNames = componentPropNamesForSubject(subject);
	if (attrs !== undefined && /=>|\bfunction\b/.test(attrs)) return undefined;
	const stableClass =
		host.stableClassName ??
		CodemodStyleIdentity.className(context?.file ?? "component", host.binding);
	const inheritedClass =
		subject === undefined ? undefined : composedBaseClassName(subject, context);
	const loweredProgram = lowerComposedBaseProgram(program, context);
	const style =
		inheritedClass === undefined
			? `css.class(${programObject(loweredProgram)})`
			: `css(${programObject(loweredProgram)})`;
	const attrsExpression = attrs === undefined ? "{}" : `(${attrs})`;
	const sourceText = context?.document?.document.source;
	const composedCxBinding =
		inheritedClass === undefined ? undefined : generatedBinding(sourceText, "composedCx");
	const sharedModule = sharedSlotModule(context, framework);
	const slotBinding = generatedBinding(sourceText, "__yumcssSlot");
	const filteredPropPrefixes = JSON.stringify(program.source?.hostPropFilter?.prefixes ?? []);
	const slotHelper =
		sharedModule === undefined
			? framework === BuiltinHostFramework.Solid
				? `const ${slotBinding} = ({ defaultComponent, style, stableClass, inheritedClass, classAttribute, filteredPropPrefixes, attrs, joinClass }) => { const component = (props) => { const Component = attrs.as ?? props.as ?? defaultComponent; const { as: _as, ...rest } = props; const { as: _attrsAs, ...attrsProps } = attrs; const forwarded = filteredPropPrefixes.length === 0 ? { ...rest, ...attrsProps } : Object.fromEntries([...Object.entries(rest), ...Object.entries(attrsProps)].filter(([key]) => !filteredPropPrefixes.some((prefix) => key.startsWith(prefix)))); return <Dynamic component={Component} {...forwarded} {...{ [classAttribute]: joinClass(style, stableClass, inheritedClass, attrs[classAttribute], props[classAttribute]) }} />; }; component.__yumcssClassName = stableClass; return component; };`
				: `const ${slotBinding} = ({ defaultComponent, style, stableClass, inheritedClass, classAttribute, filteredPropPrefixes, attrs, joinClass }) => { const component = (props) => { const Component = attrs.as ?? props.as ?? defaultComponent; const { as: _as, ...rest } = props; const { as: _attrsAs, ...attrsProps } = attrs; const forwarded = filteredPropPrefixes.length === 0 ? { ...rest, ...attrsProps } : Object.fromEntries([...Object.entries(rest), ...Object.entries(attrsProps)].filter(([key]) => !filteredPropPrefixes.some((prefix) => key.startsWith(prefix)))); return <Component {...forwarded} {...{ [classAttribute]: joinClass(style, stableClass, inheritedClass, attrs[classAttribute], props[classAttribute]) }} />; }; component.__yumcssClassName = stableClass; return component; };`
			: undefined;
	const slotImport =
		sharedModule === undefined
			? []
			: [
					`import { __yumcssSlot${slotBinding === "__yumcssSlot" ? "" : ` as ${slotBinding}`} } from "${sharedModule.importPath}";`,
				];
	if (framework === BuiltinHostFramework.Vue) {
		const tagExpression = tag === undefined ? `(${base})` : JSON.stringify(tag);
		const forwardedAttrs =
			componentPropNames === undefined || componentPropNames.length === 0
				? "attrs"
				: `Object.fromEntries(Object.entries(attrs).filter(([key]) => !${JSON.stringify(componentPropNames)}.includes(key)))`;
		return {
			text: `defineComponent({ inheritAttrs: false, setup(_props, { attrs: rawAttrs, slots }) { const attrs = rawAttrs; const style = ${style}; return () => h(${tagExpression}, { ...${forwardedAttrs}, class: cx(style, normalizeClass(attrs.class)) }, slots.default?.()); } })`,
			imports: [
				'import { defineComponent, h, normalizeClass } from "vue";',
				'import { createUnsafeCss } from "yumcss/unsafe/css";',
				'import { createCx } from "yumcss/cx";',
				"const css = createUnsafeCss();",
				"const cx = createCx();",
			],
			generatedStatements: [],
		};
	}
	const joinClass = composedCxBinding ?? "cx";
	const defaultComponent = tag === undefined ? `(${base})` : JSON.stringify(tag);
	const inheritedClassExpression =
		inheritedClass === undefined ? "undefined" : JSON.stringify(inheritedClass);
	return {
		text: `${slotBinding}({ defaultComponent: ${defaultComponent}, style: ${style}, stableClass: ${JSON.stringify(stableClass)}, inheritedClass: ${inheritedClassExpression}, classAttribute: ${JSON.stringify(classAttribute)}, filteredPropPrefixes: ${filteredPropPrefixes}, attrs: ${attrsExpression}, joinClass: ${joinClass} })`,
		imports: [
			...(sharedModule === undefined && framework === BuiltinHostFramework.Solid
				? ['import { Dynamic } from "solid-js/web";']
				: []),
			'import { createUnsafeCss } from "yumcss/unsafe/css";',
			"const css = createUnsafeCss();",
			'import { createCx } from "yumcss/cx";',
			"const cx = createCx();",
			...slotImport,
		],
		generatedStatements: [
			...(slotHelper === undefined ? [] : [slotHelper]),
			...(composedCxBinding === undefined
				? []
				: [`const ${composedCxBinding} = createCx({ css });`]),
		],
		...(sharedModule === undefined ? {} : { generatedFiles: [sharedModule.file] }),
	};
}

function selectProgramDeclarations(
	program: StyleProgram,
	select: (value: StyleProgram["declarations"][number]["value"]) => boolean,
): StyleProgram {
	const selectRule = (
		rule: StyleProgram["rules"][number],
	): StyleProgram["rules"][number] | undefined => {
		const declarations = rule.declarations.filter((declaration) => select(declaration.value));
		const children = rule.children.flatMap((child) => {
			const selected = selectRule(child);
			return selected === undefined ? [] : [selected];
		});
		return declarations.length === 0 && children.length === 0
			? undefined
			: { ...rule, declarations, children };
	};
	return {
		...program,
		declarations: program.declarations.filter((declaration) => select(declaration.value)),
		rules: program.rules.flatMap((rule) => {
			const selected = selectRule(rule);
			return selected === undefined ? [] : [selected];
		}),
		residuals: [],
	};
}

/**
 * Lower a dynamic styled rule to static atoms plus inline custom properties.
 * This is still a runtime value path, but it does not create or inject CSS at
 * runtime; only values that genuinely depend on props/theme stay dynamic.
 */
function hybridComponent(
	program: StyleProgram,
	programObject: AdapterRenderers["programObject"],
	context: AdapterEmitContext | undefined,
): { text: string; imports: readonly string[] } | undefined {
	const host = context?.host;
	const subject = host?.subject ?? program.source?.subject;
	const framework = host?.framework ?? program.source?.framework;
	const template = program.source?.template;
	if (
		host?.binding === undefined ||
		subject === undefined ||
		framework === undefined ||
		program.residuals.some((residual) => residual.kind === StyleProgramResidualKindTag.Parse) ||
		(template !== undefined && hasComponentSelectorInterpolation(template)) ||
		/\bLiveEditor\b/.test(subject)
	)
		return undefined;
	if (
		framework !== BuiltinHostFramework.React &&
		framework !== BuiltinHostFramework.Preact &&
		framework !== BuiltinHostFramework.Solid
	)
		return undefined;
	const tag = intrinsicTagForSubject(subject);
	const base = componentExpressionForSubject(subject);
	if (tag === undefined && base === undefined) return undefined;
	const hasDynamic = program.rules.some(function containsDynamic(rule): boolean {
		return (
			rule.declarations.some(
				(declaration) => declaration.value.kind === StyleValueKindTag.Dynamic,
			) || rule.children.some(containsDynamic)
		);
	});
	if (!hasDynamic) return undefined;
	const staticProgram = lowerComposedBaseProgram(
		selectProgramDeclarations(program, (value) => value.kind !== StyleValueKindTag.Dynamic),
		context,
	);
	const dynamicProgram = lowerComposedBaseProgram(
		selectProgramDeclarations(program, (value) => value.kind === StyleValueKindTag.Dynamic),
		context,
	);
	const source = context?.document?.document.source;
	const needsThemeContext = hasThemeContextValues(program, source);
	const dynamicObject = programObject(
		mapThemeRuntimeValues(mapRuntimeProps(dynamicProgram, "props"), source, "props"),
	);
	const classAttribute = framework === BuiltinHostFramework.Solid ? "class" : "className";
	const attrs = host.subjectAttrs ?? componentAttrsExpressionForSubject(subject);
	if (attrs !== undefined && /=>|\bfunction\b/.test(attrs)) return undefined;
	const attrsExpression = attrs === undefined ? "{}" : `(${attrs})`;
	const themeContextAssignment = needsThemeContext
		? "props = { ...props, theme: props.theme ?? useYumCSSTheme() };"
		: "";
	const inheritedClass =
		subject === undefined ? undefined : composedBaseClassName(subject, context);
	const stableClass =
		host.stableClassName ??
		CodemodStyleIdentity.className(context?.file ?? "component", host.binding);
	const staticClass =
		staticProgram.rules.length === 0
			? '""'
			: inheritedClass === undefined
				? `css.class(${programObject(staticProgram)})`
				: `css(${programObject(staticProgram)})`;
	const mergedClass =
		inheritedClass === undefined
			? `css.props(staticClass, dynamic, ${JSON.stringify(stableClass)}, attrs.${classAttribute}, props.${classAttribute}).className`
			: `composedCx.vars(staticClass, dynamic, ${JSON.stringify(inheritedClass)}, ${JSON.stringify(stableClass)}, attrs.${classAttribute}, props.${classAttribute}).class`;
	const composedCxBinding =
		inheritedClass === undefined ? "" : "const composedCx = createCx({ css }); ";
	const forwardedFilter = forwardedPropPredicate(program);
	return {
		text: `(() => { ${composedCxBinding}const staticClass = ${staticClass}; const component = (props) => { ${themeContextAssignment} const dynamic = css.vars(${dynamicObject}); const attrs = ${attrsExpression}; const Component = attrs.as ?? props.as ?? ${tag === undefined ? `(${base})` : JSON.stringify(tag)}; const { as: _as, ...rest } = props; const { as: _attrsAs, ...attrsProps } = attrs; const forwarded = ${forwardedPropsExpression(forwardedFilter)}; return <Component {...forwarded} ${classAttribute}={${mergedClass}} style={{ ...props.style, ...dynamic.style, ...attrs.style }} />; }; component.__yumcssClassName = ${JSON.stringify(stableClass)}; return component; })()`,
		imports: [
			'import { createUnsafeCss } from "yumcss/unsafe/css";',
			"const css = createUnsafeCss();",
			...(inheritedClass === undefined ? [] : ['import { createCx } from "yumcss/cx";']),
			...(needsThemeContext ? ['import { useYumCSSTheme } from "yumcss/theme";'] : []),
		],
	};
}

function runtimeKeyframes(program: StyleProgram, context: AdapterEmitContext | undefined): string {
	const rule = program.rules[0]!;
	const name = `pw-kf-${(context?.host?.binding ?? rule.name ?? "animation").replace(
		/[^A-Za-z0-9_-]/g,
		"-",
	)}`;
	const children = rule.children.map(
		(child) =>
			`{ kind: "style", selector: ${JSON.stringify(child.selector ?? "from")}, declarations: [${child.declarations
				.map(
					(declaration) =>
						`{ property: ${JSON.stringify(declaration.property)}, value: ${runtimeValue(declaration.value)} }`,
				)
				.join(", ")}] }`,
	);
	return `(() => { const name = ${JSON.stringify(name)}; runtimeCss.sheet.registerSemanticRules([{ kind: "keyframes", name, children: [${children.join(", ")}] }]); return name; })()`;
}

function jssNamedClassMap(
	program: StyleProgram,
	renderProgramObject: (program: StyleProgram) => string,
): string | undefined {
	if (program.source?.adapter !== CodemodAdapterId.Jss) return undefined;
	const names = new Set<string>();
	for (const rule of program.rules) {
		if (rule.name !== undefined) names.add(rule.name);
		for (const condition of rule.conditions) {
			if (condition.kind === SemanticConditionKindTag.Named) names.add(condition.name);
		}
		for (const declaration of rule.declarations) {
			for (const condition of declaration.conditions) {
				if (condition.kind === SemanticConditionKindTag.Named) names.add(condition.name);
			}
		}
	}
	if (names.size === 0) return undefined;
	const entries = [...names].map((name) => {
		const rules: StyleRule[] = program.rules.flatMap((rule): StyleRule[] => {
			if (rule.name === name) {
				const { name: _name, ...unnamedRule } = rule;
				return [unnamedRule];
			}
			const ruleConditionMatch = rule.conditions.some(
				(condition) => condition.kind === SemanticConditionKindTag.Named && condition.name === name,
			);
			const declarations = rule.declarations
				.filter(
					(declaration) =>
						ruleConditionMatch ||
						declaration.conditions.some(
							(condition) =>
								condition.kind === SemanticConditionKindTag.Named && condition.name === name,
						),
				)
				.map((declaration) => ({
					...declaration,
					conditions: declaration.conditions.filter(
						(condition) => condition.kind !== SemanticConditionKindTag.Named,
					),
				}));
			if (declarations.length === 0) return [];
			const selectedRule: StyleRule = {
				...rule,
				conditions: rule.conditions.filter(
					(condition) => condition.kind !== SemanticConditionKindTag.Named,
				),
				declarations,
			};
			return [selectedRule];
		});
		const single = {
			...program,
			rules,
			declarations: rules.flatMap((rule) => rule.declarations),
		};
		return `${JSON.stringify(name)}: css.class(${renderProgramObject(single)})`;
	});
	return `{ ${entries.join(", ")} }`;
}

function runtimeGlobalRule(rule: StyleProgram["rules"][number], root: boolean): string {
	const kind = root && rule.kind === StyleRuleKindTag.Style ? StyleRuleKindTag.Global : rule.kind;
	const conditions = rule.conditions.map(
		(condition) => condition.raw ?? condition.value ?? condition.name,
	);
	return `{ kind: ${JSON.stringify(kind)}, selector: ${JSON.stringify(rule.selector)}, conditions: ${JSON.stringify(conditions)}, declarations: [${rule.declarations
		.map(
			(declaration) =>
				`{ property: ${JSON.stringify(declaration.property)}, value: ${runtimeValue(declaration.value)} }`,
		)
		.join(", ")}], children: [${rule.children
		.map((child) => runtimeGlobalRule(child, false))
		.join(", ")}] }`;
}

function runtimeGlobalRules(program: StyleProgram): string {
	const rules: StyleProgram["rules"][number][] = [];
	for (const rule of program.rules) {
		if (rule.declarations.length === 0) rules.push(...rule.children);
		else rules.push(rule);
	}
	return rules.map((rule) => runtimeGlobalRule(rule, true)).join(", ");
}

function runtimeGlobalTemplate(
	program: StyleProgram,
	context: AdapterEmitContext | undefined,
): string | undefined {
	const template = program.source?.template;
	if (template === undefined) return undefined;
	const binding = context?.host?.binding ?? String(program.source?.start ?? "template");
	const file = context?.file ?? "template";
	const id = `pw-global-${CodemodStyleIdentity.className(file, binding)}`;
	return `(runtimeCss.sheet.register([{ id: ${JSON.stringify(id)}, css: ${runtimeTemplateExpression(template, file)}, priority: 0 }]), null)`;
}

function runtimeTemplateExpression(template: string, file?: string, parameter = "props"): string {
	const pieces: string[] = [];
	let cursor = 0;
	for (let index = 0; index < template.length; index++) {
		if (template[index] !== "$" || template[index + 1] !== "{") continue;
		const block = SourcePass.matchBlock(template, index + 1);
		if (block === null) continue;
		const staticPart = template.slice(cursor, index);
		if (staticPart !== "") pieces.push(JSON.stringify(staticPart));
		const expression = block.body.trim().replace(/\bcss(?:\s*<[^`]*>)?\s*`/g, "`");
		const subject =
			/^(?:\(\s*[^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*([A-Z_$][\w$]*)$/.exec(expression)?.[1] ??
			(/^[A-Z_$][\w$]*$/.test(expression) ? expression : undefined);
		if (subject !== undefined) {
			const fallback =
				file === undefined
					? `.pw-sc-${subject}`
					: `.${CodemodStyleIdentity.className(file, subject)}`;
			pieces.push(
				`(typeof ${subject} !== "undefined" && typeof ${subject}.__yumcssClassName === "string" ? "." + ${subject}.__yumcssClassName : ${JSON.stringify(fallback)})`,
			);
		} else if (/=>|^function\b/.test(expression)) {
			// styled-components omits nullish interpolations. Keeping that
			// invariant matters for SSR parity: String(undefined) would emit an
			// invalid declaration and is observably different from the source.
			const argument = parameter === "undefined" ? "" : parameter;
			pieces.push(`String(((${expression})(${argument})) ?? "")`);
		} else {
			const value = `((${expression}) as unknown)`;
			const argument = parameter === "undefined" ? "" : parameter;
			pieces.push(
				`String((typeof ${value} === "function" ? (${value} as (...args: readonly unknown[]) => unknown)(${argument}) : ${value}) ?? "")`,
			);
		}
		index = block.end - 1;
		cursor = block.end;
	}
	if (cursor < template.length) pieces.push(JSON.stringify(template.slice(cursor)));
	if (pieces.length === 0) return JSON.stringify(template);
	return pieces.join(" + ");
}

function runtimeHostTemplateExpression(
	program: StyleProgram,
	context: AdapterEmitContext | undefined,
): { text: string; imports: readonly string[] } | undefined {
	const host = program.source;
	const template = host?.template;
	if (
		host?.hostOpenTag === undefined ||
		host.hostStyleAttributes === undefined ||
		template === undefined
	)
		return undefined;
	const framework =
		host.framework ??
		context?.document?.framework ??
		(/\.(?:jsx|tsx|mdx)$/.test(context?.file ?? "") ? "react" : undefined);
	const stableClass = CodemodStyleIdentity.className(
		context?.file ?? "host",
		`template-${host.start ?? "0"}`,
	);
	const cssText = `".${stableClass}{" + ${runtimeTemplateExpression(template, context?.file, "undefined")} + "}"`;
	const classExpression = `(() => { const __compiledCss = ${cssText}; runtimeCss.sheet.register([{ id: ${JSON.stringify(stableClass)} + ":" + __compiledCss, css: __compiledCss, priority: 0 }]); return ${JSON.stringify(stableClass)}; })()`;
	const rendered = JsxStyleHost.render(
		host.hostOpenTag,
		host.hostStyleAttributes,
		classExpression,
		framework,
		undefined,
		host.hostTag,
	);
	return {
		text: rendered.text,
		imports: [
			'import { createRuntimeCss } from "yumcss/css/runtime";',
			'import { defaultPreset } from "yumcss/preset/default";',
			"const runtimeCss = createRuntimeCss(defaultPreset);",
			...(rendered.needsCx
				? ['import { createCx } from "yumcss/cx";', "const cx = createCx();"]
				: []),
		],
	};
}

function runtimeStaticTemplateExpression(template: string, file?: string, source?: string): string {
	const pieces: string[] = [];
	let cursor = 0;
	for (let index = 0; index < template.length; index++) {
		if (template[index] !== "$" || template[index + 1] !== "{") continue;
		const block = SourcePass.matchBlock(template, index + 1);
		if (block === null) continue;
		const staticPart = template.slice(cursor, index);
		if (staticPart !== "") pieces.push(JSON.stringify(staticPart));
		const expression = block.body.trim();
		const subject =
			/^(?:\(\s*[^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*([A-Z_$][\w$]*)$/.exec(expression)?.[1] ??
			(/^[A-Z_$][\w$]*$/.test(expression) ? expression : undefined);
		const fallback =
			subject === undefined
				? undefined
				: `.${CodemodStyleIdentity.className(file ?? "component", subject)}`;
		pieces.push(
			subject !== undefined
				? JSON.stringify(fallback)
				: isStaticTemplateExpression(expression, source)
					? `String(((${expression})) ?? "")`
					: JSON.stringify(""),
		);
		index = block.end - 1;
		cursor = block.end;
	}
	if (cursor < template.length) pieces.push(JSON.stringify(template.slice(cursor)));
	return pieces.length === 0 ? JSON.stringify(template) : pieces.join(" + ");
}

function runtimeRawComponent(
	program: StyleProgram,
	context: AdapterEmitContext | undefined,
): { text: string; imports: readonly string[] } | undefined {
	const host = context?.host;
	const subject = host?.subject ?? program.source?.subject;
	const tag = subject === undefined ? undefined : intrinsicTagForSubject(subject);
	const base = subject === undefined ? undefined : componentExpressionForSubject(subject);
	const framework = host?.framework ?? program.source?.framework;
	const template = program.source?.template;
	if (
		host?.binding === undefined ||
		(tag === undefined && base === undefined) ||
		framework === undefined ||
		template === undefined
	)
		return undefined;
	if (
		framework !== BuiltinHostFramework.React &&
		framework !== BuiltinHostFramework.Preact &&
		framework !== BuiltinHostFramework.Solid
	)
		return undefined;
	const stableClass =
		host.stableClassName ??
		CodemodStyleIdentity.className(context?.file ?? "component", host.binding);
	const liveEditorHost = /\bLiveEditor\b/.test(host.subject ?? subject ?? "");
	const hostTemplate = liveEditorHost
		? template.replace(/\$\{\s*editorMixin\s*\}/g, "${__yumcssSanitizeHostStyles(editorMixin)}")
		: template;
	const source = context?.document?.document.source;
	// styled-components intentionally gives rules added by a composed base
	// component zero specificity. This lets host element policies (for example
	// `thead th`) remain authoritative while the composed rule still contributes
	// its declarations. The derived component keeps normal specificity.
	const componentBinding = host.binding;
	const baseBinding = componentBinding;
	const composedBase =
		componentBinding !== undefined &&
		source !== undefined &&
		new RegExp(
			`(?:export\\s+)?(?:const|let|var)\\s+${componentBinding}\\s*=\\s*styled\\s*[.(]`,
		).test(source) &&
		new RegExp(
			`styled\\s*\\(\\s*${baseBinding.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\)`,
		).test(source);
	const rootSelector = composedBase ? `:where(.${stableClass})` : `.${stableClass}`;
	const normalizedTemplate = augmentAncestorSelectors(hostTemplate, rootSelector);
	const cssText = runtimeTemplateExpression(normalizedTemplate, context?.file);
	const staticCssText = runtimeStaticTemplateExpression(normalizedTemplate, context?.file, source);
	const classAttribute = framework === BuiltinHostFramework.Solid ? "class" : "className";
	const componentAttrs =
		host?.subjectAttrs ??
		(subject === undefined ? undefined : componentAttrsExpressionForSubject(subject));
	const attrsExpression =
		componentAttrs === undefined
			? "{}"
			: /=>|\bfunction\b/.test(componentAttrs)
				? `(${componentAttrs})(props)`
				: `(${componentAttrs})`;
	if (tag === undefined && base === undefined) return undefined;
	const defaultComponent = tag === undefined ? `(${base})` : JSON.stringify(tag);
	const priority = tag === undefined && base !== undefined ? 2 : 0;
	const dynamic =
		StyleProgramAnalysis.hasFunctionDynamic(program) ||
		hasUnsafeTemplateDynamic(template, source) ||
		hasComponentSelectorInterpolation(template) ||
		liveEditorHost;
	const needsThemeContext = hasThemeContextValues(program, source);
	const dynamicRegistration = `const style = ${cssText}; const className = __yumcssVariantClass(${JSON.stringify(stableClass)}, style); runtimeCss.sheet.register([{ id: className, css: style.replaceAll(${JSON.stringify(`.${stableClass}`)}, "." + className), priority: ${priority} }]);`;
	const registration = dynamic
		? dynamicRegistration
		: `runtimeCss.sheet.register([{ id: ${JSON.stringify(stableClass)}, css: ${cssText}, priority: ${priority} }]);`;
	const staticRegistration = dynamic
		? `runtimeCss.sheet.register([{ id: ${JSON.stringify(stableClass)}, css: ${staticCssText}, priority: ${priority} }]);`
		: "";
	const inheritedClass =
		subject === undefined ? undefined : composedBaseClassName(subject, context);
	const classExpression = dynamic
		? inheritedClass === undefined
			? `runtimeCss.props(className, ${JSON.stringify(stableClass)}, attrs.${classAttribute}, props.${classAttribute}).className`
			: `composedCx(className, ${JSON.stringify(stableClass)}, ${JSON.stringify(inheritedClass)}, attrs.${classAttribute}, props.${classAttribute})`
		: inheritedClass === undefined
			? `runtimeCss.props(${JSON.stringify(stableClass)}, attrs.${classAttribute}, props.${classAttribute}).className`
			: `composedCx(${JSON.stringify(stableClass)}, ${JSON.stringify(inheritedClass)}, attrs.${classAttribute}, props.${classAttribute})`;
	const composedCxBinding =
		inheritedClass === undefined ? "" : "const composedCx = createCx({ css: runtimeCss }); ";
	const solidIntrinsic = framework === BuiltinHostFramework.Solid && tag !== undefined;
	const renderedElement = solidIntrinsic
		? `<Dynamic component={Component} {...forwarded} ${classAttribute}={${classExpression}} style={{ ...props.style, ...attrs.style }} />`
		: `<Component {...forwarded} ${classAttribute}={${classExpression}} style={{ ...props.style, ...attrs.style }} />`;
	const forwardedFilter = forwardedPropPredicate(program);
	const render = `const attrs = ${attrsExpression}; const Component = attrs.as ?? props.as ?? ${defaultComponent}; const { as: _as, ...rest } = props; const { as: _attrsAs, ...attrsProps } = attrs; const forwarded = ${forwardedPropsExpression(forwardedFilter)}; const element = ${renderedElement}; return element;`;
	const themeContextAssignment = needsThemeContext
		? "props = { ...props, theme: props.theme ?? useYumCSSTheme() };"
		: "";
	const componentFactory = `const component = (props) => { ${themeContextAssignment} ${dynamic ? registration : ""} ${render} }; component.__yumcssClassName = ${JSON.stringify(stableClass)}; return component;`;
	const hostStyleSanitizer = liveEditorHost
		? `const __yumcssSanitizeHostStyles = (value) => { let css = String(value); for (let pass = 0; pass < 8; pass++) css = css.replace(/(?:^|\\n)\\s*[^{}\\n]+\\{[^{}]*\\}/g, ""); return css.replace(/(?:border|border-radius|box-shadow|cursor|min-height|overflow-x|overflow-y|position|white-space):[^;]+;/g, "").replace(/(?:&\\s*)?pre\\s*,\\s*(?:&\\s*)?textarea\\s*\\{[\\s\\S]*?\\}/g, "").replace(/textarea::selection\\s*\\{[\\s\\S]*?\\}/g, "").replace(/(?:^|[\\n}])\\s*\\.token-line\\s*\\{[\\s\\S]*?\\}/g, ""); };`
		: "";
	const variantHelper = dynamic
		? `const __yumcssVariantClass = (base, value) => { let hash = 2166136261; for (const character of value) { hash ^= character.charCodeAt(0); hash = Math.imul(hash, 16777619); } return base + "-" + (hash >>> 0).toString(36); };`
		: "";
	return {
		// Static component rules must exist before a framework's SSR insertion
		// hook flushes. Dynamic rules stay in the render closure because their
		// values are a function of the current props.
		text: dynamic
			? `(() => { ${composedCxBinding}${hostStyleSanitizer} ${variantHelper} ${staticRegistration} ${componentFactory} })()`
			: `(() => { ${composedCxBinding}${hostStyleSanitizer} ${registration} ${componentFactory} })()`,
		imports: [
			...(solidIntrinsic ? ['import { Dynamic } from "solid-js/web";'] : []),
			...(inheritedClass === undefined ? [] : ['import { createCx } from "yumcss/cx";']),
			'import { createRuntimeCss } from "yumcss/css/runtime";',
			'import { defaultPreset } from "yumcss/preset/default";',
			"const runtimeCss = createRuntimeCss(defaultPreset);",
			...(needsThemeContext ? ['import { useYumCSSTheme } from "yumcss/theme";'] : []),
		],
	};
}

function runtimeFontFaces(program: StyleProgram): string {
	const rules = StyleProgramAnalysis.rules(program);
	return rules
		.filter((rule) => rule.kind === StyleRuleKindTag.FontFace)
		.map(
			(rule) =>
				`{ kind: "font-face", declarations: [${rule.declarations
					.map(
						(declaration) =>
							`{ property: ${JSON.stringify(declaration.property)}, value: ${runtimeValue(declaration.value)} }`,
					)
					.join(", ")} ] }`,
		)
		.join(", ");
}

function runtimeGlobalVars(program: StyleProgram): string {
	const declarations = program.rules
		.flatMap((rule) => rule.declarations)
		.map(
			(declaration) =>
				`{ property: ${JSON.stringify(declaration.property)}, value: ${runtimeValue(declaration.value)} }`,
		)
		.join(", ");
	const variableDeclarations =
		program.declarations.length > 0
			? program.declarations.map((declaration) => ({
					name: declaration.property,
					property: declaration.property.startsWith("--")
						? declaration.property
						: `--${declaration.property}`,
				}))
			: program.rules.flatMap((rule) =>
					rule.kind === StyleRuleKindTag.Global
						? rule.declarations
								.filter((declaration) => declaration.property.startsWith("--"))
								.map((declaration) => ({
									name: declaration.property.slice(2),
									property: declaration.property,
								}))
						: [],
				);
	const references = variableDeclarations
		.map(({ name, property }) => `${JSON.stringify(name)}: ${JSON.stringify(`var(${property})`)}`)
		.join(", ");
	return `(runtimeCss.sheet.registerSemanticRules([{ kind: "global", selector: ":root", declarations: [${declarations}] }]), { ${references} })`;
}

const yumcssRecipeDeclarationsObject = (
	declarationsObject: AdapterRenderers["declarationsObject"],
	declarations: readonly StyleProgram["declarations"][number][],
): string =>
	declarationsObject(
		declarations.map((declaration) => ({
			...declaration,
			conditions: declaration.conditions.map((condition) => {
				if (condition.kind !== SemanticConditionKindTag.Selector) return condition;
				const selector = condition.value ?? condition.name;
				const name = yumcssConditionNameForSelector(selector);
				return name === undefined
					? condition
					: { ...condition, name, value: condition.value ?? selector };
			}),
		})),
	);

function slotRecipeDefinitionObject(
	program: StyleProgram,
	declarationsObject: AdapterRenderers["declarationsObject"],
): string {
	const slots = new Map<string, StyleProgram["declarations"]>();
	const variants = new Map<string, Map<string, Map<string, StyleProgram["declarations"]>>>();
	for (const rule of program.rules) {
		if (rule.kind !== StyleRuleKindTag.Style || rule.name === undefined) continue;
		const base = slots.get(rule.name) ?? [];
		const unconditional = rule.declarations.filter(
			(declaration) => declaration.conditions.length === 0,
		);
		if (unconditional.length > 0) slots.set(rule.name, [...base, ...unconditional]);
		for (const declaration of rule.declarations) {
			const [variant, value] = declaration.conditions;
			if (
				variant?.kind !== SemanticConditionKindTag.Named ||
				value?.kind !== SemanticConditionKindTag.Named
			)
				continue;
			const values = variants.get(variant.name) ?? new Map();
			const slotValues = values.get(value.name) ?? new Map();
			const declarations = slotValues.get(rule.name) ?? [];
			slotValues.set(rule.name, [...declarations, { ...declaration, conditions: [] }]);
			values.set(value.name, slotValues);
			variants.set(variant.name, values);
		}
	}
	const slotNames = program.compositions?.find(
		(composition) => composition.kind === StyleProgramCompositionKind.Slot,
	)?.slots ?? [...slots.keys()];
	const slotsText = slotNames
		.map((name) => `${JSON.stringify(name)}: ${declarationsObject(slots.get(name) ?? [])}`)
		.join(", ");
	const variantsText = [...variants]
		.map(
			([name, values]) =>
				`${JSON.stringify(name)}: { ${[...values]
					.map(
						([value, slotValues]) =>
							`${JSON.stringify(value)}: { ${[...slotValues]
								.map(
									([slot, declarations]) =>
										`${JSON.stringify(slot)}: ${declarationsObject(declarations)}`,
								)
								.join(", ")} }`,
					)
					.join(", ")} }`,
		)
		.join(", ");
	return `{ slots: { ${slotsText} }, slotVariants: { ${variantsText} } }`;
}

function yumcssRecipeReferences(
	context: AdapterParseContext,
	imported: "createRecipe" | "createSlotRecipe",
): readonly string[] {
	const isRecipeModule = (moduleSpecifier: string): boolean =>
		moduleSpecifier === "yumcss/recipe" ||
		/(?:^|[\\/])__yumcss[\\/]recipe(?:\.ts)?$/u.test(moduleSpecifier);
	const bindings = context.bindings?.bindings.filter((binding) => isRecipeModule(binding.source));
	if (bindings !== undefined) {
		return bindings
			.filter((binding) => binding.importedName === imported)
			.map((binding) =>
				binding.kind === SourceBindingKind.Namespace
					? `${binding.localName}.${imported}`
					: binding.localName,
			)
			.filter((reference, index, all) => all.indexOf(reference) === index);
	}
	const references = new Set<string>();
	const moduleSource = "(?:yumcss/recipe|[^\"']*__yumcss[\\\\/]recipe(?:\\.ts)?)";
	const namedImport = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*["']${moduleSource}["']`, "g");
	for (const match of context.source.matchAll(namedImport)) {
		for (const specifier of (match[1] ?? "").split(",")) {
			const parts = specifier.trim().split(/\s+as\s+/u);
			if (parts[0] === imported) references.add(parts[1] ?? parts[0]);
		}
	}
	const namespaceImport = new RegExp(
		`import\\s*\\*\\s*as\\s+([A-Za-z_$][\\w$]*)\\s*from\\s*["']${moduleSource}["']`,
		"g",
	);
	for (const match of context.source.matchAll(namespaceImport)) {
		if (match[1] !== undefined) references.add(`${match[1]}.${imported}`);
	}
	return [...references];
}

function yumcssRecipeMatches(
	source: string,
	context: AdapterParseContext,
	imported: "createRecipe" | "createSlotRecipe",
	pattern: CodemodPatternId,
): AdapterParseResult {
	const references = yumcssRecipeReferences(context, imported);
	if (references.length === 0) return { matches: [], residuals: [] };
	const escaped = references.map((reference) => reference.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	const callPattern = new RegExp(
		`\\b(?:${escaped.join("|")})\\s*\\(\\s*[A-Za-z_$][\\w$]*\\s*,\\s*\\{`,
		"gu",
	);
	const matches: Array<AdapterParseResult["matches"][number]> = [];
	const residuals: Array<AdapterParseResult["residuals"][number]> = [];
	const isExcluded = context.document?.isExcluded ?? (() => false);
	for (const match of source.matchAll(callPattern)) {
		const start = match.index ?? 0;
		if (isExcluded(start)) continue;
		const reference = match[0].match(
			/(?:^|\s)([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*\(/u,
		)?.[1];
		const localName = reference?.split(".")[0];
		if (localName !== undefined && context.bindings?.isShadowedAt(localName, start) === true)
			continue;
		const objectOpen = start + match[0].lastIndexOf("{");
		const object = SourcePass.matchBlock(source, objectOpen);
		if (object === null) {
			residuals.push({
				kind: StyleProgramResidualKindTag.Parse,
				text: source.slice(start),
				hint: `${imported} recipe object is unbalanced`,
			});
			continue;
		}
		const closing = /^\s*\)/u.exec(source.slice(object.end));
		if (closing === null) {
			residuals.push({
				kind: StyleProgramResidualKindTag.Parse,
				text: source.slice(start, object.end),
				hint: `${imported} recipe call is unbalanced`,
			});
			continue;
		}
		const end = object.end + closing[0].length;
		const sourceOptions = {
			source: {
				file: context.file,
				start,
				end,
				adapter: CodemodAdapterId.YumCSS,
				pattern,
				...(context.document?.framework ? { framework: context.document.framework } : {}),
				...context.semantic?.source,
			},
			sourceOffset: objectOpen + 1,
			...(context.semantic?.themes ? { themes: context.semantic.themes } : {}),
			...(context.semantic?.compositions ? { compositions: context.semantic.compositions } : {}),
			...(context.semantic?.runtime ? { runtime: context.semantic.runtime } : {}),
			...(context.semantic?.plugins ? { plugins: context.semantic.plugins } : {}),
			...(imported === "createRecipe"
				? recipeSourceObjectOptions()
				: yumcssSlotRecipeSourceObjectOptions()),
		};
		let program = styleProgramFromSourceObject(object.body, sourceOptions);
		program =
			imported === "createRecipe"
				? preserveUnsupportedRecipeFields(program)
				: captureSlotRecipeSlots(preserveUnsupportedSlotRecipeFields(program), source);
		matches.push({ start, end, program, sourceText: source.slice(start, end) });
	}
	return { matches, residuals };
}

const YUMCSS_CSS_FACTORY_IMPORTS = [
	{ source: "yumcss/css", imported: "createCss" },
	{ source: "yumcss/css/generated", imported: "createGeneratedCss" },
	{ source: "yumcss/unsafe/css", imported: "createUnsafeCss" },
	{ source: "yumcss/css/runtime", imported: "createRuntimeCss" },
] as const;

const yumcssCssFactoryImport = (
	source: string,
	imported: string | undefined,
	semanticMatchers: AdapterParseContext["sourceModuleSemanticMatchers"] = [],
): boolean =>
	YUMCSS_CSS_FACTORY_IMPORTS.some(
		(candidate) =>
			candidate.imported === imported &&
			(candidate.source === source ||
				semanticMatchers?.some((matcher) => matcher(source, candidate.source))),
	);

const yumcssCssReceivers = (context: AdapterParseContext): readonly string[] => {
	const receivers = context.bindings?.callSites.flatMap((site) => {
		if (site.assignedBinding === undefined || site.binding === undefined) return [];
		if (context.bindings?.isShadowedAt(site.binding.localName, site.start) === true) return [];
		const binding = context.resolveBinding?.(site.binding.localName) ?? site.binding;
		const imported =
			site.binding.kind === SourceBindingKind.Namespace ? site.property : binding.importedName;
		const ownsFactory = yumcssCssFactoryImport(
			binding.source,
			imported,
			context.sourceModuleSemanticMatchers,
		);
		return ownsFactory ? [site.assignedBinding] : [];
	});
	return [...new Set(receivers ?? [])];
};

const yumcssCssPatternsForReceiver = (receiver: string): readonly CallPattern[] => {
	const escaped = receiver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const memberCall = (method: string): RegExp =>
		new RegExp(`\\b${escaped}\\.${method}\\s*\\(\\s*\\{`, "g");
	const unsupportedCall = (name: CodemodPatternId, method: string, hint: string): CallPattern => ({
		name,
		regex: new RegExp(`\\b${escaped}\\.${method}\\s*\\(`, "g"),
		form: CodemodCallPatternFormTag.Residual,
		residual: { kind: StyleProgramResidualKindTag.Capability, hint },
	});
	const groupSourceOptions = (
		_source: string,
		context: AdapterParseContext,
	): AdapterSourceObjectOptions => {
		const stylesheetTarget =
			context.targetId === CodemodAdapterId.AuthoredCss ||
			context.targetId === CodemodAdapterId.CssModules ||
			context.targetId === CodemodAdapterId.Less ||
			context.targetId === CodemodAdapterId.Sass;
		if (stylesheetTarget)
			return {
				namedRuleObjects: true,
				emissionHints: [StyleProgramEmissionHint.NamedClassMap],
			};
		return { namedRuleObjects: true };
	};
	return [
		{
			name: CodemodPatternId.YumCSSCssMap,
			regex: new RegExp(`\\b${escaped}\\s*\\(\\s*\\{`, "g"),
		},
		{
			name: CodemodPatternId.YumCSSCssClass,
			regex: memberCall("class"),
			sourceObjectOptions: { emissionHints: [StyleProgramEmissionHint.ClassString] },
		},
		{
			name: CodemodPatternId.YumCSSCssVars,
			regex: memberCall("vars"),
		},
		{
			name: CodemodPatternId.YumCSSCssKeyframes,
			regex: memberCall("keyframes"),
			kind: CodemodCallPatternKindTag.Keyframes,
			sourceObjectOptions: { emissionHints: [StyleProgramEmissionHint.KeyframeName] },
		},
		{
			name: CodemodPatternId.YumCSSCssGroup,
			regex: memberCall("group"),
			sourceObjectOptions: groupSourceOptions,
		},
		unsupportedCall(
			CodemodPatternId.YumCSSCssRaw,
			"raw",
			"YumCSS css.raw() returns an uncompiled style object; preserving it as a stylesheet requires its consumer and precedence context",
		),
		unsupportedCall(
			CodemodPatternId.YumCSSCssProps,
			"props",
			"YumCSS css.props() projects compiled classes and runtime variables into host props; the target host contract is not available at this call site",
		),
	];
};

const yumcssSourceObjectOptions = (_source: string, context: AdapterParseContext) => ({
	...yumcssConditionOptions(context.config.conditionCatalog),
	valueTransforms: {
		"*": (value: StyleValue, property?: string) =>
			yumcssSourceValue(value, property ?? "", context),
	},
});

export interface YumCSSAdapterOptions {
	readonly moduleLoader?: ProjectModuleLoader | null;
	readonly conditionCatalog?: AdapterConditionCatalog;
}

export function createYumCSSAdapter(options: YumCSSAdapterOptions = {}) {
	const moduleLoader = options.moduleLoader === null ? undefined : options.moduleLoader;
	const configuredConditionCatalog = options.conditionCatalog;
	const adapter = defineCodemodAdapter({
		id: CodemodAdapterId.YumCSS,
		officialApi: {
			pluginSystems: ["presets", "bridge", "splitByRoute"],
			compilerIntegrations: ["yumcss/vite", "yumcss/unplugin"],
			ssrHooks: ["createRuntimeCss", "renderToString"],
		},
		detect: (context, fallback) => {
			const detected = fallback();
			if (detected.matched) return detected;
			try {
				const bindings = SourceBindings.fromDocument(
					SOURCE_SCANNER_SERVICE.scan({
						file: context.file,
						source: context.source,
						root: context.root,
					}).document,
				);
				const hasFactoryCall = bindings.callSites.some((site) => {
					if (site.binding === undefined) return false;
					const imported =
						site.binding.kind === SourceBindingKind.Namespace
							? site.property
							: site.binding.importedName;
					return yumcssCssFactoryImport(site.binding.source, imported);
				});
				return hasFactoryCall
					? {
							matched: true,
							confidence: 1,
							evidence: ["YumCSS CSS factory import and call"],
						}
					: detected;
			} catch {
				return detected;
			}
		},
		patterns: [...yumcssCssPatternsForReceiver("css")],
		packages: CodemodAdapterKit.dependency("yumcss", "runtime"),
		capabilities: CodemodAdapterKit.allRuleCapabilities(CodemodAdapterId.YumCSS, "exact", {
			"named-conditions": "exact",
			"named-rules": "exact",
			"function-values": "exact",
			"theme-context": "exact",
			"framework-semantics": "exact",
			composition: "exact",
			recipes: "exact",
			components: "exact",
		}),
		namedRuleStrategy: StyleNamedRuleStrategy.ClassMap,
		preserveNamedRules: ({ context }) =>
			context.sourceModules?.includes("style9") === true ||
			context.sourceModules?.includes("styled-system/css") === true,
		detectPatterns: [
			/\bcss\s*\(\s*\{/,
			/\bcss\.class\s*\(/,
			/\bcss\.vars\s*\(/,
			/\bcss\.group\s*\(/,
			/\bcreateCss\s*\(/,
			/\bcreateGeneratedCss\s*\(/,
			/\bcreateUnsafeCss\s*\(/,
			/\bcreateRuntimeCss\s*\(/,
			/\b(?:createRecipe|createSlotRecipe)\s*\(/,
			/\b[A-Za-z_$][\w$]*\.sheet\.registerSemanticRules\s*\(/,
		],
		sourceModules: [
			"yumcss/css",
			"yumcss/css/generated",
			"yumcss/unsafe/css",
			"yumcss/css/runtime",
			"yumcss/recipe",
		],
		sourceModulesSideEffectFree: [
			"yumcss/css",
			"yumcss/css/generated",
			"yumcss/unsafe/css",
			"yumcss/css/runtime",
			"yumcss/recipe",
		],
		sourceModuleMatchers: [
			(moduleSpecifier) => /(?:^|[\\/])__yumcss[\\/]recipe(?:\.ts)?$/u.test(moduleSpecifier),
		],
		configFiles: ["yumcss.config.ts", "yumcss.interop.json", "bridge.ts", "package.json"],
		loadConfig: (context) => yumcssConfig(context, configuredConditionCatalog),
		...(moduleLoader === undefined
			? {}
			: {
					loadConfigAsync: (context: AdapterConfigContext) =>
						officialYumCSSConfig(context, moduleLoader, configuredConditionCatalog),
				}),
		tokenPolicy: YUMCSS_TOKEN_POLICY,
		sourceObjectOptions: yumcssSourceObjectOptions,
		migration: {
			targetPolicy: YUMCSS_TARGET_POLICY,
			rewrite: ({ code, targetId, complete }) => {
				if (targetId === CodemodAdapterId.YumCSS || !complete) return { code, residuals: [] };
				if (
					!/\bconst\s+(?:css|runtimeCss)\s*=\s*createRuntimeCss\(\s*defaultPreset\s*\)/u.test(code)
				)
					return { code, residuals: [] };
				return {
					code: code
						.replace(
							/import\s*\{\s*defaultPreset\s*\}\s*from\s*["']yumcss\/preset\/default["'];?\s*/gu,
							"",
						)
						.replace(
							/\bconst\s+(?:css|runtimeCss)\s*=\s*createRuntimeCss\(\s*defaultPreset\s*\);?\s*/gu,
							"",
						),
					residuals: [],
				};
			},
		},
		emit(program, { programObject, declarationsObject }, context) {
			const cssBinding = generatedCssBinding(
				context?.sourceText ?? context?.document?.document.source,
				context?.document,
			);
			const hasFunctionDynamic = program.rules.some(function containsFunction(rule): boolean {
				return (
					rule.declarations.some(
						(declaration) =>
							declaration.value.kind === StyleValueKindTag.Dynamic &&
							/=>|^function\b/.test(declaration.value.expression.trim()),
					) || rule.children.some(containsFunction)
				);
			});
			const conditionResiduals: Array<StyleProgram["residuals"][number]> = [];
			const recordConditionResidual = (residual: StyleProgram["residuals"][number]) => {
				if (
					conditionResiduals.some(
						(existing) =>
							existing.kind === residual.kind &&
							existing.text === residual.text &&
							existing.hint === residual.hint,
					)
				)
					return;
				conditionResiduals.push(residual);
			};
			const normalizeOutput = (value: StyleProgram): StyleProgram =>
				normalizeYumCSSConditions(
					preserveKnownPresetTokens(value, context),
					context,
					recordConditionResidual,
				);
			const outputProgram = normalizeYumCSSConditions(
				preserveKnownPresetTokens(program, context),
				context,
				recordConditionResidual,
			);
			const renderProgramObject = (value: StyleProgram): string =>
				programObject(normalizeOutput(value));
			const finalize = (emission: {
				text: string;
				componentExpression?: boolean;
				imports: readonly string[];
				generatedStatements?: readonly string[];
				generatedFiles?: readonly AdapterGeneratedFile[];
				residuals?: readonly StyleProgram["residuals"][number][];
			}) => ({
				...useProjectBindings(
					renameGeneratedCssBinding(emission, cssBinding),
					cssBinding,
					context?.file ?? "",
					context?.project,
				),
				...(emission.generatedStatements === undefined
					? {}
					: { generatedStatements: emission.generatedStatements }),
				...(emission.generatedFiles === undefined
					? {}
					: { generatedFiles: emission.generatedFiles }),
				...(emission.componentExpression === undefined
					? {}
					: { componentExpression: emission.componentExpression }),
				residuals: [...conditionResiduals, ...(emission.residuals ?? [])],
				// The target object syntax is intentionally a projection of the
				// versioned program. Keep the program attached for validation and
				// downstream tools so nested conditions, rule kinds, and provenance are
				// never inferred back from generated JavaScript.
				semantic: outputProgram,
			});
			const unresolvedTokenResiduals = unresolvedForeignTokenResiduals(outputProgram);
			if (unresolvedTokenResiduals.length > 0) {
				const additionalResiduals = unresolvedTokenResiduals.filter(
					(residual) =>
						!outputProgram.residuals.some(
							(existing) => existing.kind === residual.kind && existing.text === residual.text,
						),
				);
				return finalize({ text: "", imports: [], residuals: additionalResiduals });
			}
			if (
				program.source?.pattern === CodemodPatternId.CssTemplate &&
				program.source.hostOpenTag === undefined
			) {
				const hasStaticContent = program.rules.some(function hasContent(rule): boolean {
					return rule.declarations.length > 0 || rule.children.some(hasContent);
				});
				if (
					hasStaticContent &&
					program.residuals.length === 0 &&
					!program.rules.some(function containsDynamic(rule): boolean {
						return (
							rule.declarations.some(
								(declaration) => declaration.value.kind === StyleValueKindTag.Dynamic,
							) || rule.children.some(containsDynamic)
						);
					})
				) {
					return finalize({
						text: `css.class(${renderProgramObject(outputProgram)})`,
						imports: [
							'import { createUnsafeCss } from "yumcss/unsafe/css";',
							"const css = createUnsafeCss();",
						],
					});
				}
				return finalize({
					text: `cssTemplate\`${program.source.template ?? ""}\``,
					imports: [],
				});
			}
			if (program.emissionHints?.includes(StyleProgramEmissionHint.GlobalVariables)) {
				return finalize({
					text: runtimeGlobalVars(outputProgram),
					imports: [
						'import { createRuntimeCss } from "yumcss/css/runtime";',
						'import { defaultPreset } from "yumcss/preset/default";',
						"const runtimeCss = createRuntimeCss(defaultPreset);",
					],
				});
			}
			const host = program.source;
			const hasStyleContent = program.rules.some(function hasContent(rule): boolean {
				return rule.declarations.length > 0 || rule.children.some(hasContent);
			});
			if (
				host?.hostOpenTag !== undefined &&
				host.hostTag !== undefined &&
				host.hostStyleAttributes?.length === 0 &&
				!hasStyleContent &&
				program.residuals.length === 0
			) {
				return finalize({
					text: host.hostOpenTag.replace(
						/^<\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?/u,
						`<${host.hostTag}`,
					),
					imports: [],
				});
			}
			if (program.rules.some((rule) => rule.kind === StyleRuleKindTag.Global)) {
				const register = `runtimeCss.sheet.registerSemanticRules([${runtimeGlobalRules(outputProgram)}])`;
				const immediate =
					program.source?.adapter === CodemodAdapterId.VanillaExtract &&
					program.source.pattern === CodemodPatternId.VanillaExtractGlobalStyle;
				const template =
					program.emissionHints?.includes(StyleProgramEmissionHint.RawTemplate) === true
						? runtimeGlobalTemplate(program, context)
						: undefined;
				return finalize({
					text:
						template === undefined
							? immediate
								? `(${register}, null)`
								: `() => (${register}, null)`
							: template,
					imports: [
						'import { createRuntimeCss } from "yumcss/css/runtime";',
						'import { defaultPreset } from "yumcss/preset/default";',
						"const runtimeCss = createRuntimeCss(defaultPreset);",
					],
				});
			}
			if (
				context?.host?.representation === StyleHostRepresentationKind.Component &&
				program.emissionHints?.includes(StyleProgramEmissionHint.RawTemplate) === true
			) {
				const component = runtimeRawComponent(program, context);
				if (component !== undefined) return finalize(component);
			}
			if (context?.host?.representation === StyleHostRepresentationKind.Component) {
				const component = staticComponent(outputProgram, renderProgramObject, context);
				if (component !== undefined) return finalize(component);
				const hybrid = hybridComponent(outputProgram, renderProgramObject, context);
				if (hybrid !== undefined) return finalize(hybrid);
			}
			if (host?.hostOpenTag !== undefined && host.hostStyleAttributes !== undefined) {
				const runtimeHost =
					host.template !== undefined && hasComponentSelectorInterpolation(host.template)
						? runtimeHostTemplateExpression(program, context)
						: undefined;
				if (runtimeHost !== undefined) return finalize(runtimeHost);
				const framework =
					host.framework ??
					context?.document?.framework ??
					(/\.(?:jsx|tsx|mdx)$/.test(context?.file ?? "") ? "react" : undefined);
				const dynamicHost = StyleProgramAnalysis.hasRuntimeDynamic(program);
				const programObjectText = renderProgramObject(
					hasFunctionDynamic ? mapRuntimeProps(outputProgram, "undefined") : outputProgram,
				);
				const dynamicVarsExpression = dynamicHost ? `css.vars(${programObjectText})` : undefined;
				const rendered = JsxStyleHost.render(
					host.hostOpenTag,
					host.hostStyleAttributes,
					dynamicVarsExpression === undefined
						? `css.class(${programObjectText})`
						: `${dynamicVarsExpression}.class`,
					framework,
					dynamicVarsExpression === undefined ? undefined : `${dynamicVarsExpression}.style`,
					host.hostTag,
					dynamicVarsExpression,
				);
				return finalize({
					text: rendered.text,
					imports: [
						'import { createUnsafeCss } from "yumcss/unsafe/css";',
						"const css = createUnsafeCss();",
						...(rendered.needsCx
							? ['import { createCx } from "yumcss/cx";', "const cx = createCx();"]
							: []),
					],
				});
			}
			const kind = program.rules[0]?.kind;
			const stylexDynamicGroup =
				program.source?.adapter === CodemodAdapterId.StyleX &&
				program.source.pattern === CodemodPatternId.StyleXCreate;
			if (
				(context?.host?.representation === StyleHostRepresentationKind.Component ||
					hasFunctionDynamic) &&
				!stylexDynamicGroup
			) {
				const component = runtimeComponent(outputProgram, renderProgramObject, context);
				if (component !== undefined) return finalize(component);
			}
			const hasFontFaces = program.rules.some(function containsFontFace(
				rule: StyleProgram["rules"][number],
			): boolean {
				return rule.kind === StyleRuleKindTag.FontFace || rule.children.some(containsFontFace);
			});
			if (hasFontFaces) {
				const withoutFontFaces = (
					rule: StyleProgram["rules"][number],
				): StyleProgram["rules"][number] => ({
					...rule,
					children: rule.children
						.filter((child) => child.kind !== StyleRuleKindTag.FontFace)
						.map(withoutFontFaces),
				});
				const styleProgram = {
					...program,
					rules: program.rules
						.filter((rule) => rule.kind !== StyleRuleKindTag.FontFace)
						.map(withoutFontFaces),
				};
				return finalize({
					text: `(runtimeCss.sheet.registerSemanticRules([${runtimeFontFaces(outputProgram)}]), runtimeCss.group(${renderProgramObject(styleProgram)}))`,
					imports: [
						'import { createRuntimeCss } from "yumcss/css/runtime";',
						'import { defaultPreset } from "yumcss/preset/default";',
						"const runtimeCss = createRuntimeCss(defaultPreset);",
					],
				});
			}
			if (kind === StyleRuleKindTag.Keyframes)
				return finalize({
					text: runtimeKeyframes(outputProgram, context),
					imports: [
						'import { createRuntimeCss } from "yumcss/css/runtime";',
						'import { defaultPreset } from "yumcss/preset/default";',
						"const runtimeCss = createRuntimeCss(defaultPreset);",
					],
				});
			// Named conditions such as Panda's `_dark` still belong to one
			// class-string style call. A group is only required when the source
			// actually authored named style members (for example `{ card: {...} }`).
			const authoredNamed = program.rules.some((rule) => rule.name !== undefined);
			const dynamic = StyleProgramAnalysis.hasRuntimeDynamic(program);
			const runtimeStandalone =
				dynamic &&
				(kind === StyleRuleKindTag.Style || kind === undefined) &&
				program.emissionHints?.includes(StyleProgramEmissionHint.RuntimeClass) === true;
			const functionDynamic = program.rules.some(function containsFunction(rule): boolean {
				return (
					rule.declarations.some(
						(declaration) =>
							declaration.value.kind === StyleValueKindTag.Dynamic &&
							/=>|^function\b/.test(declaration.value.expression.trim()),
					) || rule.children.some(containsFunction)
				);
			});
			const jssClassMap =
				!dynamic && !functionDynamic
					? jssNamedClassMap(outputProgram, renderProgramObject)
					: undefined;
			const named = authoredNamed || jssClassMap !== undefined;
			const recipeVariants =
				program.compositions?.some(
					(composition) => composition.kind === StyleProgramCompositionKind.Recipe,
				) === true;
			const slotRecipe =
				program.compositions?.some(
					(composition) => composition.kind === StyleProgramCompositionKind.Slot,
				) === true;
			const needsRuntimeCss =
				!stylexDynamicGroup &&
				(program.emissionHints?.includes(StyleProgramEmissionHint.RuntimeFunction) === true ||
					runtimeStandalone ||
					functionDynamic);
			const dynamicCssBinding = needsRuntimeCss ? "runtimeCss" : "css";
			const hostUsesClassCarrier =
				dynamic &&
				program.source?.hostStyleAttributes?.some((attribute) =>
					/\b(?:className|class)\s*=\s*/u.test(attribute),
				);
			const dynamicEmission = hostUsesClassCarrier
				? `${dynamicCssBinding}.vars(${renderProgramObject(outputProgram)}).class`
				: `${dynamicCssBinding}.vars(${renderProgramObject(outputProgram)})`;
			if (program.source?.pattern === CodemodPatternId.TokenamiCompose)
				return finalize({
					text: `() => { const className = ${cssBinding}.class(${renderProgramObject(outputProgram)}); return [(value?: string) => yumcssCx(className, value), (style?: Record<string, unknown>) => style ?? {}] as const; }`,
					imports: [
						'import { createUnsafeCss } from "yumcss/unsafe/css";',
						`const ${cssBinding} = createUnsafeCss();`,
						'import { createCx } from "yumcss/cx";',
						"const yumcssCx = createCx();",
					],
				});
			const recipe = slotRecipe
				? recipeRuntime(context, "createSlotRecipe")
				: recipeVariants
					? recipeRuntime(context, "createRecipe")
					: undefined;
			const recipeUsesProjectRuntime = context?.project?.runtimeCssModule !== undefined;
			const recipeCssBinding = recipeUsesProjectRuntime ? "runtimeCss" : "css";
			const recipeDeclarationsObject = (
				declarations: readonly StyleProgram["declarations"][number][],
			) => yumcssRecipeDeclarationsObject(declarationsObject, declarations);
			return finalize({
				text: slotRecipe
					? `${recipe?.binding ?? "createSlotRecipe"}(${recipeCssBinding}, ${slotRecipeDefinitionObject(outputProgram, recipeDeclarationsObject)})`
					: recipeVariants
						? `${recipe?.binding ?? "createRecipe"}(${recipeCssBinding}, ${recipeDefinitionObject(outputProgram, recipeDeclarationsObject)})`
						: named
							? (jssClassMap ?? `css.group(${renderProgramObject(outputProgram)})`)
							: functionDynamic
								? `${dynamicCssBinding}.group(${renderProgramObject(outputProgram)})`
								: runtimeStandalone
									? `${dynamicCssBinding}.class(${renderProgramObject(outputProgram)})`
									: dynamic
										? dynamicEmission
										: `css.class(${renderProgramObject(outputProgram)})`,
				imports: slotRecipe
					? recipeUsesProjectRuntime
						? [
								'import { createRuntimeCss } from "yumcss/css/runtime";',
								'import { defaultPreset } from "yumcss/preset/default";',
								...(recipe?.imports ?? []),
								"const runtimeCss = createRuntimeCss(defaultPreset);",
							]
						: [
								'import { createUnsafeCss } from "yumcss/unsafe/css";',
								...(recipe?.imports ?? []),
								"const css = createUnsafeCss();",
							]
					: recipeVariants
						? recipeUsesProjectRuntime
							? [
									'import { createRuntimeCss } from "yumcss/css/runtime";',
									'import { defaultPreset } from "yumcss/preset/default";',
									...(recipe?.imports ?? []),
									"const runtimeCss = createRuntimeCss(defaultPreset);",
								]
							: [
									'import { createUnsafeCss } from "yumcss/unsafe/css";',
									...(recipe?.imports ?? []),
									"const css = createUnsafeCss();",
								]
						: needsRuntimeCss
							? [
									'import { createRuntimeCss } from "yumcss/css/runtime";',
									'import { defaultPreset } from "yumcss/preset/default";',
									"const runtimeCss = createRuntimeCss(defaultPreset);",
								]
							: [
									'import { createUnsafeCss } from "yumcss/unsafe/css";',
									"const css = createUnsafeCss();",
								],
				generatedStatements: recipe?.generatedStatements,
				generatedFiles: recipe?.generatedFiles,
			});
		},
	});
	return {
		...adapter,
		parse(source: string, context: AdapterParseContext) {
			const parsed = adapter.parse(source, context);
			const aliasPatterns = yumcssCssReceivers(context)
				.filter((receiver) => receiver !== "css")
				.flatMap(yumcssCssPatternsForReceiver);
			const aliasParsed =
				aliasPatterns.length === 0
					? { matches: [], residuals: [] }
					: AdapterParser.parse(source, context, aliasPatterns, yumcssSourceObjectOptions);
			const recipe = yumcssRecipeMatches(
				source,
				context,
				"createRecipe",
				CodemodPatternId.YumCSSRecipe,
			);
			const slotRecipe = yumcssRecipeMatches(
				source,
				context,
				"createSlotRecipe",
				CodemodPatternId.YumCSSSlotRecipe,
			);
			const runtime = runtimeSemanticRuleMatches(source, context);
			const matches = [
				...parsed.matches,
				...aliasParsed.matches,
				...recipe.matches,
				...slotRecipe.matches,
				...runtime.matches,
			].map((match) => {
				if (match.program.source?.pattern !== CodemodPatternId.YumCSSCssMap) return match;
				return {
					...match,
					program: {
						...match.program,
						residuals: [
							...match.program.residuals,
							{
								kind: StyleProgramResidualKindTag.Capability,
								text: match.sourceText,
								hint: "YumCSS css() returns a property-keyed CompiledStyles map whose precedence and css.props consumers cannot be preserved by emitting one target class",
							},
						],
					},
				};
			});
			return {
				matches: matches.toSorted((a, b) => a.start - b.start),
				residuals: [
					...parsed.residuals,
					...aliasParsed.residuals,
					...recipe.residuals,
					...slotRecipe.residuals,
					...runtime.residuals,
				],
			};
		},
	};
}
