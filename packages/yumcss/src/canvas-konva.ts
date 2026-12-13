/**
 * `yumcss/canvas/konva` — the canvas paint format read into Konva configs
 * (plans/062). Type-only on Konva (an optional peer): no Konva code runs here.
 *
 * ```ts
 * import Konva from "konva";
 * import { createCss } from "yumcss/canvas";
 * import { konva } from "yumcss/canvas/konva";
 *
 * const styles = createCss().create({ chip: { width: "96px", height: "32px",
 *   backgroundColor: "#3b82f6", borderRadius: "8px", _hover: { backgroundColor: "#2563eb" } } });
 * const chip = konva.toNative(styles.chip);
 * const box = new Konva.Rect(chip.box);
 * box.on("pointerenter", () => box.setAttrs(chip.hover!.box));
 * box.on("pointerleave", () => box.setAttrs(chip.box));
 * ```
 *
 * One style becomes up to four native nodes, added in this order:
 *
 * - `box` → `new Konva.Rect(...)`: background, radius, shadow, over the whole
 *   border box (CSS's `background-clip` and shadow shape).
 * - `border` → `new Konva.Rect(...)`, stroke only. A Konva stroke straddles
 *   the rect's edge; a CSS border lies inside the box. So the border rect is
 *   inset by half the border width (`offsetX` / `offsetY`, `width` /
 *   `height` and `cornerRadius` shrunk), its outer edge on the box's edge,
 *   with the background under its dash gaps as in CSS. One Rect cannot do
 *   both: its fill would stop at the stroke's centre line.
 * - `text` → `new Konva.Text({ ...text, text: "…" })`.
 * - `path` → `new Konva.Path({ ...path, data: "…" })` (vector `fill` / `stroke`).
 *
 * Konva has no layout engine: `layout.width` / `layout.height` in pixels are
 * the node's `width` / `height`; any other layout key throws. Lay the tree
 * out with your own engine (`style.layout` is in Yoga terms) and place nodes
 * with `x` / `y`. Konva has no hover or pressed state either: `hover` and
 * `active` come back as complete attribute sets (the element's paint under
 * each state, `undefined` for what another set adds), so one `setAttrs` from
 * a pointer event moves a node from any state to any other.
 */
import type { ShapeConfig } from "konva/lib/Shape";
import type { RectConfig } from "konva/lib/shapes/Rect";
import type { TextConfig } from "konva/lib/shapes/Text";
import { defineCanvasAdapter, type CanvasAdapter } from "./backends/canvas-adapter.ts";
import {
	CANVAS_PAINT_FORMAT,
	type CanvasColorStop,
	type CanvasCoordinate,
	type CanvasPaintStyle,
	type CanvasRadialGradient,
	type CanvasShadow,
	type CanvasTextShadow,
} from "./backends/canvas-paint.ts";

/** The nodes one style paints with. */
export interface KonvaPaint {
	/** For `new Konva.Rect(box)`: background, radius, shadow. */
	readonly box?: RectConfig;
	/** For `new Konva.Rect(border)`, over `box`: the border, inside the box. */
	readonly border?: RectConfig;
	/** For `new Konva.Text({ ...text, text })`. */
	readonly text?: TextConfig;
	/** For `new Konva.Path({ ...path, data })`. */
	readonly path?: ShapeConfig;
}

export interface KonvaNative extends KonvaPaint {
	/** Everything to `setAttrs` while the pointer is over the element. */
	readonly hover?: KonvaPaint;
	/** Everything to `setAttrs` while it is pressed (over `hover`). */
	readonly active?: KonvaPaint;
}

const fail = (why: string): never => {
	throw new Error(`yumcss/canvas/konva: ${why}`);
};

/** Konva parses shadow colours itself (`Util.colorToRGBA`): hex, `rgb()`/`rgba()`, `hsl()`/`hsla()` and names; it skips a shadow it cannot parse. */
const KONVA_COLOR = /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|(?:rgba?|hsla?)\([^()]*\)|[a-z]+)$/i;
const shadowColor = (key: string, color: string): string =>
	KONVA_COLOR.test(color)
		? color
		: fail(
				`${key} colour "${color}" is not one Konva parses for shadows (hex, rgb(), hsl() or a name)`,
			);

const boxShadow = (shadow: CanvasShadow | undefined): ShapeConfig =>
	shadow === undefined
		? {}
		: {
				shadowColor: shadowColor("shadows", shadow.color),
				shadowBlur: shadow.blur,
				shadowOffsetX: shadow.x,
				shadowOffsetY: shadow.y,
			};

