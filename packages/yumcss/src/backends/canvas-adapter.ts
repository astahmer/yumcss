/**
 * The adapter contract between the canvas paint format and a canvas library
 * (plans/062). An adapter declares, per feature of the format, whether its
 * library draws it exactly, partly, or not at all; `defineCanvasAdapter`
 * enforces that declaration before the adapter's own mapping runs, so a
 * style using a feature the library cannot draw throws, naming the feature
 * and the keys, instead of painting something else.
 */
import { CANVAS_PAINT_FORMAT, type CanvasPaintFormat } from "./canvas-paint.ts";
import type { CanvasPaintState, CanvasPaintStyle } from "./canvas-paint.ts";
import type { BackendCapabilityLevel } from "./types.ts";

/** What a style can ask of a renderer, one entry per thing a library may or may not draw. */
export const CanvasPaintFeature = {
	Background: "background",
	LinearGradient: "linear-gradient",
	RadialGradient: "radial-gradient",
	ConicGradient: "conic-gradient",
	Border: "border",
	BorderPattern: "border-pattern",
	Radius: "radius",
	Shadow: "shadow",
	ShadowList: "shadow-list",
	ShadowSpread: "shadow-spread",
	InsetShadow: "inset-shadow",
	Outline: "outline",
	Opacity: "opacity",
	Visibility: "visibility",
	ZIndex: "z-index",
	Text: "text",
	LetterSpacing: "letter-spacing",
	TextTransform: "text-transform",
	TextDecoration: "text-decoration",
	TextDecorationColor: "text-decoration-color",
	TextShadow: "text-shadow",
	TextShadowList: "text-shadow-list",
	TextWrap: "text-wrap",
	TextOverflow: "text-overflow",
	Path: "path",
	ObjectFit: "object-fit",
	Layout: "layout",
	States: "states",
} as const;
export type CanvasPaintFeature = (typeof CanvasPaintFeature)[keyof typeof CanvasPaintFeature];

/** Every feature, in a stable order (const objects have no ordered values at the type level). */
export const CANVAS_PAINT_FEATURES: readonly CanvasPaintFeature[] = [
	CanvasPaintFeature.Background,
	CanvasPaintFeature.LinearGradient,
	CanvasPaintFeature.RadialGradient,
	CanvasPaintFeature.ConicGradient,
	CanvasPaintFeature.Border,
	CanvasPaintFeature.BorderPattern,
	CanvasPaintFeature.Radius,
	CanvasPaintFeature.Shadow,
	CanvasPaintFeature.ShadowList,
	CanvasPaintFeature.ShadowSpread,
	CanvasPaintFeature.InsetShadow,
	CanvasPaintFeature.Outline,
	CanvasPaintFeature.Opacity,
	CanvasPaintFeature.Visibility,
	CanvasPaintFeature.ZIndex,
	CanvasPaintFeature.Text,
	CanvasPaintFeature.LetterSpacing,
	CanvasPaintFeature.TextTransform,
	CanvasPaintFeature.TextDecoration,
	CanvasPaintFeature.TextDecorationColor,
	CanvasPaintFeature.TextShadow,
	CanvasPaintFeature.TextShadowList,
	CanvasPaintFeature.TextWrap,
	CanvasPaintFeature.TextOverflow,
	CanvasPaintFeature.Path,
	CanvasPaintFeature.ObjectFit,
	CanvasPaintFeature.Layout,
	CanvasPaintFeature.States,
];

export const CANVAS_ADAPTER_CAPABILITIES_SCHEMA = "yumcss.canvas-adapter-capabilities/1" as const;

/**
 * What a library draws: `exact` as the format says; `partial` with a
 * documented difference or for some values only (the adapter throws on the
 * rest); `unsupported` never (the contract throws before mapping).
 */
export interface CanvasAdapterCapabilities {
	readonly schema: typeof CANVAS_ADAPTER_CAPABILITIES_SCHEMA;
	/** The format version the adapter reads. */
	readonly format: CanvasPaintFormat;
	readonly features: Readonly<Record<CanvasPaintFeature, BackendCapabilityLevel>>;
}

/** Reads the canvas paint format into one library's native props. */
export interface CanvasAdapter<TNative = unknown> {
	/** The library, e.g. `"konva"`; unique in a registry. */
	readonly id: string;
	readonly capabilities: CanvasAdapterCapabilities;
	toNative(style: CanvasPaintStyle): TNative;
}

const TEXT_KEYS = [
	"color",
	"fontSize",
	"fontWeight",
	"fontStyle",
	"fontFamily",
	"lineHeight",
	"textAlign",
] as const;
const PATH_KEYS = ["fill", "stroke", "strokeWidth", "lineCap", "lineJoin"] as const;

