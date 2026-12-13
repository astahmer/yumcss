import { CSS_LENGTH, CSS_NUMERIC_WITH_UNIT, parseCssLength, splitCssValue } from "./conversion.ts";
import {
	createObjectBackend,
	type ObjectBackend,
	type ObjectBackendOptions,
} from "./object-engine.ts";
import { createObjectStates } from "./object-states.ts";
import type { TargetStyle } from "./object-engine.ts";
import type { StyleBackendFactory } from "./registry.ts";
import { StyleBackendId } from "./types.ts";
import { STYLE_BACKEND_SCHEMA, type BackendCapabilityContract } from "./types.ts";

/*
 * Lowering to the canvas paint format (canvas-paint.ts, plans/062): CSS
 * resolved into pixels, colour tokens, gradient / shadow objects and Yoga
 * layout, for any canvas renderer to read through its adapter. The format is
 * CLOSED, so this backend is an allow-list: every IR property below has a
 * declared conversion, and any other property throws. RN/OpenTUI deny-list
 * because their style props are open; a canvas prop no renderer reads is a
 * dead style.
 *
 * Shorthands are parsed here, value by value, into longhands: `border` /
 * `outline` into width, style and colour; `padding`, `margin`, `gap` into
 * sides and axes; `border-radius` into corners (assembled into `radius` by
 * `finish`); `box-shadow` / `text-shadow` lists into shadow objects;
 * `linear-`, `radial-` and `conic-gradient()` into gradient objects with
 * CSS's defaults filled in.
 *
 * Unit policy (automatic, like React Native): canvas lengths are CSS pixels,
 * so `px` → number 1:1, `rem` × 16, unitless → pixels; `%` and `auto` stay
 * strings only in `layout`, where Yoga takes them. `line-height` and an `em`
 * `letter-spacing` stay tagged multiples of the font size, as CSS computes
 * them against the element's final `font-size`.
 */

const ENUMS: Readonly<Record<string, ReadonlySet<string>>> = {
	flexDirection: new Set(["row", "column", "row-reverse", "column-reverse"]),
	flexWrap: new Set(["nowrap", "wrap"]),
	alignItems: new Set(["auto", "flex-start", "center", "flex-end", "stretch", "baseline"]),
	alignSelf: new Set(["auto", "flex-start", "center", "flex-end", "stretch", "baseline"]),
	alignContent: new Set([
		"flex-start",
		"center",
		"flex-end",
		"stretch",
		"space-between",
		"space-around",
		"space-evenly",
	]),
	boxSizing: new Set(["border-box", "content-box"]),
	direction: new Set(["ltr", "rtl"]),
	visibility: new Set(["visible", "hidden"]),
	fontStyle: new Set(["normal", "italic"]),
	textTransform: new Set(["none", "uppercase", "lowercase", "capitalize"]),
	borderStyle: new Set(["solid", "dashed", "dotted"]),
	outlineStyle: new Set(["solid", "dashed", "dotted"]),
	objectFit: new Set(["contain", "cover", "fill"]),
	justifyContent: new Set([
		"flex-start",
		"center",
		"flex-end",
		"space-between",
		"space-around",
		"space-evenly",
	]),
	position: new Set(["relative", "absolute"]),
	overflow: new Set(["visible", "hidden", "scroll"]),
	textAlign: new Set(["left", "center", "right"]),
	whiteSpace: new Set(["normal", "nowrap", "pre-wrap"]),
	textOverflow: new Set(["clip", "ellipsis"]),
	strokeLinecap: new Set(["butt", "round", "square"]),
	strokeLinejoin: new Set(["miter", "round", "bevel"]),
};
/** IR property → format key, where the names differ. */
const RENAMED: Readonly<Record<string, string>> = {
	backgroundColor: "background",
	strokeLinecap: "lineCap",
	strokeLinejoin: "lineJoin",
};
/** Format keys that live in `layout` (Yoga's style). */
const LAYOUT: ReadonlySet<string> = new Set([
	"display",
	"position",
	"top",
	"right",
	"bottom",
	"left",
	"width",
	"height",
	"minWidth",
	"minHeight",
	"maxWidth",
	"maxHeight",
	"aspectRatio",
	"boxSizing",
	"direction",
	"flexDirection",
	"flexWrap",
	"flexGrow",
	"flexShrink",
	"flexBasis",
	"alignItems",
	"alignSelf",
	"alignContent",
	"justifyContent",
	"rowGap",
	"columnGap",
	"paddingTop",
	"paddingRight",
	"paddingBottom",
	"paddingLeft",
	"marginTop",
	"marginRight",
	"marginBottom",
	"marginLeft",
	"overflow",
]);
/** `Length`: pixels, `"N%"` or `"auto"`. */
const LENGTHS = new Set([
	"width",
	"height",
	"minWidth",
	"minHeight",
	"maxWidth",
	"maxHeight",
	"flexBasis",
]);
/** Plain pixel numbers. */
const PIXELS = new Set([
	"top",
	"right",
	"bottom",
	"left",
	"rowGap",
	"columnGap",
	"paddingTop",
	"paddingRight",
	"paddingBottom",
	"paddingLeft",
	"borderWidth",
	"fontSize",
	"strokeWidth",
	"outlineWidth",
	"outlineOffset",
]);
/** IR corner longhand → its slot in the `radius` being assembled. */
const CORNERS: Readonly<Record<string, number>> = {
	borderTopLeftRadius: 0,
	borderTopRightRadius: 1,
	borderBottomRightRadius: 2,
	borderBottomLeftRadius: 3,
};
const MARGIN_SIDES = new Set(["marginTop", "marginRight", "marginBottom", "marginLeft"]);
/** Logical pairs → the two physical sides they set alike. */
const PAIRS: Readonly<Record<string, readonly [string, string]>> = {
	paddingInline: ["paddingLeft", "paddingRight"],
	paddingBlock: ["paddingTop", "paddingBottom"],
	marginInline: ["marginLeft", "marginRight"],
	marginBlock: ["marginTop", "marginBottom"],
};
const NUMBERS = new Set(["flexGrow", "flexShrink", "opacity"]);
const COLORS = new Set([
	"color",
	"borderColor",
	"backgroundColor",
	"fill",
	"stroke",
	"outlineColor",
	"textDecorationColor",
]);
const STRINGS = new Set(["fontFamily"]);