const textShadow = (shadow: CanvasTextShadow | undefined): ShapeConfig =>
	shadow === undefined
		? {}
		: {
				shadowColor: shadowColor("textShadows", shadow.color),
				shadowBlur: shadow.blur,
				shadowOffsetX: shadow.x,
				shadowOffsetY: shadow.y,
			};

/** Node pixels, without the float noise of sin / cos (`19.999999999999996`). */
const snap = (value: number): number => Math.round(value * 1e6) / 1e6;
const point = (x: number, y: number) => ({ x: snap(x), y: snap(y) });

const flatStops = (stops: readonly CanvasColorStop[]): Array<number | string> =>
	stops.flatMap((stop) => [stop.offset, stop.color]);

/** The box's size in pixels, which a Konva rect needs to place a gradient or an inside border. */
const boxSize = (style: CanvasPaintStyle, why: string) => {
	const { width, height } = style.layout ?? {};
	if (typeof width !== "number" || typeof height !== "number")
		return fail(`${why} needs the box size: set width and height in pixels`);
	return { width, height };
};

/** The padding box (CSS sizes gradients by it), in the box rect's pixels. */
const paddingBox = (style: CanvasPaintStyle) => {
	const { width, height } = boxSize(style, "a gradient (Konva gradients are in node pixels)");
	const border = style.borderWidth ?? 0;
	return { x: border, y: border, width: width - 2 * border, height: height - 2 * border };
};

const along = (coordinate: CanvasCoordinate, size: number): number =>
	typeof coordinate === "number" ? coordinate : (Number.parseFloat(coordinate) / 100) * size;

/** CSS's ending shape: radii along x and y for a size keyword or a circle's radius. */
const radialRadii = (
	gradient: CanvasRadialGradient,
	x: number,
	y: number,
	width: number,
	height: number,
): readonly [number, number] => {
	if (typeof gradient.size === "number") return [gradient.size, gradient.size];
	const sides = [x, width - x, y, height - y].map(Math.abs) as [number, number, number, number];
	const corners = [
		[x, y],
		[width - x, y],
		[x, height - y],
		[width - x, height - y],
	].map(([dx, dy]) => [Math.abs(dx!), Math.abs(dy!)] as const);
	const closest = gradient.size.startsWith("closest");
	const pick = closest ? Math.min : Math.max;
	if (gradient.shape === "circle") {
		const radius = gradient.size.endsWith("side")
			? pick(...sides)
			: pick(...corners.map(([dx, dy]) => Math.hypot(dx, dy)));
		return [radius, radius];
	}
	const rx = pick(sides[0], sides[1]);
	const ry = pick(sides[2], sides[3]);
	if (gradient.size.endsWith("side")) return [rx, ry];
	// A corner keyword keeps the side keyword's aspect ratio and passes through that corner.
	const ratio = rx === 0 ? 1 : ry / rx;
	const [dx, dy] = corners.reduce((best, corner) =>
		pick(Math.hypot(...corner), Math.hypot(...best)) === Math.hypot(...corner) ? corner : best,
	);
	const along = Math.sqrt(dx * dx + (ratio === 0 ? 0 : (dy * dy) / (ratio * ratio)));
	return [along, along * ratio];
};

const boxFill = (style: CanvasPaintStyle): ShapeConfig => {
	const background = style.background;
	if (background === undefined) return {};
	if (typeof background === "string") return { fill: background };
	const box = paddingBox(style);
	if (background.kind === "linear") {
		const angle = (background.angle * Math.PI) / 180;
		const length = Math.abs(box.width * Math.sin(angle)) + Math.abs(box.height * Math.cos(angle));
		const centerX = box.x + box.width / 2;
		const centerY = box.y + box.height / 2;
		const dx = (Math.sin(angle) * length) / 2;
		const dy = (-Math.cos(angle) * length) / 2;
		return {
			fillLinearGradientStartPoint: point(centerX - dx, centerY - dy),
			fillLinearGradientEndPoint: point(centerX + dx, centerY + dy),
			fillLinearGradientColorStops: flatStops(background.stops),
		};
	}
	if (background.kind === "radial") {
		const x = along(background.center[0], box.width);
		const y = along(background.center[1], box.height);
		const [rx, ry] = radialRadii(background, x, y, box.width, box.height);
		const center = point(box.x + x, box.y + y);
		return {
			fillRadialGradientStartPoint: center,
			fillRadialGradientEndPoint: center,
			fillRadialGradientStartRadius: 0,
			fillRadialGradientEndRadius: snap(rx),
			fillRadialGradientScale: { x: 1, y: rx === 0 ? 1 : snap(ry / rx) },
			fillRadialGradientColorStops: flatStops(background.stops),
		};
	}
	return fail("conic gradients have no Konva fill");
};

