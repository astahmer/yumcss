/**
 * `yumcss/canvas` — CSS style objects lowered to effect-ui-canvas
 * (`@neolectron/effect-ui-canvas`) `.style({...})` props (plans/021 step 5).
 * Runtime-only, and no effect-ui-canvas import: `CanvasStyle` is a structural
 * mirror of its style props, so yumcss stays dependency-free.
 *
 * ```ts
 * import { createCss } from "yumcss/canvas";
 *
 * const css = createCss();
 * const styles = css.create({
 *   button: {
 *     backgroundColor: "#3b82f6",
 *     padding: "8px 16px",
 *     borderRadius: "6px",
 *     boxShadow: "0 4px 12px rgb(0 0 0 / 0.3)",
 *     _hover: { backgroundColor: "#2563eb" },
 *     _active: { backgroundColor: "#1e40af" },
 *   },
 * });
 * // h.box.style(styles.button)
 * ```
 *
 * `createCss` takes plain CSS properties, the same shape as `yumcss/react-strict-dom`'s;
 * `createDesignCss(preset)` takes the design vocabulary (`$frame`, `$text`…) and
 * lowers through the same backend. Lengths are canvas pixels: `px` → number,
 * `rem` × 16, `%`/`auto` stay strings where effect-ui-canvas's `Length` takes
 * them. Shorthands are parsed: `padding: "8px 16px"`, `border: "1px dashed #fff"`,
 * `outline`, `box-shadow` / `text-shadow` lists, `linear-`, `radial-` and
 * `conic-gradient()`. `_hover` / `_active` lower to the native `hover: {...}` /
 * `active: {...}` paint states, which take paint only (background, borderColor,
 * borderRadius, opacity, color, fill, stroke, boxShadow, outlineColor).
 * `_dark` & co. follow a resolver like on React Native
 * (`{ conditions: { dark: () => isDark } }`); any other condition, and any
 * property or value effect-ui-canvas cannot draw, throws.
 */
import type { DesignPreset, DesignStyleObject } from "./design/types.ts";
import type { StyleObject } from "./types/typings.ts";
import { assign } from "./lib/utils.ts";
import { createDesignObjectCss, createObjectCx } from "./backends/object.ts";
import { createCanvasBackend, type CanvasBackendOptions } from "./backends/canvas.ts";

type CanvasLength = number | "auto" | `${number}%`;
type CanvasSpacing = number | readonly [number, number] | readonly [number, number, number, number];
type CanvasMarginSide = number | "auto";
type CanvasAlign = "auto" | "flex-start" | "center" | "flex-end" | "stretch" | "baseline";
type CanvasDistribute =
	| "flex-start"
	| "center"
	| "flex-end"
	| "space-between"
	| "space-around"
	| "space-evenly";
type CanvasLineStyle = "solid" | "dashed" | "dotted";
/** One axis of a point in a box: pixels, or a percentage. */
type CanvasPosition = number | `${number}%`;
type CanvasStops = ReadonlyArray<readonly [number, string]>;

/** effect-ui-canvas `LinearGradient`: CSS angle in degrees, stops at 0..1. */
export interface CanvasLinearGradient {
	readonly angle: number;
	readonly stops: CanvasStops;
}

/** effect-ui-canvas `RadialGradient`, as CSS `radial-gradient()`. */
export interface CanvasRadialGradient {
	readonly type: "radial";
	readonly shape?: "circle" | "ellipse";
	readonly size?: "closest-side" | "closest-corner" | "farthest-side" | "farthest-corner" | number;
	readonly at?: readonly [CanvasPosition, CanvasPosition];
	readonly stops: CanvasStops;
}

/** effect-ui-canvas `ConicGradient`, as CSS `conic-gradient()`: `from` in degrees, 0 = up. */
export interface CanvasConicGradient {
	readonly type: "conic";
	readonly from?: number;
	readonly at?: readonly [CanvasPosition, CanvasPosition];
	readonly stops: CanvasStops;
}

export type CanvasBackground =
	| string
	| CanvasLinearGradient
	| CanvasRadialGradient
	| CanvasConicGradient;

/** 1 to 4 corner radii in CSS order. */
export type CanvasRadius =
	| number
	| readonly [number, number]
	| readonly [number, number, number]
	| readonly [number, number, number, number];