/** What `hover` / `active` may change: paint only, so a state never moves or resizes anything. */
const STATE_PAINT: ReadonlySet<string> = new Set([
	"background",
	"borderColor",
	"radius",
	"opacity",
	"color",
	"fill",
	"stroke",
	"shadows",
	"outlineColor",
]);
const STATES = createObjectStates("canvas", {
	hover: { key: "hover", properties: STATE_PAINT },
	active: { key: "active", properties: STATE_PAINT },
});

const CANVAS_BACKEND_CAPABILITIES: BackendCapabilityContract = {
	schema: "yumcss.style-backend-capabilities/1",
	artifact: "style-object",
	unsupported: "throw",
	features: {
		declarations: "partial",
		conditions: "partial",
		"dynamic-values": "unsupported",
		"runtime-conditions": "partial",
		"unit-conversion": "exact",
		serialization: "partial",
		"stable-identity": "exact",
		ssr: "unsupported",
	},
};

const refuse = (prop: string, value: string, why = "is not representable"): never => {
	throw new Error(`yumcss/canvas: property "${prop}" value "${value}" ${why}`);
};

const toPixels = (prop: string, part: string): number => {
	const pixels = parseCssLength(part);
	if (pixels !== undefined) return pixels;
	const unit = CSS_NUMERIC_WITH_UNIT.exec(part)?.[2];
	return refuse(
		prop,
		part,
		unit === undefined ? "is not a length" : `uses "${unit}", which canvas pixels cannot express`,
	);
};

/**
 * `line-height`, CSS-faithful: a unitless number, `em` and `%` are a multiple
 * of the element's own font size (canvas text does not inherit); px/rem are
 * pixels.
 */
const toLineHeight = (value: string): unknown => {
	if (value === "normal") return value;
	const match = CSS_NUMERIC_WITH_UNIT.exec(value) ?? CSS_LENGTH.exec(value);
	const unit = match?.[2]?.toLowerCase();
	const amount = Number(match?.[1]);
	if (match === null || amount < 0) return refuse("lineHeight", value);
	if (unit === undefined || unit === "em") return { multiple: amount };
	if (unit === "%") return { multiple: amount / 100 };
	return { px: toPixels("lineHeight", value) };
};