/** Dashes 3 × the width with gaps as long; dots round, a width apart (the format's patterns). */
const borderPattern = (style: CanvasPaintStyle): ShapeConfig => {
	const width = style.borderWidth ?? 0;
	if (style.borderStyle === "dashed") return { dash: [3 * width, 3 * width] };
	if (style.borderStyle === "dotted") return { dash: [0, 2 * width], lineCap: "round" };
	return {};
};

const BOX_KEYS = ["background", "shadows"] as const;
const TEXT_KEYS = [
	"color",
	"fontSize",
	"fontWeight",
	"fontStyle",
	"fontFamily",
	"lineHeight",
	"letterSpacing",
	"textAlign",
	"textDecoration",
	"textShadows",
	"whiteSpace",
	"textOverflow",
	"maxLines",
] as const;
const PATH_KEYS = ["fill", "stroke", "strokeWidth", "lineCap", "lineJoin"] as const;

const has = (style: CanvasPaintStyle, keys: readonly (keyof CanvasPaintStyle)[]) =>
	keys.some((key) => style[key] !== undefined);

/** Pixels from a `{ em }` / `{ px }` value, which Konva needs against a known font size. */
const fontSizeFor = (style: CanvasPaintStyle, key: string): number =>
	style.fontSize ?? fail(`${key} relative to the font size needs fontSize on Konva`);

/** Konva's line height is a multiple of `fontSize`. */
const lineHeight = (style: CanvasPaintStyle): number | undefined => {
	const value = style.lineHeight;
	if (value === undefined || value === "normal") return undefined;
	if ("multiple" in value) return value.multiple;
	return value.px / fontSizeFor(style, "lineHeight in pixels");
};

const textConfig = (style: CanvasPaintStyle, size: ShapeConfig): TextConfig => {
	const out: Record<string, unknown> = { ...size };
	if (style.color !== undefined) out.fill = style.color;
	if (style.fontSize !== undefined) out.fontSize = style.fontSize;
	if (style.fontFamily !== undefined) out.fontFamily = style.fontFamily;
	if (style.fontStyle !== undefined || style.fontWeight !== undefined) {
		// Konva puts fontStyle first in the canvas font: "italic 700 normal 16px Family".
		const parts = [
			style.fontStyle === "italic" ? "italic" : undefined,
			style.fontWeight === undefined ? undefined : String(style.fontWeight),
		].filter((part) => part !== undefined);
		out.fontStyle = parts.length === 0 ? "normal" : parts.join(" ");
	}
	const multiple = lineHeight(style);
	if (multiple !== undefined) out.lineHeight = multiple;
	const spacing = style.letterSpacing;
	if (spacing !== undefined)
		out.letterSpacing =
			typeof spacing === "number" ? spacing : spacing.em * fontSizeFor(style, "letterSpacing");
	if (style.textAlign !== undefined) out.align = style.textAlign;
	if (style.textDecoration !== undefined)
		out.textDecoration = style.textDecoration === "none" ? "" : style.textDecoration;
	if (style.textShadows !== undefined) Object.assign(out, textShadow(style.textShadows[0]));
	// Konva keeps spaces and newlines as given and wraps at words; it never collapses.
	if (style.whiteSpace !== undefined) out.wrap = style.whiteSpace === "nowrap" ? "none" : "word";
	if (style.textOverflow !== undefined) out.ellipsis = style.textOverflow === "ellipsis";
	if (style.maxLines !== undefined) {
		if (style.layout?.height !== undefined)
			fail("maxLines sets the text node's height on Konva; it takes no height of its own");
		// Konva cuts lines that do not fit its height, and ends the last in "…".
		out.height = style.maxLines * (multiple ?? 1) * fontSizeFor(style, "maxLines");
		out.ellipsis = true;
	}
	return out as TextConfig;
};