/** One `box-shadow`, as effect-ui-canvas `BoxShadow`. */
export interface CanvasBoxShadow {
	readonly offsetX: number;
	readonly offsetY: number;
	readonly blur?: number;
	readonly spread?: number;
	readonly color: string;
	readonly inset?: boolean;
}

/** One `text-shadow`, as effect-ui-canvas `TextShadow`. */
export interface CanvasTextShadow {
	readonly offsetX: number;
	readonly offsetY: number;
	readonly blur?: number;
	readonly color: string;
}

/** effect-ui-canvas `StatePaint`: what `hover` / `active` may change. */
export interface CanvasStatePaint {
	readonly background?: CanvasBackground;
	readonly borderColor?: string;
	readonly borderRadius?: CanvasRadius;
	readonly opacity?: number;
	readonly color?: string;
	readonly fill?: string;
	readonly stroke?: string;
	readonly boxShadow?: ReadonlyArray<CanvasBoxShadow>;
	readonly outlineColor?: string;
}

/**
 * The props this backend emits, typed like effect-ui-canvas's `BoxStyle` ∪
 * `TextStyle` ∪ `PathStyle` ∪ `ImageStyle` (only the ones a CSS declaration
 * can produce), so a result passes to `h.box.style(...)`, `h.text.style(...)`,
 * `h.image.style(...)` and `h.path.style(...)`.
 */
export interface CanvasStyle extends CanvasStatePaint {
	readonly width?: CanvasLength;
	readonly height?: CanvasLength;
	readonly minWidth?: CanvasLength;
	readonly minHeight?: CanvasLength;
	readonly maxWidth?: CanvasLength;
	readonly maxHeight?: CanvasLength;
	readonly flexDirection?: "row" | "column" | "row-reverse" | "column-reverse";
	readonly flexWrap?: "nowrap" | "wrap";
	readonly flexGrow?: number;
	readonly flexShrink?: number;
	readonly flexBasis?: CanvasLength;
	readonly gap?: number;
	readonly rowGap?: number;
	readonly columnGap?: number;
	readonly padding?: CanvasSpacing;
	readonly paddingTop?: number;
	readonly paddingRight?: number;
	readonly paddingBottom?: number;
	readonly paddingLeft?: number;
	readonly paddingInline?: number;
	readonly paddingBlock?: number;
	readonly margin?: CanvasSpacing;
	readonly marginTop?: CanvasMarginSide;
	readonly marginRight?: CanvasMarginSide;
	readonly marginBottom?: CanvasMarginSide;
	readonly marginLeft?: CanvasMarginSide;
	readonly marginInline?: CanvasMarginSide;
	readonly marginBlock?: CanvasMarginSide;
	readonly alignItems?: CanvasAlign;
	readonly alignSelf?: CanvasAlign;
	readonly alignContent?: CanvasDistribute | "stretch";
	readonly justifyContent?: CanvasDistribute;
	readonly aspectRatio?: number;
	/** `"none"`: no layout, no paint, no hits. */
	readonly display?: "flex" | "none";
	readonly boxSizing?: "border-box" | "content-box";
	readonly direction?: "ltr" | "rtl";
	readonly position?: "relative" | "absolute";
	readonly top?: number;
	readonly right?: number;
	readonly bottom?: number;
	readonly left?: number;
	readonly overflow?: "visible" | "hidden" | "scroll";
	readonly borderWidth?: number;
	readonly borderTopLeftRadius?: number;
	readonly borderTopRightRadius?: number;
	readonly borderBottomRightRadius?: number;
	readonly borderBottomLeftRadius?: number;
	readonly borderStyle?: CanvasLineStyle;
	readonly outlineWidth?: number;
	readonly outlineStyle?: CanvasLineStyle;
	readonly outlineOffset?: number;
	/** Keeps its room; paints and hits nothing. Inherited. */
	readonly visibility?: "visible" | "hidden";
	/** Paint and hit order among siblings. */
	readonly zIndex?: number;
	readonly hover?: CanvasStatePaint;
	readonly active?: CanvasStatePaint;
	readonly fontSize?: number;
	readonly fontWeight?: number | "normal" | "bold";
	readonly fontFamily?: string;
	readonly fontStyle?: "normal" | "italic";
	readonly textTransform?: "none" | "uppercase" | "lowercase" | "capitalize";
	readonly textDecoration?: "none" | "underline" | "line-through";
	readonly textDecorationColor?: string;
	readonly textShadow?: ReadonlyArray<CanvasTextShadow>;
	/** CSS `line-height`: a multiple of `fontSize`, `"Npx"`, or `"normal"`. */
	readonly lineHeight?: number | `${number}px` | "normal";
	/** Pixels, or `"Nem"` of the element's own `fontSize`. */
	readonly letterSpacing?: number | `${number}em`;
	readonly textAlign?: "left" | "center" | "right";
	readonly whiteSpace?: "normal" | "nowrap" | "pre-wrap";
	readonly maxLines?: number;
	/** CSS `object-fit`. */
	readonly fit?: "contain" | "cover" | "fill";
	readonly objectPosition?: readonly [CanvasPosition, CanvasPosition];
	readonly strokeWidth?: number;
	readonly lineCap?: "butt" | "round" | "square";
	readonly lineJoin?: "miter" | "round" | "bevel";
}

