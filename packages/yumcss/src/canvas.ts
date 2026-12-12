/**
 * `yumcss/canvas` — the design vocabulary lowered to effect-ui-canvas
 * (`@neolectron/effect-ui-canvas`) style objects (plans/021 step 5).
 * Runtime-only, and no effect-ui-canvas import: `CanvasStyle` is a structural
 * mirror of its `.style({...})` props, so yumcss stays dependency-free.
 *
 * ```ts
 * import { createDesignCss } from "yumcss/canvas";
 * import { examplePreset } from "./yumcss.preset.ts";
 *
 * const dss = createDesignCss(examplePreset);
 * const button = dss({
 *   $frame: { fill: "$blue-500", corners: "lg", pad: [8, 16] },
 *   _hover: { $frame: { fill: "$blue-600" } },
 *   _active: { $frame: { fill: "$blue-800" } },
 * });
 * // h.box.style(button)
 * ```
 *
 * Lengths are canvas pixels: `px` → number, `rem` × 16, `%`/`auto` stay
 * strings where effect-ui-canvas's `Length` takes them. `_hover` / `_active`
 * lower to the native `hover: {...}` / `active: {...}` paint states, which take
 * paint only (background, borderColor, borderRadius, opacity, color, fill,
 * stroke). `_dark` & co. follow a resolver like on React Native
 * (`{ conditions: { dark: () => isDark } }`); any other condition, and any
 * property effect-ui-canvas has no prop for, throws. Line heights follow CSS:
 * a unitless token is a multiple of the font size, px/rem become `"Npx"`.
 */
import type { DesignPreset, DesignStyleObject } from "./design/types.ts";
import type { StyleObject } from "./types/typings.ts";
import { createDesignObjectCss, createObjectCx } from "./backends/object.ts";
import { createCanvasBackend, type CanvasBackendOptions } from "./backends/canvas.ts";

type CanvasLength = number | "auto" | `${number}%`;
type CanvasSpacing = number | readonly [number, number] | readonly [number, number, number, number];
type CanvasMarginSide = number | "auto";
type CanvasAlign = "auto" | "flex-start" | "center" | "flex-end" | "stretch" | "baseline";

/** effect-ui-canvas `LinearGradient`: CSS angle in degrees, stops at 0..1. */
export interface CanvasLinearGradient {
	readonly angle: number;
	readonly stops: ReadonlyArray<readonly [number, string]>;
}

/** effect-ui-canvas `StatePaint`: what `hover` / `active` may change. */
export interface CanvasStatePaint {
	readonly background?: string | CanvasLinearGradient;
	readonly borderColor?: string;
	readonly borderRadius?: number;
	readonly opacity?: number;
	readonly color?: string;
	readonly fill?: string;
	readonly stroke?: string;
}

/**
 * The props this backend emits, typed like effect-ui-canvas's `BoxStyle` ∪
 * `TextStyle` ∪ `PathStyle` (only the ones a CSS declaration can produce), so
 * a result passes to `h.box.style(...)`, `h.text.style(...)` and
 * `h.path.style(...)`.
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
	readonly justifyContent?:
		| "flex-start"
		| "center"
		| "flex-end"
		| "space-between"
		| "space-around"
		| "space-evenly";
	readonly position?: "relative" | "absolute";
	readonly top?: number;
	readonly right?: number;
	readonly bottom?: number;
	readonly left?: number;
	readonly overflow?: "visible" | "hidden" | "scroll";
	readonly borderWidth?: number;
	/** Paint and hit order among siblings. */
	readonly zIndex?: number;
	readonly hover?: CanvasStatePaint;
	readonly active?: CanvasStatePaint;
	readonly fontSize?: number;
	readonly fontWeight?: number | "normal" | "bold";
	readonly fontFamily?: string;
	/** CSS `line-height`: a multiple of `fontSize`, `"Npx"`, or `"normal"`. */
	readonly lineHeight?: number | `${number}px` | "normal";
	/** Pixels, or `"Nem"` of the element's own `fontSize`. */
	readonly letterSpacing?: number | `${number}em`;
	readonly textAlign?: "left" | "center" | "right";
	readonly whiteSpace?: "normal" | "nowrap" | "pre-wrap";
	readonly maxLines?: number;
	readonly strokeWidth?: number;
	readonly lineCap?: "butt" | "round" | "square";
	readonly lineJoin?: "miter" | "round" | "bevel";
}

export interface CanvasCssFn<TPreset extends DesignPreset> {
	(...styles: Array<DesignStyleObject<TPreset> | undefined | null | false>): CanvasStyle;
	/** The token-resolved style IR before lowering (for inspection and tooling). */
	raw: (...styles: Array<DesignStyleObject<TPreset> | undefined | null | false>) => StyleObject;
}

export interface CanvasCxFn {
	(...inputs: Array<CanvasCxInput>): CanvasStyle;
}

type CanvasCxInput = CanvasStyle | undefined | null | false | readonly CanvasCxInput[];

export function createDesignCss<TPreset extends DesignPreset>(
	preset: TPreset,
	options: CanvasBackendOptions = {},
): CanvasCssFn<TPreset> {
	return createDesignObjectCss(preset, createCanvasBackend(options)) as CanvasCssFn<TPreset>;
}

/** Last-wins merge per property, `hover` / `active` merged per paint property. */
export function createCx(): CanvasCxFn {
	return createObjectCx(createCanvasBackend()) as CanvasCxFn;
}

export { createCanvasBackend } from "./backends/canvas.ts";
export type { CanvasBackendOptions } from "./backends/canvas.ts";
export type { ObjectBackend } from "./backends/object.ts";
