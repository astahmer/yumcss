import { CSS_LENGTH, CSS_NUMERIC_WITH_UNIT, parseCssLength, splitCssValue } from "./conversion.ts";
import {
	createObjectBackend,
	type ObjectBackend,
	type ObjectBackendOptions,
} from "./object-engine.ts";
import { createObjectStates } from "./object-states.ts";
import type { StyleBackendFactory } from "./registry.ts";
import { StyleBackendId } from "./types.ts";
import { STYLE_BACKEND_SCHEMA, type BackendCapabilityContract } from "./types.ts";

/*
 * Lowering for effect-ui-canvas (`@neolectron/effect-ui-canvas`): Yoga
 * layout + Canvas 2D paint, with a CLOSED style schema. So this backend is an
 * allow-list: every IR property below has a declared conversion, and any other
 * property throws. RN/OpenTUI deny-list because their style props are open;
 * a canvas style prop the host does not know is a dead style.
 *
 * Shorthands are parsed here, value by value: `border` / `outline` into their
 * width, style and colour; `box-shadow` / `text-shadow` lists into shadow
 * objects; `linear-`, `radial-` and `conic-gradient()` into gradient objects;
 * `object-position` and a gradient's `at` into `[x, y]`.
 *
 * Unit policy (automatic, like React Native): canvas lengths are CSS pixels,
 * so `px` → number 1:1, `rem` × 16, unitless → pixels; `%` and `auto` stay
 * strings only where effect-ui-canvas's `Length` accepts them. Two follow CSS
 * instead: a unitless `lineHeight` multiplies the font size (px/rem become
 * `"Npx"`), and an `em` `letterSpacing` stays a fraction of it.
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
	strokeLinecap: new Set(["butt", "round", "square"]),
	strokeLinejoin: new Set(["miter", "round", "bevel"]),
};
/** IR property → canvas property, where the names differ. */
const RENAMED: Readonly<Record<string, string>> = {
	backgroundColor: "background",
	strokeLinecap: "lineCap",
	strokeLinejoin: "lineJoin",
	objectFit: "fit",
};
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
	"gap",
	"rowGap",
	"columnGap",
	"paddingTop",
	"paddingRight",
	"paddingBottom",
	"paddingLeft",
	"paddingInline",
	"paddingBlock",
	"borderWidth",
	"fontSize",
	"strokeWidth",
	"outlineWidth",
	"outlineOffset",
]);
/** One corner: one pixel radius (`effect-ui-canvas` corners are circular). */
const CORNERS = new Set([
	"borderTopLeftRadius",
	"borderTopRightRadius",
	"borderBottomRightRadius",
	"borderBottomLeftRadius",
]);
/** A margin side or logical pair: pixels or `"auto"` (effect-ui-canvas `MarginSide`). */
const MARGIN_SIDES = new Set([
	"marginTop",
	"marginRight",
	"marginBottom",
	"marginLeft",
	"marginInline",
	"marginBlock",
]);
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