type MaybeStyle<TStyle> = TStyle | undefined | null | false;
type StyleDefinition<TStyle> = TStyle | ((...args: any[]) => TStyle);
type CreatedStyles<TDefinitions> = {
	-readonly [TKey in keyof TDefinitions]: TDefinitions[TKey] extends (
		...args: infer TArgs
	) => unknown
		? (...args: TArgs) => CanvasStyle
		: CanvasStyle;
};

/** CSS-property style objects in, canvas style objects out: the `css.create` shape of `yumcss/react-strict-dom`. */
export interface CanvasCssFn<TStyle extends StyleObject = StyleObject> {
	/** Merges the styles (falsy ones skipped, the last wins per property), then lowers them. */
	(...styles: Array<MaybeStyle<TStyle>>): CanvasStyle;
	/** Lowers each named style, or wraps each style function so its result is lowered. */
	create<TDefinitions extends Record<string, StyleDefinition<TStyle>>>(
		styles: TDefinitions,
	): CreatedStyles<TDefinitions>;
	/** The merged CSS style before lowering (for inspection and tooling). */
	raw(...styles: Array<MaybeStyle<TStyle>>): StyleObject;
}

/** The design vocabulary (`$frame`, `$layout`, `$text`) lowered through the same backend. */
export interface CanvasDesignCssFn<TPreset extends DesignPreset> {
	(...styles: Array<MaybeStyle<DesignStyleObject<TPreset>>>): CanvasStyle;
	/** The token-resolved style IR before lowering (for inspection and tooling). */
	raw: (...styles: Array<MaybeStyle<DesignStyleObject<TPreset>>>) => StyleObject;
}

export interface CanvasCxFn {
	(...inputs: Array<CanvasCxInput>): CanvasStyle;
}

type CanvasCxInput = CanvasStyle | undefined | null | false | readonly CanvasCxInput[];

/** Compiles plain CSS-property style objects to effect-ui-canvas styles. */
export function createCss(options: CanvasBackendOptions = {}): CanvasCssFn {
	const backend = createCanvasBackend(options);
	const merge = (...styles: Array<MaybeStyle<StyleObject>>): StyleObject =>
		assign(...(styles.filter(Boolean) as StyleObject[]));
	const css = ((...styles: Array<MaybeStyle<StyleObject>>) =>
		backend.resolve(merge(...styles)) as CanvasStyle) as CanvasCssFn;
	css.create = ((definitions: Record<string, StyleDefinition<StyleObject>>) =>
		Object.fromEntries(
			Object.entries(definitions).map(([name, definition]) => [
				name,
				typeof definition === "function"
					? (...args: any[]) => css(definition(...args))
					: css(definition),
			]),
		)) as CanvasCssFn["create"];
	css.raw = merge;
	return css;
}

export function createDesignCss<TPreset extends DesignPreset>(
	preset: TPreset,
	options: CanvasBackendOptions = {},
): CanvasDesignCssFn<TPreset> {
	return createDesignObjectCss(preset, createCanvasBackend(options)) as CanvasDesignCssFn<TPreset>;
}

/** Last-wins merge per property, `hover` / `active` merged per paint property. */
export function createCx(): CanvasCxFn {
	return createObjectCx(createCanvasBackend()) as CanvasCxFn;
}

export { createCanvasBackend } from "./backends/canvas.ts";
export type { CanvasBackendOptions } from "./backends/canvas.ts";
export type { ObjectBackend } from "./backends/object.ts";
