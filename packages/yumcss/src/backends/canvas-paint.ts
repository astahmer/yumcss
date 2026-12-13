/**
 * The canvas paint format: CSS resolved into values a canvas renderer uses
 * without parsing CSS (plans/062). yumcss owns it; renderers read it through
 * a `CanvasAdapter` (canvas-adapter.ts).
 *
 * Rules every value follows:
 *
 * - Lengths are CSS pixels as numbers. `%` and `auto` appear only in
 *   `layout`, where Yoga takes them.
 * - Colours are one CSS `<color>` token as authored (`#3b82f6`,
 *   `rgb(0 0 0 / 0.3)`, `oklch(…)`, `red`): never `currentColor`, `var()`,
 *   `inherit` or a list. Every canvas `fillStyle` takes them; a renderer whose
 *   own colour parser takes fewer forms rejects the rest in its adapter.
 * - No shorthands and no precedence: every key is one longhand, so a state
 *   or a later style applies by a plain spread (`{ ...base, ...hover }`), and
 *   `layout` the same way one level down.
 * - A composite value is one value: a gradient, `radius`, a shadow list, a
 *   tagged `lineHeight` / `letterSpacing` replace whole, never key by key.
 * - Defaults are CSS's, except a border with a width and no style is solid
 *   (as on React Native: canvas borders have no `none` style).
 */

/** The format identifier an adapter declares it reads. */
export const CANVAS_PAINT_FORMAT = "yumcss.canvas-paint/1" as const;
export type CanvasPaintFormat = typeof CANVAS_PAINT_FORMAT;

/** One CSS `<color>` token, as authored. */
export type CanvasColor = string;

/** One axis of a point in the element's box: pixels from its left / top edge, or a percentage of its size. */
export type CanvasCoordinate = number | `${number}%`;
export type CanvasPoint = readonly [x: CanvasCoordinate, y: CanvasCoordinate];

/** A colour stop at `offset` from 0 to 1 along the gradient, offsets never decreasing. */
export interface CanvasColorStop {
	readonly offset: number;
	readonly color: CanvasColor;
}

/** CSS `linear-gradient()`: `angle` in degrees, 0 towards the top, clockwise; across the box as CSS sizes it. */
export interface CanvasLinearGradient {
	readonly kind: "linear";
	readonly angle: number;
	readonly stops: readonly CanvasColorStop[];
}

export type CanvasRadialExtent =
	| "closest-side"
	| "closest-corner"
	| "farthest-side"
	| "farthest-corner";

/** CSS `radial-gradient()`, defaults filled in: a number `size` is a circle's radius in pixels. */
export interface CanvasRadialGradient {
	readonly kind: "radial";
	readonly shape: "circle" | "ellipse";
	readonly size: CanvasRadialExtent | number;
	readonly center: CanvasPoint;
	readonly stops: readonly CanvasColorStop[];
}

/** CSS `conic-gradient()`: clockwise `from` an angle in degrees (0 = up) around `center`. */
export interface CanvasConicGradient {
	readonly kind: "conic";
	readonly from: number;
	readonly center: CanvasPoint;
	readonly stops: readonly CanvasColorStop[];
}

export type CanvasGradient = CanvasLinearGradient | CanvasRadialGradient | CanvasConicGradient;
/** What a box is filled with. */
export type CanvasFill = CanvasColor | CanvasGradient;

/** Circular corner radii in pixels: top-left, top-right, bottom-right, bottom-left. */
export type CanvasRadii = readonly [
	topLeft: number,
	topRight: number,
	bottomRight: number,
	bottomLeft: number,
];

/**
 * How a border or an outline is stroked. Dashes are 3 × the line width with
 * gaps as long; dots are round, one width across, a width apart.
 */
export type CanvasLineStyle = "solid" | "dashed" | "dotted";

/** One `box-shadow`, every field resolved. `blur` is CSS's blur radius (the canvas `shadowBlur`). */
export interface CanvasShadow {
	readonly x: number;
	readonly y: number;
	readonly blur: number;
	readonly spread: number;
	readonly color: CanvasColor;
	readonly inset: boolean;
}

/** One `text-shadow`. */
export interface CanvasTextShadow {
	readonly x: number;
	readonly y: number;
	readonly blur: number;
	readonly color: CanvasColor;
}

/**
 * CSS `line-height`: a multiple of the element's `fontSize` (unitless, `em`,
 * `%`), pixels, or the renderer's `"normal"`. Kept as authored because a
 * multiple follows a later `fontSize`.
 */
export type CanvasLineHeight = "normal" | { readonly multiple: number } | { readonly px: number };

/** CSS `letter-spacing`: pixels, or a fraction of the element's `fontSize`. */
export type CanvasLetterSpacing = number | { readonly em: number };