/** `letter-spacing`: px/rem → pixels, `em` stays a fraction of the font size, `normal` is 0. */
const toLetterSpacing = (value: string): unknown => {
	if (value === "normal") return 0;
	const match = CSS_NUMERIC_WITH_UNIT.exec(value);
	if (match?.[2]?.toLowerCase() === "em") return { em: Number(match[1]) };
	return toPixels("letterSpacing", value);
};

/** `font-weight`: a number from 1 to 1000; `normal` is 400 and `bold` 700, as CSS computes them. */
const toFontWeight = (value: string): number => {
	if (value === "normal") return 400;
	if (value === "bold") return 700;
	const weight = /^\d+$/.test(value) ? Number(value) : NaN;
	if (!(weight >= 1 && weight <= 1000))
		return refuse("fontWeight", value, "is not normal, bold or a number from 1 to 1000");
	return weight;
};

/** `line-clamp`: a positive integer of lines. */
const toMaxLines = (prop: string, value: string): number => {
	if (!/^\d+$/.test(value) || Number(value) < 1)
		return refuse(prop, value, "is not a positive number of lines");
	return Number(value);
};

/** `z-index`: an integer; `auto` has no canvas meaning (paint order among siblings only). */
const toZIndex = (value: string): number => {
	if (!/^[+-]?\d+$/.test(value))
		return refuse("zIndex", value, "is not an integer; canvas zIndex orders siblings by integers");
	return Number(value);
};

/**
 * One side, or a logical pair spread to its two physical sides. A pair's two
 * values must match: which side is its start depends on the direction,
 * which the format leaves to layout.
 */
const toSide = (prop: string, value: string, auto: boolean): number | string => {
	const parts = splitCssValue(value);
	if (parts.length === 2 && parts[0] === parts[1]) return toSide(prop, parts[0]!, auto);
	if (parts.length !== 1)
		return refuse(prop, value, "needs one value: its start side depends on the direction");
	if (auto && value === "auto") return value;
	return toPixels(prop, value);
};

const toLength = (prop: string, value: string): number | string => {
	if (value === "auto") return value;
	const match = CSS_NUMERIC_WITH_UNIT.exec(value);
	if (match?.[2] === "%") return `${Number(match[1])}%`;
	return toPixels(prop, value);
};

/** `padding` / `margin` (1 to 4 values, CSS order) → the four `{prop}Top`… sides. */
const toSpacing = (prop: string, value: string): Record<string, unknown> => {
	const parts = splitCssValue(value);
	if (parts.length === 0 || parts.length > 4) return refuse(prop, value);
	const sides = parts.map((part) =>
		prop === "margin" && part === "auto" ? part : toPixels(prop, part),
	);
	const [top, right = top, bottom = top, left = right] = sides;
	return {
		[`${prop}Top`]: top,
		[`${prop}Right`]: right,
		[`${prop}Bottom`]: bottom,
		[`${prop}Left`]: left,
	};
};

/** `gap: <row> [<column>]` → `rowGap` + `columnGap`. */
const toGap = (value: string): Record<string, unknown> => {
	const parts = splitCssValue(value);
	if (parts.length === 0 || parts.length > 2) return refuse("gap", value);
	const row = toPixels("gap", parts[0]!);
	return { rowGap: row, columnGap: parts[1] === undefined ? row : toPixels("gap", parts[1]) };
};

/** One circular corner in pixels: elliptical (`/`) and `%` radii depend on the box. */
const toCorner = (prop: string, value: string, part: string): number => {
	if (part.includes("/") || CSS_NUMERIC_WITH_UNIT.exec(part)?.[2] === "%")
		refuse(prop, value, "is not a pixel radius");
	return toPixels(prop, part);
};

/** 1 to 4 radii in CSS order → all four corners, in `radius` order. */
const toRadius = (value: string): Record<number, number> => {
	if (value.includes("/")) return refuse("borderRadius", value, "is not a pixel radius");
	const radii = splitCssValue(value).map((part) => toCorner("borderRadius", value, part));
	if (radii.length === 0 || radii.length > 4) return refuse("borderRadius", value);
	const [topLeft, topRight = topLeft, bottomRight = topLeft, bottomLeft = topRight] = radii;
	return { 0: topLeft!, 1: topRight!, 2: bottomRight!, 3: bottomLeft! };
};

