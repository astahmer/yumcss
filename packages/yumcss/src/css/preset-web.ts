import { compareKeyframeStepNames, normalizeKeyframeStepName } from "./keyframes.ts";
import { escapeIdentifier } from "./hash.ts";
import { replaceParentSelector, splitSelectorList } from "./selector-list.ts";
import { createConditionsBucket, parseCondition } from "./stylesheet-lowering.ts";
import type {
	AnyConditions,
	PresetWeb,
	PresetWebFontFace,
	PresetWebGlobalStyleObject,
	PresetWebGlobalValue,
	PresetWebKeyframeBody,
	PresetWebStyleObject,
} from "../types/typings.ts";

interface PresetWebRenderOptions {
	readonly web: PresetWeb | undefined;
	readonly conditions?: AnyConditions;
	readonly resolveDeclarations: (property: string, value: string | number) => string;
}

const isSafeDeclarationProperty = (property: string): boolean =>
	property.length > 0 &&
	!/[\s;{}]/u.test(property) &&
	!property.includes("\u0000") &&
	!property.includes("__");

const assertSafeCssText = (value: string, label: string): void => {
	if (value.includes("\u0000") || value.includes("{") || value.includes("}"))
		throw new Error(`yumcss: preset.web ${label} contains an unsafe CSS delimiter`);
};

const renderDeclarations = (
	style: PresetWebStyleObject,
	resolveDeclarations: PresetWebRenderOptions["resolveDeclarations"],
	label: string,
): string =>
	Object.entries(style)
		.toSorted(([left], [right]) => left.localeCompare(right))
		.flatMap(([property, value]) => {
			if (value === null || value === undefined) return [];
			if (!isSafeDeclarationProperty(property))
				throw new Error(`yumcss: preset.web ${label} has an invalid property '${property}'`);
			if (typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value)))
				throw new Error(`yumcss: preset.web ${label}.${property} must be a CSS scalar`);
			if (typeof value === "string") assertSafeCssText(value, `${label}.${property}`);
			return [resolveDeclarations(property, value)];
		})
		.join(";");

const isPlainRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isEmptyConditionValue = (value: string | string[] | undefined): boolean =>
	value === undefined ||
	(typeof value === "string"
		? value.trim().length === 0
		: value.every((part) => part.trim().length === 0));

const resolveConditionStep = (
	conditionKey: string,
	conditions: AnyConditions,
	activeConditions: readonly string[],
): readonly string[] => {
	const resolved = Object.hasOwn(conditions, conditionKey) ? conditions[conditionKey] : undefined;
	if (isEmptyConditionValue(resolved)) return activeConditions;
	return [...activeConditions, conditionKey];
};

const composeGlobalSelector = (
	normalizedSelector: string,
	conditionKeys: readonly string[],
	conditions: AnyConditions,
	label: string,
): { readonly selector: string; readonly atRules: readonly string[] } => {
	if (conditionKeys.length === 0) return { selector: normalizedSelector, atRules: [] };
	const bucket = createConditionsBucket();
	for (const conditionKey of conditionKeys) {
		const resolved = Object.hasOwn(conditions, conditionKey) ? conditions[conditionKey]! : "";
		const resolvedList = (Array.isArray(resolved) ? resolved : [resolved]).filter(
			(part): part is string => Boolean(part),
		);
		for (const part of resolvedList) {
			if (parseCondition(part, bucket) !== undefined)
				throw new Error(
					`yumcss: preset.web ${label} condition '${conditionKey}' has unsupported selector '${part}'`,
				);
		}
	}
	const composed = splitSelectorList(normalizedSelector)
		.flatMap((baseSelector) => {
			const withSelf = `${baseSelector}${bucket.selfSelectors.join("")}`;
			const expanded = bucket.selectorLists.length
				? bucket.selectorLists.reduce(
						(selectors, list) =>
							selectors.flatMap((parent) =>
								splitSelectorList(list).map((selector) => replaceParentSelector(selector, parent)),
							),
						[withSelf],
					)
				: [withSelf];
			return expanded.map((selector) => `${bucket.parentSelectors.join("")}${selector}`);
		})
		.join(", ");
	return { selector: composed, atRules: bucket.atRules };
};

interface GlobalRuleBucket {
	readonly conditionKeys: readonly string[];
	readonly declarations: Map<string, string>;
}

const recordGlobalDeclaration = (
	buckets: Map<string, GlobalRuleBucket>,
	conditionKeys: readonly string[],
	property: string,
	value: string | number,
	resolveDeclarations: PresetWebRenderOptions["resolveDeclarations"],
	label: string,
): void => {
	if (typeof value === "number" && !Number.isFinite(value))
		throw new Error(`yumcss: preset.web ${label} must be a CSS scalar`);
	if (typeof value === "string") assertSafeCssText(value, label);
	const bucketKey = conditionKeys.join("\u0000");
	let bucket = buckets.get(bucketKey);
	if (bucket === undefined) {
		bucket = { conditionKeys, declarations: new Map() };
		buckets.set(bucketKey, bucket);
	}
	bucket.declarations.set(property, resolveDeclarations(property, value));
};

