/**
 * `yumcss/canvas` — CSS style objects lowered to the canvas paint format
 * (`CanvasPaintStyle`, plans/062): pixels, colour tokens, gradient and shadow
 * objects, per-corner radii, text props, and Yoga layout kept apart, for any
 * canvas library to read through a `CanvasAdapter` (`yumcss/canvas/konva`,
 * or one the library ships). Runtime-only and dependency-free.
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
 * // styles.button.radius → [6, 6, 6, 6]; styles.button.layout.paddingLeft → 16
 * ```
 *
 * `createCss` takes plain CSS properties, the same shape as `yumcss/react-strict-dom`'s;
 * `createDesignCss(preset)` takes the design vocabulary (`$frame`, `$text`…) and
 * lowers through the same backend. Shorthands are parsed into longhands:
 * `padding: "8px 16px"`, `border: "1px dashed #fff"`, `outline`, `gap`,
 * `box-shadow` / `text-shadow` lists, `linear-`, `radial-` and
 * `conic-gradient()`. `_hover` / `_active` lower to the `hover` / `active`
 * paint states, which take paint only (background, borderColor, radius,
 * opacity, color, fill, stroke, shadows, outlineColor). `_dark` & co. follow a
 * resolver like on React Native (`{ conditions: { dark: () => isDark } }`);
 * any other condition, and any property or value the format cannot carry,
 * throws.
 */
import type { DesignPreset, DesignStyleObject } from "./design/types.ts";
import type { StyleObject } from "./types/typings.ts";
import type { CanvasPaintStyle } from "./backends/canvas-paint.ts";
import { assign } from "./lib/utils.ts";
import { createDesignObjectCss, createObjectCx } from "./backends/object.ts";
import { createCanvasBackend, type CanvasBackendOptions } from "./backends/canvas.ts";

type MaybeStyle<TStyle> = TStyle | undefined | null | false;
type StyleDefinition<TStyle> = TStyle | ((...args: any[]) => TStyle);
type CreatedStyles<TDefinitions> = {
	-readonly [TKey in keyof TDefinitions]: TDefinitions[TKey] extends (
		...args: infer TArgs
	) => unknown
		? (...args: TArgs) => CanvasPaintStyle
		: CanvasPaintStyle;
};

/** CSS-property style objects in, canvas paint styles out: the `css.create` shape of `yumcss/react-strict-dom`. */
export interface CanvasCssFn<TStyle extends StyleObject = StyleObject> {
	/** Merges the styles (falsy ones skipped, the last wins per property), then lowers them. */
	(...styles: Array<MaybeStyle<TStyle>>): CanvasPaintStyle;
	/** Lowers each named style, or wraps each style function so its result is lowered. */
	create<TDefinitions extends Record<string, StyleDefinition<TStyle>>>(
		styles: TDefinitions,
	): CreatedStyles<TDefinitions>;
	/** The merged CSS style before lowering (for inspection and tooling). */
	raw(...styles: Array<MaybeStyle<TStyle>>): StyleObject;
}

/** The design vocabulary (`$frame`, `$layout`, `$text`) lowered through the same backend. */
export interface CanvasDesignCssFn<TPreset extends DesignPreset> {
	(...styles: Array<MaybeStyle<DesignStyleObject<TPreset>>>): CanvasPaintStyle;
	/** The token-resolved style IR before lowering (for inspection and tooling). */
	raw: (...styles: Array<MaybeStyle<DesignStyleObject<TPreset>>>) => StyleObject;
}

export interface CanvasCxFn {
	(...inputs: Array<CanvasCxInput>): CanvasPaintStyle;
}

type CanvasCxInput = CanvasPaintStyle | undefined | null | false | readonly CanvasCxInput[];

/** Compiles plain CSS-property style objects to the canvas paint format. */
export function createCss(options: CanvasBackendOptions = {}): CanvasCssFn {
	const backend = createCanvasBackend(options);
	const merge = (...styles: Array<MaybeStyle<StyleObject>>): StyleObject =>
		assign(...(styles.filter(Boolean) as StyleObject[]));
	const css = ((...styles: Array<MaybeStyle<StyleObject>>) =>
		backend.resolve(merge(...styles)) as CanvasPaintStyle) as CanvasCssFn;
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

/**
 * Last-wins merge per format key; `layout`, `hover` and `active` merge key by
 * key. A composite value (`radius`, a gradient, `shadows`) replaces whole: to
 * cascade CSS longhands such as one corner over a shorthand, pass both styles
 * to `css(...)`, which merges before lowering.
 */
export function createCx(): CanvasCxFn {
	return createObjectCx(createCanvasBackend()) as CanvasCxFn;
}

export { createCanvasBackend } from "./backends/canvas.ts";
export type { CanvasBackendOptions } from "./backends/canvas.ts";
export type { ObjectBackend } from "./backends/object.ts";
export { CANVAS_PAINT_FORMAT } from "./backends/canvas-paint.ts";
export type {
	CanvasColor,
	CanvasColorStop,
	CanvasConicGradient,
	CanvasCoordinate,
	CanvasFill,
	CanvasGradient,
	CanvasLayout,
	CanvasLength,
	CanvasLetterSpacing,
	CanvasLineHeight,
	CanvasLinearGradient,
	CanvasLineStyle,
	CanvasPaintFormat,
	CanvasPaintState,
	CanvasPaintStyle,
	CanvasPoint,
	CanvasRadialExtent,
	CanvasRadialGradient,
	CanvasRadii,
	CanvasShadow,
	CanvasTextShadow,
} from "./backends/canvas-paint.ts";
export {
	CANVAS_ADAPTER_CAPABILITIES_SCHEMA,
	CANVAS_PAINT_FEATURES,
	CanvasPaintFeature,
	canvasPaintFeatures,
	createCanvasAdapterRegistry,
	defineCanvasAdapter,
} from "./backends/canvas-adapter.ts";
export type {
	CanvasAdapter,
	CanvasAdapterCapabilities,
	CanvasAdapterRegistry,
} from "./backends/canvas-adapter.ts";