const isLength = (part: string) => CSS_LENGTH.test(part) || CSS_NUMERIC_WITH_UNIT.test(part);

/**
 * `border` / `outline: <width> <style> <color>` → `{prefix}Width`,
 * `{prefix}Style`, `{prefix}Color`, each only when given. Canvas strokes
 * solid, dashed or dotted lines; a border without a style is solid. An
 * outline needs its style: CSS draws none without one.
 */
const toLine = (prop: "border" | "outline", value: string): Record<string, unknown> => {
	const parts = splitCssValue(value);
	if (parts.length === 1 && parts[0] === "none") return { [`${prop}Width`]: 0 };
	const out: Record<string, unknown> = {};
	let styled = false;
	for (const part of parts) {
		if (part === "solid" || part === "dashed" || part === "dotted") {
			if (styled) refuse(prop, value);
			styled = true;
			out[`${prop}Style`] = part;
		} else if (isLength(part)) {
			if (out[`${prop}Width`] !== undefined) refuse(prop, value);
			out[`${prop}Width`] = toPixels(prop, part);
		} else if (/^(?:none|hidden|double|groove|ridge|inset|outset|auto)$/.test(part)) {
			refuse(prop, value, `uses style "${part}"; canvas strokes solid, dashed or dotted lines`);
		} else if (/^(?:thin|medium|thick)$/.test(part)) {
			refuse(prop, value, `uses keyword width "${part}"; give pixels`);
		} else {
			if (out[`${prop}Color`] !== undefined) refuse(prop, value);
			out[`${prop}Color`] = toColor(prop, part);
		}
	}
	if (prop === "outline" && !styled)
		refuse(prop, value, "has no style; CSS draws no outline without one");
	return out;
};

/** A comma list, ignoring commas inside parentheses (`rgb(0, 0, 0)`). */
const splitCommas = (value: string): string[] => {
	const items: string[] = [];
	let depth = 0;
	let start = 0;
	for (let index = 0; index < value.length; index++) {
		const character = value[index];
		if (character === "(") depth++;
		else if (character === ")") depth--;
		else if (character === "," && depth === 0) {
			items.push(value.slice(start, index).trim());
			start = index + 1;
		}
	}
	items.push(value.slice(start).trim());
	return items;
};

const SIDE_ANGLES: Readonly<Record<string, number>> = {
	"to top": 0,
	"to right": 90,
	"to bottom": 180,
	"to left": 270,
};

/** An angle in degrees: `deg`, `turn`, `rad` or `grad`. */
const toDegrees = (prop: string, value: string, part: string): number => {
	const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(deg|turn|rad|grad)$/.exec(part);
	if (match === null) return refuse(prop, value, `has "${part}" where an angle goes`);
	const amount = Number(match[1]);
	const unit = match[2];
	return unit === "turn"
		? amount * 360
		: unit === "rad"
			? (amount * 180) / Math.PI
			: unit === "grad"
				? amount * 0.9
				: amount;
};

type Position = number | `${number}%`;
const KEYWORD_X: Readonly<Record<string, Position>> = { left: "0%", center: "50%", right: "100%" };
const KEYWORD_Y: Readonly<Record<string, Position>> = { top: "0%", center: "50%", bottom: "100%" };

/**
 * A CSS `<position>` of one or two values (keywords, pixels, `%`) → `[x, y]`,
 * for `objectPosition` and a gradient's `center`. Edge offsets
 * (`right 10px top 5px`) have no canvas form.
 */
const toPosition = (
	prop: string,
	value: string,
	parts: readonly string[],
): readonly [Position, Position] => {
	const one = (
		part: string,
		keywords: Readonly<Record<string, Position>>,
	): Position | undefined => {
		if (Object.hasOwn(keywords, part)) return keywords[part];
		const match = CSS_NUMERIC_WITH_UNIT.exec(part);
		if (match?.[2] === "%") return `${Number(match[1])}%`;
		if (isLength(part)) return toPixels(prop, part);
		return undefined;
	};
	const bad = (): never =>
		refuse(prop, value, "is not a one- or two-value position canvas can place");
	if (parts.length === 1) {
		const part = parts[0]!;
		if (part === "top" || part === "bottom") return ["50%", KEYWORD_Y[part]!];
		return [one(part, KEYWORD_X) ?? bad(), "50%"];
	}
	if (parts.length !== 2) return bad();
	const [a, b] = parts as [string, string];
	// `top left`: a vertical keyword first, or a horizontal one second, swaps them.
	const swap = a === "top" || a === "bottom" || b === "left" || b === "right";
	const [x, y] = swap ? [b, a] : [a, b];
	return [one(x, KEYWORD_X) ?? bad(), one(y, KEYWORD_Y) ?? bad()];
};