const collectPropertyConditionValues = (
	property: string,
	valueMap: Readonly<Record<string, PresetWebGlobalValue>>,
	activeConditions: readonly string[],
	conditions: AnyConditions,
	buckets: Map<string, GlobalRuleBucket>,
	resolveDeclarations: PresetWebRenderOptions["resolveDeclarations"],
	label: string,
): void => {
	for (const [conditionKey, conditionValue] of Object.entries(valueMap).toSorted(
		([left], [right]) => left.localeCompare(right),
	)) {
		if (conditionValue === null || conditionValue === undefined) continue;
		if (conditionKey !== "base" && !Object.hasOwn(conditions, conditionKey))
			throw new Error(`yumcss: preset.web ${label} has unknown condition '${conditionKey}'`);
		const nextConditions = resolveConditionStep(conditionKey, conditions, activeConditions);
		const entryLabel = `${label}.${conditionKey}`;
		if (typeof conditionValue === "string" || typeof conditionValue === "number") {
			recordGlobalDeclaration(
				buckets,
				nextConditions,
				property,
				conditionValue,
				resolveDeclarations,
				entryLabel,
			);
			continue;
		}
		if (isPlainRecord(conditionValue)) {
			collectPropertyConditionValues(
				property,
				conditionValue as Readonly<Record<string, PresetWebGlobalValue>>,
				nextConditions,
				conditions,
				buckets,
				resolveDeclarations,
				entryLabel,
			);
			continue;
		}
		throw new Error(`yumcss: preset.web ${entryLabel} must be a CSS scalar`);
	}
};

const collectGlobalStyle = (
	style: PresetWebGlobalStyleObject,
	activeConditions: readonly string[],
	conditions: AnyConditions,
	buckets: Map<string, GlobalRuleBucket>,
	resolveDeclarations: PresetWebRenderOptions["resolveDeclarations"],
	label: string,
): void => {
	for (const [key, value] of Object.entries(style).toSorted(([left], [right]) =>
		left.localeCompare(right),
	)) {
		if (value === null || value === undefined) continue;
		const isConditionBlock =
			Object.hasOwn(conditions, key) || (key === "base" && isPlainRecord(value));
		if (isConditionBlock) {
			if (!isPlainRecord(value))
				throw new Error(`yumcss: preset.web ${label}.${key} must be a style object`);
			const nextConditions = resolveConditionStep(key, conditions, activeConditions);
			collectGlobalStyle(
				value as PresetWebGlobalStyleObject,
				nextConditions,
				conditions,
				buckets,
				resolveDeclarations,
				`${label}.${key}`,
			);
			continue;
		}
		if (!isSafeDeclarationProperty(key))
			throw new Error(`yumcss: preset.web ${label} has an invalid property '${key}'`);
		const propLabel = `${label}.${key}`;
		if (typeof value === "string" || typeof value === "number") {
			recordGlobalDeclaration(
				buckets,
				activeConditions,
				key,
				value,
				resolveDeclarations,
				propLabel,
			);
			continue;
		}
		if (isPlainRecord(value)) {
			collectPropertyConditionValues(
				key,
				value as Readonly<Record<string, PresetWebGlobalValue>>,
				activeConditions,
				conditions,
				buckets,
				resolveDeclarations,
				propLabel,
			);
			continue;
		}
		throw new Error(`yumcss: preset.web ${propLabel} must be a CSS scalar`);
	}
};

const renderGlobals = (
	globals: NonNullable<PresetWeb["globals"]>,
	conditions: AnyConditions,
	resolveDeclarations: PresetWebRenderOptions["resolveDeclarations"],
): string[] =>
	Object.entries(globals)
		.toSorted(([left], [right]) => left.localeCompare(right))
		.flatMap(([selector, style]) => {
			const normalizedSelector = selector.trim();
			if (
				normalizedSelector.length === 0 ||
				normalizedSelector.startsWith("@") ||
				/[;{}]/u.test(normalizedSelector) ||
				normalizedSelector.includes("\u0000")
			)
				throw new Error(
					`yumcss: preset.web globals selector '${selector}' must be a flat CSS selector`,
				);
			const buckets = new Map<string, GlobalRuleBucket>();
			collectGlobalStyle(
				style,
				[],
				conditions,
				buckets,
				resolveDeclarations,
				`globals.${selector}`,
			);
			return Array.from(buckets.entries())
				.toSorted(([leftKey, left], [rightKey, right]) => {
					const depth = left.conditionKeys.length - right.conditionKeys.length;
					return depth !== 0 ? depth : leftKey.localeCompare(rightKey);
				})
				.flatMap(([, bucket]) => {
					const declarations = Array.from(bucket.declarations.entries())
						.toSorted(([left], [right]) => left.localeCompare(right))
						.map(([, declaration]) => declaration)
						.join(";");
					if (declarations.length === 0) return [];
					const composed = composeGlobalSelector(
						normalizedSelector,
						bucket.conditionKeys,
						conditions,
						`globals.${selector}`,
					);
					const baseRule = `${composed.selector}{${declarations}}`;
					return [composed.atRules.reduce((rule, atRule) => `${atRule}{${rule}}`, baseRule)];
				});
		});