/** effect-ui-canvas `StatePaint`: what `hover` / `active` may change (paint only). */
const STATE_PAINT: ReadonlySet<string> = new Set([
	"background",
	"borderColor",
	"borderRadius",
	"opacity",
	"color",
	"fill",
	"stroke",
	"boxShadow",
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
 * `line-height` as effect-ui-canvas takes it, CSS-faithful: a unitless number
 * multiplies the font size; `em` and `%` are the same multiple (the element's
 * own font size: canvas text does not inherit); px/rem become a `"Npx"` string.
 */
const toLineHeight = (value: string): number | string => {
	if (value === "normal") return value;
	const match = CSS_NUMERIC_WITH_UNIT.exec(value) ?? CSS_LENGTH.exec(value);
	const unit = match?.[2]?.toLowerCase();
	const amount = Number(match?.[1]);
	if (match === null || amount < 0) return refuse("lineHeight", value);
	if (unit === undefined) return amount;
	if (unit === "em") return amount;
	if (unit === "%") return amount / 100;
	return `${toPixels("lineHeight", value)}px`;
};

/** `letter-spacing`: px/rem → pixels, `em` stays a fraction of the font size, `normal` is 0. */
const toLetterSpacing = (value: string): number | string => {
	if (value === "normal") return 0;
	const match = CSS_NUMERIC_WITH_UNIT.exec(value);
	if (match?.[2]?.toLowerCase() === "em") return `${Number(match[1])}em`;
	return toPixels("letterSpacing", value);
};

/** `z-index`: an integer; `auto` has no canvas meaning (every canvas element stacks its own children). */
const toZIndex = (value: string): number => {
	if (!/^[+-]?\d+$/.test(value))
		return refuse("zIndex", value, "is not an integer; canvas zIndex orders siblings by integers");
	return Number(value);
};

/** One side or a logical pair: one value (a CSS pair's two differing values cannot be one canvas prop). */
const toSide = (prop: string, value: string, auto: boolean): number | string => {
	const parts = splitCssValue(value);
	if (parts.length === 2 && parts[0] === parts[1]) return toSide(prop, parts[0]!, auto);
	if (parts.length !== 1)
		return refuse(prop, value, "needs one value: canvas pads both sides of an axis alike");
	if (auto && value === "auto") return value;
	return toPixels(prop, value);
};

const toLength = (prop: string, value: string): number | string => {
	if (value === "auto") return value;
	const match = CSS_NUMERIC_WITH_UNIT.exec(value);
	if (match?.[2] === "%") return `${Number(match[1])}%`;
	return toPixels(prop, value);
};

/** `padding` / `margin`: a number, `[vertical, horizontal]` or `[top, right, bottom, left]`. */
const toSpacing = (prop: string, value: string): number | readonly number[] => {
	const sides = splitCssValue(value).map((part) => toPixels(prop, part));
	if (sides.length === 1) return sides[0]!;
	if (sides.length === 2) return sides;
	if (sides.length === 3) return [sides[0]!, sides[1]!, sides[2]!, sides[1]!];
	if (sides.length === 4) return sides;
	return refuse(prop, value);
};

/** One circular corner in pixels: elliptical (`/`) and `%` radii depend on the box, which canvas corners don't. */
const toCorner = (prop: string, value: string, part: string): number => {
	if (part.includes("/") || CSS_NUMERIC_WITH_UNIT.exec(part)?.[2] === "%")
		refuse(prop, value, "is not a pixel radius");
	return toPixels(prop, part);
};

/** 1 to 4 radii in CSS order, as effect-ui-canvas `Radius` takes them; equal ones collapse to one. */
const toRadius = (value: string): number | readonly number[] => {
	if (value.includes("/")) return refuse("borderRadius", value, "is not a pixel radius");
	const radii = splitCssValue(value).map((part) => toCorner("borderRadius", value, part));
	if (radii.length === 0 || radii.length > 4) return refuse("borderRadius", value);
	return radii.every((radius) => radius === radii[0]) ? radii[0]! : radii;
};

const isLength = (part: string) => CSS_LENGTH.test(part) || CSS_NUMERIC_WITH_UNIT.test(part);

/**
 * `border` / `outline: <width> <style> <color>` → `{prefix}Width`,
 * `{prefix}Style`, `{prefix}Color`. Canvas strokes solid, dashed or dotted
 * lines; `solid` is its default, so it emits no style prop (a state may then
 * carry the colour alone). An outline needs its style: CSS draws none
 * without one.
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
			if (part !== "solid") out[`${prop}Style`] = part;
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
 * as effect-ui-canvas's `objectPosition` and gradient `at` take it. Edge
 * offsets (`right 10px top 5px`) have no canvas form.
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
 * Colour stops → `[offset, color]` at 0..1, positions resolved as CSS does:
 * the first defaults to 0, the last to 1, ones between spread evenly between
 * their neighbours, and none goes back before the one before it.
 * `toOffset` reads a position (`%`, or an angle for conic gradients).
 */
const toStops = (
	value: string,
	items: readonly string[],
	toOffset: (part: string) => number | undefined,
): ReadonlyArray<readonly [number, string]> => {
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
	return parsed.map((stop, index) => [at[index]!, stop.color] as const);
};

const percent = (part: string): number | undefined => {
	const match = CSS_NUMERIC_WITH_UNIT.exec(part);
	return match?.[2] === "%" ? Number(match[1]) / 100 : undefined;
};

/** `linear-gradient(...)` → `{ angle, stops }`. */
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
	return { angle, stops: toStops(value, items, percent) };
};

const RADIAL_SIZES = new Set([
	"closest-side",
	"closest-corner",
	"farthest-side",
	"farthest-corner",
]);

/** `radial-gradient([shape || size] [at <position>], stops)` → `{ type: "radial", ... }`. */
const toRadial = (value: string, items: string[]): Record<string, unknown> => {
	const out: Record<string, unknown> = { type: "radial" };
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
		for (const part of shape) {
			if (part === "circle" || part === "ellipse") out.shape = part;
			else if (RADIAL_SIZES.has(part)) out.size = part;
			else if (isLength(part) && percent(part) === undefined)
				radii.push(toPixels("background", part));
			else
				refuse(
					"background",
					value,
					`has "${part}"; canvas radial gradients take a shape, a size keyword or one radius`,
				);
		}
		if (
			radii.length > 1 ||
			(radii.length === 1 && (out.shape === "ellipse" || out.size !== undefined))
		)
			refuse(
				"background",
				value,
				"gives an ellipse radii; canvas takes a circle's radius or a size keyword",
			);
		if (radii.length === 1) {
			out.shape = "circle";
			out.size = radii[0];
		}
		if (at >= 0) out.at = toPosition("background", value, head.slice(at + 1));
	}
	out.stops = toStops(value, items, percent);
	return out;
};