/**
 * Colour stops → `{ offset, color }` at 0..1, positions resolved as CSS does:
 * the first defaults to 0, the last to 1, ones between spread evenly between
 * their neighbours, and none goes back before the one before it.
 * `toOffset` reads a position (`%`, or an angle for conic gradients).
 */
const toStops = (
	value: string,
	items: readonly string[],
	toOffset: (part: string) => number | undefined,
): ReadonlyArray<{ readonly offset: number; readonly color: string }> => {
	if (items.length < 2) refuse("background", value, "needs at least two color stops");
	const parsed = items.map((item) => {
		const parts = splitCssValue(item);
		if (parts.length === 1) return { color: toColor("background", parts[0]!), at: undefined };
		const at = parts.length === 2 ? toOffset(parts[1]!) : undefined;
		if (at === undefined)
			return refuse(
				"background",
				value,
				`has stop "${item}"; a canvas stop is a color and one position`,
			);
		return { color: toColor("background", parts[0]!), at };
	});
	const at: Array<number | undefined> = parsed.map((stop) => stop.at);
	at[0] ??= 0;
	at[at.length - 1] ??= 1;
	let last = at[0];
	for (let index = 1; index < at.length; index++)
		if (at[index] !== undefined) last = at[index] = Math.max(last, at[index]!);
	for (let index = 1; index < at.length; index++) {
		if (at[index] !== undefined) continue;
		let next = index;
		while (at[next] === undefined) next++;
		const from = at[index - 1]!;
		const step = (at[next]! - from) / (next - index + 1);
		for (let fill = index; fill < next; fill++) at[fill] = from + step * (fill - index + 1);
	}
	return parsed.map((stop, index) => ({ offset: at[index]!, color: stop.color }));
};

const percent = (part: string): number | undefined => {
	const match = CSS_NUMERIC_WITH_UNIT.exec(part);
	return match?.[2] === "%" ? Number(match[1]) / 100 : undefined;
};

/** `linear-gradient(...)` → `{ kind: "linear", angle, stops }`. */
const toLinear = (value: string, items: string[]): Record<string, unknown> => {
	let angle = 180;
	const head = items[0]!;
	if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(deg|turn|rad|grad)$/.test(head)) {
		angle = toDegrees("background", value, head);
		items.shift();
	} else if (head.startsWith("to ")) {
		const side = SIDE_ANGLES[head.replace(/\s+/g, " ")];
		if (side === undefined)
			refuse("background", value, `aims at "${head}", which depends on the box's aspect ratio`);
		angle = side!;
		items.shift();
	}
	return { kind: "linear", angle, stops: toStops(value, items, percent) };
};

const RADIAL_SIZES = new Set([
	"closest-side",
	"closest-corner",
	"farthest-side",
	"farthest-corner",
]);

/** `radial-gradient([shape || size] [at <position>], stops)` → `{ kind: "radial", ... }`, defaults filled in. */
const toRadial = (value: string, items: string[]): Record<string, unknown> => {
	const out: Record<string, unknown> = {
		kind: "radial",
		shape: "ellipse",
		size: "farthest-corner",
		center: ["50%", "50%"],
	};
	const head = splitCssValue(items[0]!);
	// A colour stop starts with its colour; a shape, a size or `at` never is one.
	const first = head[0]!;
	const describes =
		first === "at" ||
		first === "circle" ||
		first === "ellipse" ||
		RADIAL_SIZES.has(first) ||
		isLength(first);
	if (describes) {
		items.shift();
		const at = head.indexOf("at");
		const shape = at < 0 ? head : head.slice(0, at);
		const radii: number[] = [];
		let shaped = false;
		let sized = false;
		for (const part of shape) {
			if (part === "circle" || part === "ellipse") {
				out.shape = part;
				shaped = true;
			} else if (RADIAL_SIZES.has(part)) {
				out.size = part;
				sized = true;
			} else if (isLength(part) && percent(part) === undefined)
				radii.push(toPixels("background", part));
			else
				refuse(
					"background",
					value,
					`has "${part}"; canvas radial gradients take a shape, a size keyword or one radius`,
				);
		}
		if (radii.length > 1 || (radii.length === 1 && ((shaped && out.shape === "ellipse") || sized)))
			refuse(
				"background",
				value,
				"gives an ellipse radii; canvas takes a circle's radius or a size keyword",
			);
		if (radii.length === 1) {
			out.shape = "circle";
			out.size = radii[0];
		}
		if (at >= 0) out.center = toPosition("background", value, head.slice(at + 1));
	}
	out.stops = toStops(value, items, percent);
	return out;
};