/** A Yoga length: pixels, a percentage of the parent, or `"auto"`. */
export type CanvasLength = number | "auto" | `${number}%`;

type CanvasAlign = "auto" | "flex-start" | "center" | "flex-end" | "stretch" | "baseline";
type CanvasDistribute =
	| "flex-start"
	| "center"
	| "flex-end"
	| "space-between"
	| "space-around"
	| "space-evenly";

/**
 * Layout in Yoga terms, kept apart from paint: a renderer without a layout
 * engine rejects it or hands it to one. Every edge is resolved (`padding`,
 * `paddingInline`, `gap`… are spread to sides and axes). The border width
 * insets the content too: it is `borderWidth`, on the paint side.
 */
export interface CanvasLayout {
	readonly display?: "flex" | "none";
	readonly position?: "relative" | "absolute";
	readonly top?: number;
	readonly right?: number;
	readonly bottom?: number;
	readonly left?: number;
	readonly width?: CanvasLength;
	readonly height?: CanvasLength;
	readonly minWidth?: CanvasLength;
	readonly minHeight?: CanvasLength;
	readonly maxWidth?: CanvasLength;
	readonly maxHeight?: CanvasLength;
	readonly aspectRatio?: number;
	readonly boxSizing?: "border-box" | "content-box";
	readonly direction?: "ltr" | "rtl";
	readonly flexDirection?: "row" | "column" | "row-reverse" | "column-reverse";
	readonly flexWrap?: "nowrap" | "wrap";
	readonly flexGrow?: number;
	readonly flexShrink?: number;
	readonly flexBasis?: CanvasLength;
	readonly alignItems?: CanvasAlign;
	readonly alignSelf?: CanvasAlign;
	readonly alignContent?: CanvasDistribute | "stretch";
	readonly justifyContent?: CanvasDistribute;
	readonly rowGap?: number;
	readonly columnGap?: number;
	readonly paddingTop?: number;
	readonly paddingRight?: number;
	readonly paddingBottom?: number;
	readonly paddingLeft?: number;
	readonly marginTop?: number | "auto";
	readonly marginRight?: number | "auto";
	readonly marginBottom?: number | "auto";
	readonly marginLeft?: number | "auto";
	readonly overflow?: "visible" | "hidden" | "scroll";
}

/** The paint a state (`hover`, `active`) may change: nothing that moves or resizes anything. */
export interface CanvasPaintState {
	readonly background?: CanvasFill;
	readonly borderColor?: CanvasColor;
	readonly radius?: CanvasRadii;
	readonly opacity?: number;
	readonly color?: CanvasColor;
	readonly fill?: CanvasColor;
	readonly stroke?: CanvasColor;
	readonly shadows?: readonly CanvasShadow[];
	readonly outlineColor?: CanvasColor;
}

/** One element's style in the canvas paint format. */
export interface CanvasPaintStyle extends CanvasPaintState {
	readonly borderWidth?: number;
	/** Absent: solid. */
	readonly borderStyle?: CanvasLineStyle;
	readonly outlineWidth?: number;
	/** CSS draws no outline without a style, so an outline always has one. */
	readonly outlineStyle?: CanvasLineStyle;
	readonly outlineOffset?: number;
	readonly visibility?: "visible" | "hidden";
	/** Paint order among siblings. */
	readonly zIndex?: number;
	readonly fontSize?: number;
	/** 100 to 900; `normal` is 400, `bold` 700. */
	readonly fontWeight?: number;
	readonly fontStyle?: "normal" | "italic";
	readonly fontFamily?: string;
	readonly lineHeight?: CanvasLineHeight;
	readonly letterSpacing?: CanvasLetterSpacing;
	readonly textTransform?: "none" | "uppercase" | "lowercase" | "capitalize";
	readonly textDecoration?: "none" | "underline" | "line-through";
	readonly textDecorationColor?: CanvasColor;
	readonly textShadows?: readonly CanvasTextShadow[];
	readonly textAlign?: "left" | "center" | "right";
	readonly whiteSpace?: "normal" | "nowrap" | "pre-wrap";
	readonly textOverflow?: "clip" | "ellipsis";
	/** CSS `line-clamp`: at most this many lines, the last one ending in `…` when cut. */
	readonly maxLines?: number;
	/** Vector paint (SVG `stroke-width`), in the path's own units. */
	readonly strokeWidth?: number;
	readonly lineCap?: "butt" | "round" | "square";
	readonly lineJoin?: "miter" | "round" | "bevel";
	readonly objectFit?: "contain" | "cover" | "fill";
	readonly objectPosition?: CanvasPoint;
	readonly layout?: CanvasLayout;
	readonly hover?: CanvasPaintState;
	/** Over `hover`, while pressed. */
	readonly active?: CanvasPaintState;
}