/** The features one paint object (an element's own, or a state's) uses, with the keys that use them. */
const collect = (
	style: CanvasPaintStyle | CanvasPaintState,
	used: Map<CanvasPaintFeature, string[]>,
	at: string,
): void => {
	const add = (feature: CanvasPaintFeature, key: string) => {
		const keys = used.get(feature);
		if (keys === undefined) used.set(feature, [at + key]);
		else if (!keys.includes(at + key)) keys.push(at + key);
	};
	const full = style as CanvasPaintStyle;
	const background = full.background;
	if (typeof background === "string") add(CanvasPaintFeature.Background, "background");
	else if (background !== undefined)
		add(
			background.kind === "linear"
				? CanvasPaintFeature.LinearGradient
				: background.kind === "radial"
					? CanvasPaintFeature.RadialGradient
					: CanvasPaintFeature.ConicGradient,
			"background",
		);
	for (const key of ["borderWidth", "borderColor"] as const)
		if (full[key] !== undefined) add(CanvasPaintFeature.Border, key);
	if (full.borderStyle !== undefined && full.borderStyle !== "solid")
		add(CanvasPaintFeature.BorderPattern, "borderStyle");
	if (full.radius !== undefined) add(CanvasPaintFeature.Radius, "radius");
	const shadows = full.shadows ?? [];
	if (shadows.some((shadow) => !shadow.inset)) add(CanvasPaintFeature.Shadow, "shadows");
	if (shadows.length > 1) add(CanvasPaintFeature.ShadowList, "shadows");
	if (shadows.some((shadow) => shadow.spread !== 0))
		add(CanvasPaintFeature.ShadowSpread, "shadows");
	if (shadows.some((shadow) => shadow.inset)) add(CanvasPaintFeature.InsetShadow, "shadows");
	for (const key of ["outlineWidth", "outlineColor", "outlineStyle", "outlineOffset"] as const)
		if (full[key] !== undefined) add(CanvasPaintFeature.Outline, key);
	if (full.opacity !== undefined) add(CanvasPaintFeature.Opacity, "opacity");
	if (full.visibility !== undefined) add(CanvasPaintFeature.Visibility, "visibility");
	if (full.zIndex !== undefined) add(CanvasPaintFeature.ZIndex, "zIndex");
	for (const key of TEXT_KEYS) if (full[key] !== undefined) add(CanvasPaintFeature.Text, key);
	if (full.letterSpacing !== undefined) add(CanvasPaintFeature.LetterSpacing, "letterSpacing");
	if (full.textTransform !== undefined) add(CanvasPaintFeature.TextTransform, "textTransform");
	if (full.textDecoration !== undefined) add(CanvasPaintFeature.TextDecoration, "textDecoration");
	if (full.textDecorationColor !== undefined)
		add(CanvasPaintFeature.TextDecorationColor, "textDecorationColor");
	const textShadows = full.textShadows ?? [];
	if (textShadows.length > 0) add(CanvasPaintFeature.TextShadow, "textShadows");
	if (textShadows.length > 1) add(CanvasPaintFeature.TextShadowList, "textShadows");
	if (full.whiteSpace !== undefined) add(CanvasPaintFeature.TextWrap, "whiteSpace");
	for (const key of ["textOverflow", "maxLines"] as const)
		if (full[key] !== undefined) add(CanvasPaintFeature.TextOverflow, key);
	for (const key of PATH_KEYS) if (full[key] !== undefined) add(CanvasPaintFeature.Path, key);
	for (const key of ["objectFit", "objectPosition"] as const)
		if (full[key] !== undefined) add(CanvasPaintFeature.ObjectFit, key);
	for (const key of Object.keys(full.layout ?? {})) add(CanvasPaintFeature.Layout, `layout.${key}`);
};

/** Every feature a style uses (its states included), with the keys (`hover.background`…) that use it. */
export function canvasPaintFeatures(
	style: CanvasPaintStyle,
): ReadonlyMap<CanvasPaintFeature, readonly string[]> {
	const used = new Map<CanvasPaintFeature, string[]>();
	collect(style, used, "");
	for (const state of ["hover", "active"] as const) {
		const paint = style[state];
		if (paint === undefined) continue;
		used.set(CanvasPaintFeature.States, [...(used.get(CanvasPaintFeature.States) ?? []), state]);
		collect(paint, used, `${state}.`);
	}
	return used;
}

/**
 * An adapter whose `toNative` first refuses every feature its capabilities
 * mark `unsupported`, then maps. Throws at definition if the adapter reads
 * another format version.
 */
export function defineCanvasAdapter<TNative>(
	adapter: CanvasAdapter<TNative>,
): CanvasAdapter<TNative> {
	if (adapter.capabilities.format !== CANVAS_PAINT_FORMAT)
		throw new Error(
			`yumcss/canvas: adapter "${adapter.id}" reads ${adapter.capabilities.format}, not ${CANVAS_PAINT_FORMAT}`,
		);
	return {
		id: adapter.id,
		capabilities: adapter.capabilities,
		toNative: (style) => {
			for (const [feature, keys] of canvasPaintFeatures(style))
				if (adapter.capabilities.features[feature] === "unsupported")
					throw new Error(
						`yumcss/canvas/${adapter.id}: ${feature} is not supported by ${adapter.id} (${keys.join(", ")})`,
					);
			return adapter.toNative(style);
		},
	};
}

/** Adapters by id: tooling and apps that paint one style with several libraries pick them here. */
export interface CanvasAdapterRegistry {
	/** Registration order. */
	readonly ids: readonly string[];
	get(id: string): CanvasAdapter;
}

export function createCanvasAdapterRegistry(
	adapters: readonly CanvasAdapter[],
): CanvasAdapterRegistry {
	const byId = new Map<string, CanvasAdapter>();
	for (const adapter of adapters) {
		if (byId.has(adapter.id))
			throw new Error(`yumcss/canvas: adapter "${adapter.id}" is registered twice`);
		if (adapter.capabilities.format !== CANVAS_PAINT_FORMAT)
			throw new Error(
				`yumcss/canvas: adapter "${adapter.id}" reads ${adapter.capabilities.format}, not ${CANVAS_PAINT_FORMAT}`,
			);
		byId.set(adapter.id, adapter);
	}
	return {
		ids: [...byId.keys()],
		get: (id) => {
			const adapter = byId.get(id);
			if (adapter === undefined)
				throw new Error(
					`yumcss/canvas: no adapter "${id}" (registered: ${[...byId.keys()].join(", ") || "none"})`,
				);
			return adapter;
		},
	};
}