/** `conic-gradient([from <angle>] [at <position>], stops)` → `{ kind: "conic", ... }`; stops in `%` or angles. */
const toConic = (value: string, items: string[]): Record<string, unknown> => {
	const out: Record<string, unknown> = { kind: "conic", from: 0, center: ["50%", "50%"] };
	const head = splitCssValue(items[0]!);
	if (head[0] === "from" || head[0] === "at") {
		items.shift();
		const at = head.indexOf("at");
		if (head[0] === "from") {
			if (head.length < 2 || (at >= 0 && at !== 2)) refuse("background", value);
			out.from = toDegrees("background", value, head[1]!);
		}
		if (at >= 0) out.center = toPosition("background", value, head.slice(at + 1));
	}
	out.stops = toStops(
		value,
		items,
		(part) =>
			percent(part) ??
			(/(deg|turn|rad|grad)$/.test(part) ? toDegrees("background", value, part) / 360 : undefined),
	);
	return out;
};

/** A CSS gradient → a format gradient: linear, radial or conic, not repeating. */
const toGradient = (value: string): Record<string, unknown> => {
	const match = /^(linear|radial|conic)-gradient\((.*)\)$/s.exec(value.trim());
	if (match === null)
		return refuse("background", value, "is not a color or a linear, radial or conic gradient");
	const items = splitCommas(match[2]!);
	const kind = match[1];
	return {
		background:
			kind === "linear"
				? toLinear(value, items)
				: kind === "radial"
					? toRadial(value, items)
					: toConic(value, items),
	};
};

/**
 * `box-shadow` / `text-shadow` lists → shadow objects, the first on top as
 * in CSS. Each needs its colour (canvas has no `currentColor`); a text
 * shadow takes no spread and no `inset`.
 */
const toShadows = (
	prop: "boxShadow" | "textShadow",
	value: string,
): ReadonlyArray<Record<string, unknown>> => {
	if (value.trim() === "none") return [];
	return splitCommas(value).map((item) => {
		const lengths: number[] = [];
		let color: string | undefined;
		/** How many lengths came before the colour: lengths go all before it or all after it. */
		let before = 0;
		let inset = false;
		for (const part of splitCssValue(item)) {
			if (part === "inset" && prop === "boxShadow" && !inset) inset = true;
			else if (isLength(part)) {
				if (color !== undefined && before > 0)
					refuse(prop, value, "splits its lengths around the colour");
				lengths.push(toPixels(prop, part));
			} else if (color === undefined) {
				color = toColor(prop, part);
				before = lengths.length;
			} else refuse(prop, value);
		}
		const most = prop === "boxShadow" ? 4 : 3;
		if (lengths.length < 2 || lengths.length > most)
			refuse(prop, value, `needs 2 to ${most} lengths per shadow`);
		if ((lengths[2] ?? 0) < 0) refuse(prop, value, "has a negative blur");
		if (color === undefined) refuse(prop, value, "has no colour; canvas has no currentColor");
		const shadow: Record<string, unknown> = {
			x: lengths[0],
			y: lengths[1],
			blur: lengths[2] ?? 0,
		};
		if (prop === "boxShadow") shadow.spread = lengths[3] ?? 0;
		shadow.color = color;
		if (prop === "boxShadow") shadow.inset = inset;
		return shadow;
	});
};

/** `text-decoration-line`: one line; canvas draws no overline and not two at once. */
const toDecorationLine = (value: string): string => {
	if (value === "none" || value === "underline" || value === "line-through") return value;
	return refuse("textDecorationLine", value, "is not one of none, underline, line-through");
};