const RESERVED_KEYFRAME_NAMES = new Set([
	"default",
	"none",
	"initial",
	"inherit",
	"unset",
	"revert",
	"revert-layer",
]);

const isKeyframeName = (name: string): boolean =>
	name.length > 0 && escapeIdentifier(name) === name && !RESERVED_KEYFRAME_NAMES.has(name);

const renderKeyframe = (
	name: string,
	body: PresetWebKeyframeBody,
	resolveDeclarations: PresetWebRenderOptions["resolveDeclarations"],
): string => {
	if (!isKeyframeName(name))
		throw new Error(
			`yumcss: preset.web keyframe '${name}' must be a valid, non-reserved CSS identifier`,
		);
	const steps = Object.entries(body)
		.map(([step, declarations]) => ({
			name: normalizeKeyframeStepName(step),
			declarations,
		}))
		.toSorted((left, right) => compareKeyframeStepNames(left.name, right.name))
		.map(({ name: step, declarations }) => {
			if (!/^\d+(?:\.\d+)?%$/u.test(step))
				throw new Error(`yumcss: preset.web keyframe '${name}' has invalid step '${step}'`);
			const position = Number.parseFloat(step);
			if (position < 0 || position > 100)
				throw new Error(
					`yumcss: preset.web keyframe '${name}' step '${step}' must be between 0% and 100%`,
				);
			const css = renderDeclarations(
				declarations,
				resolveDeclarations,
				`keyframes.${name}.${step}`,
			);
			return `${step}{${css}}`;
		})
		.join("");
	return `@keyframes ${escapeIdentifier(name)}{${steps}}`;
};

const fontFaceDescriptors = (
	fontFace: PresetWebFontFace,
): Array<{
	readonly name: string;
	readonly value: string | number | undefined;
}> => [
	{ name: "font-family", value: fontFace.family },
	{
		name: "src",
		value: typeof fontFace.src === "string" ? fontFace.src : fontFace.src.join(","),
	},
	{ name: "font-style", value: fontFace.style },
	{ name: "font-weight", value: fontFace.weight },
	{ name: "font-stretch", value: fontFace.stretch },
	{ name: "font-display", value: fontFace.display },
	{ name: "unicode-range", value: fontFace.unicodeRange },
	{ name: "font-feature-settings", value: fontFace.featureSettings },
	{ name: "font-variation-settings", value: fontFace.variationSettings },
	{ name: "font-named-instance", value: fontFace.namedInstance },
	{ name: "size-adjust", value: fontFace.sizeAdjust },
	{ name: "ascent-override", value: fontFace.ascentOverride },
	{ name: "descent-override", value: fontFace.descentOverride },
	{ name: "line-gap-override", value: fontFace.lineGapOverride },
	{ name: "font-language-override", value: fontFace.languageOverride },
	{ name: "font-palette", value: fontFace.palette },
];

const renderFontFace = (label: string, fontFace: PresetWebFontFace): string => {
	if (fontFace.family.trim().length === 0)
		throw new Error(`yumcss: preset.web font face '${label}' requires a family`);
	const sources = Array.isArray(fontFace.src) ? fontFace.src : [fontFace.src];
	if (sources.length === 0 || sources.some((source) => source.trim().length === 0))
		throw new Error(`yumcss: preset.web font face '${label}' requires a source`);
	for (const [index, source] of sources.entries())
		assertSafeCssText(source, `fontFaces.${label}.src[${index}]`);
	const descriptors = fontFaceDescriptors(fontFace)
		.filter(({ value }) => value !== undefined)
		.map(({ name, value }) => {
			if (typeof value === "string") assertSafeCssText(value, `fontFaces.${label}.${name}`);
			if (typeof value === "number" && !Number.isFinite(value))
				throw new Error(`yumcss: preset.web font face '${label}' has a non-finite ${name}`);
			return `${name}:${String(value)}`;
		})
		.join(";");
	return `@font-face{${descriptors}}`;
};

export const renderPresetWeb = ({
	web,
	conditions = {},
	resolveDeclarations,
}: PresetWebRenderOptions): string => {
	if (web === undefined) return "";
	const fontFaces = Object.entries(web.fontFaces ?? {})
		.toSorted(([left], [right]) => left.localeCompare(right))
		.map(([label, fontFace]) => renderFontFace(label, fontFace));
	const keyframes = Object.entries(web.keyframes ?? {})
		.toSorted(([left], [right]) => left.localeCompare(right))
		.map(([name, body]) => renderKeyframe(name, body, resolveDeclarations));
	const globals = renderGlobals(web.globals ?? {}, conditions, resolveDeclarations);
	return [...fontFaces, ...keyframes, ...globals].join("\n");
};