/** `conic-gradient([from <angle>] [at <position>], stops)` → `{ type: "conic", ... }`; stops in `%` or angles. */
const toConic = (value: string, items: string[]): Record<string, unknown> => {
	const out: Record<string, unknown> = { type: "conic" };
	const head = splitCssValue(items[0]!);
	if (head[0] === "from" || head[0] === "at") {
		items.shift();
		const at = head.indexOf("at");
		if (head[0] === "from") {
			if (head.length < 2 || (at >= 0 && at !== 2)) refuse("background", value);
			out.from = toDegrees("background", value, head[1]!);
		}
		if (at >= 0) out.at = toPosition("background", value, head.slice(at + 1));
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

/** A CSS gradient → an effect-ui-canvas gradient: linear, radial or conic, not repeating. */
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
		const shadow: Record<string, unknown> = { offsetX: lengths[0], offsetY: lengths[1] };
		if (lengths[2] !== undefined) shadow.blur = lengths[2];
		if (lengths[3] !== undefined) shadow.spread = lengths[3];
		shadow.color = color;
		if (inset) shadow.inset = true;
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

const convert = (prop: string, value: string): Record<string, unknown> => {
	const target = RENAMED[prop] ?? prop;
	if (prop === "display") {
		// Every effect-ui-canvas box is a Yoga flex container; `none` takes it out.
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
	if (prop === "borderRadius") return { borderRadius: toRadius(value) };
	if (CORNERS.has(prop)) return { [prop]: toCorner(prop, value, value) };
	if (prop === "boxShadow" || prop === "textShadow") return { [prop]: toShadows(prop, value) };
	if (prop === "textDecoration") return toDecoration(value);
	if (prop === "textDecorationLine") return { textDecoration: toDecorationLine(value) };
	if (prop === "textDecorationStyle") {
		if (value === "solid") return {};
		return refuse(prop, value, "is not solid; canvas decorations are solid lines");
	}
	if (prop === "aspectRatio") return { aspectRatio: toAspectRatio(value) };
	if (prop === "objectPosition")
		return { objectPosition: toPosition(prop, value, splitCssValue(value)) };
	if (prop === "padding" || prop === "margin") return { [prop]: toSpacing(prop, value) };
	if (prop === "textOverflow") {
		// `$text.truncate` = nowrap + hidden + ellipsis. effect-ui-canvas ends a
		// cut line in `…` only through `maxLines`, so one line is the equivalent.
		if (value === "ellipsis") return { maxLines: 1 };
		if (value === "clip") return {};
		return refuse(prop, value);
	}
	if (prop === "fontWeight") {
		if (value === "normal" || value === "bold") return { fontWeight: value };
		if (/^\d+$/.test(value)) return { fontWeight: Number(value) };
		return refuse(prop, value);
	}
	if (prop === "lineHeight") return { lineHeight: toLineHeight(value) };
	if (prop === "letterSpacing") return { letterSpacing: toLetterSpacing(value) };
	if (prop === "zIndex") return { zIndex: toZIndex(value) };
	if (MARGIN_SIDES.has(prop)) return { [prop]: toSide(prop, value, true) };
	if (prop === "paddingInline" || prop === "paddingBlock")
		return { [prop]: toSide(prop, value, false) };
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
	throw new Error(`yumcss/canvas: property "${prop}" has no effect-ui-canvas representation`);
};

export interface CanvasBackendOptions extends Omit<
	ObjectBackendOptions,
	| "name"
	| "capabilities"
	| "convert"
	| "states"
	| "unsupportedProperties"
	| "unsupportedPropertyLabel"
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
	});
}

export const CANVAS_BACKEND: StyleBackendFactory<CanvasBackendOptions, Record<string, unknown>> = {
	schema: STYLE_BACKEND_SCHEMA,
	id: StyleBackendId.Canvas,
	capabilities: CANVAS_BACKEND_CAPABILITIES,
	create: createCanvasBackend,
};