/** `text-decoration: <line> [solid] [<color>]`. Canvas decorations are solid, of the font's thickness. */
const toDecoration = (value: string): Record<string, unknown> => {
	const out: Record<string, unknown> = {};
	for (const part of splitCssValue(value)) {
		if (part === "none" || part === "underline" || part === "line-through") {
			if (out.textDecoration !== undefined)
				refuse("textDecoration", value, "draws two lines; canvas draws one");
			out.textDecoration = part;
		} else if (part === "solid") continue;
		else if (/^(?:double|dotted|dashed|wavy|overline|blink)$/.test(part) || isLength(part))
			refuse(
				"textDecoration",
				value,
				`uses "${part}"; canvas decorations are one solid line of the font's thickness`,
			);
		else {
			if (out.textDecorationColor !== undefined) refuse("textDecoration", value);
			out.textDecorationColor = toColor("textDecoration", part);
		}
	}
	return out;
};

/** `aspect-ratio`: `<number>` or `<number> / <number>`; `auto` has no Yoga form. */
const toAspectRatio = (value: string): number => {
	const match = /^\s*((?:\d+(?:\.\d*)?|\.\d+))\s*(?:\/\s*((?:\d+(?:\.\d*)?|\.\d+)))?\s*$/.exec(
		value,
	);
	const ratio = match === null ? NaN : Number(match[1]) / Number(match[2] ?? 1);
	if (!Number.isFinite(ratio) || ratio <= 0)
		return refuse("aspectRatio", value, "is not a positive ratio");
	return ratio;
};