/** One style's nodes, for the element's own paint or under a state. */
const paint = (style: CanvasPaintStyle): KonvaPaint => {
	const layout = style.layout ?? {};
	const size: Record<string, number> = {};
	for (const [key, value] of Object.entries(layout)) {
		if ((key === "width" || key === "height") && typeof value === "number") size[key] = value;
		else
			fail(
				`layout.${key} (${JSON.stringify(value)}) has no Konva prop: Konva places nodes by x / y; lay out with your own engine (style.layout is in Yoga terms) and pass the paint alone`,
			);
	}
	const shared: Record<string, unknown> = {};
	if (style.opacity !== undefined) shared.opacity = style.opacity;
	if (style.visibility !== undefined) shared.visible = style.visibility === "visible";
	const out: { box?: RectConfig; border?: RectConfig; text?: TextConfig; path?: ShapeConfig } = {};
	if (has(style, BOX_KEYS)) {
		const box: Record<string, unknown> = {
			...size,
			...shared,
			...boxFill(style),
			...boxShadow(style.shadows?.[0]),
		};
		if (style.radius !== undefined) box.cornerRadius = [...style.radius];
		out.box = box as RectConfig;
	}
	const width = style.borderWidth ?? 0;
	if (width > 0) {
		// Inside the box, as CSS draws it: the stroke's outer edge on the box's edge.
		const box = boxSize(style, "a border (Konva strokes across a rect's edge)");
		const half = width / 2;
		const border: Record<string, unknown> = {
			...shared,
			width: box.width - width,
			height: box.height - width,
			offsetX: -half,
			offsetY: -half,
			// CSS's border colour defaults to the element's colour (currentColor), then black.
			stroke: style.borderColor ?? style.color ?? "black",
			strokeWidth: width,
			...borderPattern(style),
		};
		if (style.radius !== undefined)
			border.cornerRadius = style.radius.map((radius) => Math.max(0, radius - half));
		out.border = border as RectConfig;
	}
	if (has(style, TEXT_KEYS)) out.text = textConfig(style, { ...size, ...shared });
	if (has(style, PATH_KEYS)) {
		const path: Record<string, unknown> = { ...size, ...shared };
		for (const key of PATH_KEYS) if (style[key] !== undefined) path[key] = style[key];
		out.path = path as ShapeConfig;
	}
	return out;
};

/**
 * Gives `own` an `undefined` for every attribute one of the other sets has
 * and it lacks, so `setAttrs(own)` alone moves a node into its state from
 * any other.
 */
const resetting = (own: KonvaPaint, others: ReadonlyArray<KonvaPaint | undefined>): KonvaPaint => {
	const out: Record<string, Record<string, unknown>> = {};
	for (const part of ["box", "border", "text", "path"] as const) {
		const attrs = own[part] as Record<string, unknown> | undefined;
		const touched = others.flatMap((other) => Object.keys(other?.[part] ?? {}));
		if (attrs === undefined && touched.length === 0) continue;
		const merged: Record<string, unknown> = { ...attrs };
		for (const key of touched) if (!(key in merged)) merged[key] = undefined;
		out[part] = merged;
	}
	return out as KonvaPaint;
};

export const konva: CanvasAdapter<KonvaNative> = defineCanvasAdapter<KonvaNative>({
	id: "konva",
	capabilities: {
		schema: "yumcss.canvas-adapter-capabilities/1",
		format: CANVAS_PAINT_FORMAT,
		features: {
			background: "exact",
			// Gradients are in node pixels: they need the box size in the style.
			"linear-gradient": "partial",
			"radial-gradient": "partial",
			"conic-gradient": "unsupported",
			border: "exact",
			"border-pattern": "exact",
			radius: "exact",
			// One shadow per node; shadow colours in a form Konva parses.
			shadow: "partial",
			"shadow-list": "unsupported",
			"shadow-spread": "unsupported",
			"inset-shadow": "unsupported",
			outline: "unsupported",
			// Per node: a box and its text fade each on their own, not as one group.
			opacity: "partial",
			visibility: "exact",
			// Konva's zIndex is a position among siblings, set on the node, not a paint order value.
			"z-index": "unsupported",
			text: "exact",
			"letter-spacing": "exact",
			"text-transform": "unsupported",
			"text-decoration": "exact",
			"text-decoration-color": "unsupported",
			"text-shadow": "partial",
			"text-shadow-list": "unsupported",
			// Wrapping only: Konva never collapses spaces and newlines (pre-wrap).
			"text-wrap": "partial",
			"text-overflow": "exact",
			path: "exact",
			"object-fit": "unsupported",
			// width and height in pixels only: Konva has no layout engine.
			layout: "partial",
			// As attribute sets for pointer events: Konva has no states.
			states: "partial",
		},
	},
	toNative: (style) => {
		const { hover, active, ...own } = style;
		const base = paint(own);
		if (hover === undefined && active === undefined) return base;
		const hovered = hover === undefined ? undefined : paint({ ...own, ...hover });
		const pressed = active === undefined ? undefined : paint({ ...own, ...hover, ...active });
		const native: { -readonly [K in keyof KonvaNative]: KonvaNative[K] } = {
			...resetting(base, [hovered, pressed]),
		};
		if (hovered !== undefined) native.hover = resetting(hovered, [base, pressed]);
		if (pressed !== undefined) native.active = resetting(pressed, [base, hovered]);
		return native;
	},
});