/** One color token: functional colors may contain spaces, so count top-level parts. */
const toColor = (prop: string, value: string): string => {
	if (
		splitCssValue(value).length !== 1 ||
		CSS_LENGTH.test(value) ||
		CSS_NUMERIC_WITH_UNIT.test(value) ||
		/gradient\(|url\(|var\(/.test(value)
	)
		refuse(prop, value, "is not a single color");
	return value;
};

/** One IR declaration → format keys, flat (`layout` keys are grouped by `convert`). */
const lower = (prop: string, value: string): Record<string, unknown> => {
	const target = RENAMED[prop] ?? prop;
	if (prop === "display") {
		// A canvas box is a flex container (Yoga); `none` takes it out.
		if (value === "flex" || value === "none") return { display: value };
		return refuse(prop, value, "is not flex or none; canvas boxes are flex containers");
	}
	if (prop === "background")
		return /gradient\(/.test(value) ? toGradient(value) : { background: toColor(prop, value) };
	if (prop === "backgroundImage") {
		if (value === "none") return refuse(prop, value, "clears nothing; set no background instead");
		return toGradient(value);
	}
	if (prop === "border" || prop === "outline") return toLine(prop, value);
	if (prop === "borderRadius") return { radius: toRadius(value) };
	if (Object.hasOwn(CORNERS, prop))
		return { radius: { [CORNERS[prop]!]: toCorner(prop, value, value) } };
	if (prop === "boxShadow") return { shadows: toShadows(prop, value) };
	if (prop === "textShadow") return { textShadows: toShadows(prop, value) };
	if (prop === "textDecoration") return toDecoration(value);
	if (prop === "textDecorationLine") return { textDecoration: toDecorationLine(value) };
	if (prop === "textDecorationStyle") {
		if (value === "solid") return {};
		return refuse(prop, value, "is not solid; canvas decorations are solid lines");
	}
	if (prop === "aspectRatio") return { aspectRatio: toAspectRatio(value) };
	if (prop === "objectPosition")
		return { objectPosition: toPosition(prop, value, splitCssValue(value)) };
	if (prop === "padding" || prop === "margin") return toSpacing(prop, value);
	if (prop === "gap") return toGap(value);
	if (Object.hasOwn(PAIRS, prop)) {
		const side = toSide(prop, value, prop.startsWith("margin"));
		const [first, second] = PAIRS[prop]!;
		return { [first]: side, [second]: side };
	}
	if (prop === "lineClamp" || prop === "WebkitLineClamp")
		return { maxLines: toMaxLines(prop, value) };
	if (prop === "fontWeight") return { fontWeight: toFontWeight(value) };
	if (prop === "lineHeight") return { lineHeight: toLineHeight(value) };
	if (prop === "letterSpacing") return { letterSpacing: toLetterSpacing(value) };
	if (prop === "zIndex") return { zIndex: toZIndex(value) };
	if (MARGIN_SIDES.has(prop)) return { [prop]: toSide(prop, value, true) };
	if (ENUMS[prop] !== undefined) {
		if (!ENUMS[prop]!.has(value)) return refuse(prop, value);
		return { [target]: value };
	}
	if (LENGTHS.has(prop)) return { [target]: toLength(prop, value) };
	if (PIXELS.has(prop)) return { [target]: toPixels(prop, value) };
	if (NUMBERS.has(prop)) {
		const match = CSS_LENGTH.exec(value);
		if (match === null || match[2] !== undefined) return refuse(prop, value, "must be unitless");
		return { [target]: Number(match[1]) };
	}
	if (COLORS.has(prop)) return { [target]: toColor(prop, value) };
	if (STRINGS.has(prop)) return { [target]: value };
	throw new Error(`yumcss/canvas: property "${prop}" has no canvas paint format representation`);
};

const convert = (prop: string, value: string): Record<string, unknown> => {
	const flat = lower(prop, value);
	let layout: Record<string, unknown> | undefined;
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(flat))
		if (LAYOUT.has(key)) (layout ??= {})[key] = item;
		else out[key] = item;
	if (layout !== undefined) out.layout = layout;
	return out;
};

type Corners = Readonly<Record<number, number>>;
const cornersOf = (radius: unknown): Corners | undefined =>
	radius === undefined ? undefined : Array.isArray(radius) ? { ...radius } : (radius as Corners);
const toRadii = (...layers: Array<Corners | undefined>): readonly number[] =>
	[0, 1, 2, 3].map((corner) => {
		for (const layer of layers) if (layer?.[corner] !== undefined) return layer[corner]!;
		return 0;
	});

/**
 * Assembles `radius` from the corners declared: an element's unset corners
 * are 0 (CSS's initial value); a state's unset ones are the element's (and,
 * for `active`, its `hover`'s), since a state paints over them.
 */
const finish = (style: TargetStyle): TargetStyle => {
	const base = cornersOf(style.radius);
	const hover = style.hover as TargetStyle | undefined;
	const hoverCorners = cornersOf(hover?.radius);
	const out: TargetStyle = { ...style };
	if (base !== undefined) out.radius = toRadii(base);
	if (hover?.radius !== undefined) out.hover = { ...hover, radius: toRadii(hoverCorners, base) };
	const active = style.active as TargetStyle | undefined;
	if (active?.radius !== undefined)
		out.active = { ...active, radius: toRadii(cornersOf(active.radius), hoverCorners, base) };
	return out;
};

/**
 * `layout`, the states and the corners being assembled into `radius` merge
 * key by key; every other format value (a gradient, `shadows`, a finished
 * `radius`, a tagged `lineHeight`) is one value and replaces.
 */
const NESTED: ReadonlySet<string> = new Set(["layout", "hover", "active", "radius"]);
const isRecord = (value: unknown): value is TargetStyle =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const combine = (target: TargetStyle, converted: TargetStyle): void => {
	for (const [key, value] of Object.entries(converted))
		target[key] =
			NESTED.has(key) && isRecord(value) && isRecord(target[key])
				? { ...target[key], ...value }
				: value;
};

export interface CanvasBackendOptions extends Omit<
	ObjectBackendOptions,
	| "name"
	| "capabilities"
	| "convert"
	| "states"
	| "unsupportedProperties"
	| "unsupportedPropertyLabel"
	| "combine"
	| "finish"
> {
	readonly name?: string;
}

export function createCanvasBackend(options: CanvasBackendOptions = {}): ObjectBackend {
	for (const name of STATES.names)
		if (options.conditions !== undefined && Object.hasOwn(options.conditions, name))
			throw new Error(
				`yumcss/canvas: condition "_${name}" is a native paint state here and takes no resolver`,
			);
	return createObjectBackend({
		...options,
		name: options.name ?? "canvas",
		capabilities: CANVAS_BACKEND_CAPABILITIES,
		states: STATES,
		convert,
		combine,
		finish,
	});
}

export const CANVAS_BACKEND: StyleBackendFactory<CanvasBackendOptions, Record<string, unknown>> = {
	schema: STYLE_BACKEND_SCHEMA,
	id: StyleBackendId.Canvas,
	capabilities: CANVAS_BACKEND_CAPABILITIES,
	create: createCanvasBackend,
};
