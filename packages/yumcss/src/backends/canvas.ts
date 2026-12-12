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
const COLORS = new Set(["color", "borderColor", "backgroundColor", "fill", "stroke"]);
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

/** One radius: canvas corners are uniform, so a list must repeat one value. */
const toRadius = (value: string): number => {
	const radii = splitCssValue(value).map((part) => {
		if (part.includes("/") || CSS_NUMERIC_WITH_UNIT.exec(part)?.[2] === "%")
			refuse("borderRadius", value, "is not a pixel radius");
		return toPixels("borderRadius", part);
	});
	if (radii.length === 0 || radii.some((radius) => radius !== radii[0]))
		return refuse("borderRadius", value, "needs one radius: canvas corners are uniform");
	return radii[0]!;
};

/** `border: <width> solid <color>` → `borderWidth` + `borderColor`. Canvas strokes are solid. */
const toBorder = (value: string): Record<string, unknown> => {
	const parts = splitCssValue(value);
	if (parts.length === 1 && parts[0] === "none") return { borderWidth: 0 };
	const out: Record<string, unknown> = {};
	for (const part of parts) {
		if (part === "solid") continue;
		if (CSS_LENGTH.test(part) || CSS_NUMERIC_WITH_UNIT.test(part)) {
			if (out.borderWidth !== undefined) refuse("border", value);
			out.borderWidth = toPixels("border", part);
		} else if (/^(?:none|hidden|dotted|dashed|double|groove|ridge|inset|outset)$/.test(part)) {
			refuse("border", value, `uses style "${part}"; canvas borders are solid`);
		} else if (/^(?:thin|medium|thick)$/.test(part)) {
			refuse("border", value, `uses keyword width "${part}"; give pixels`);
		} else {
			if (out.borderColor !== undefined) refuse("border", value);
			out.borderColor = part;
		}
	}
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

/** `linear-gradient(...)` → effect-ui-canvas `{ angle, stops }`. */
const toGradient = (value: string): Record<string, unknown> => {
	const match = /^linear-gradient\((.*)\)$/s.exec(value.trim());
	if (match === null) return refuse("background", value, "is not a color or a linear-gradient()");
	const items = splitCommas(match[1]!);
	let angle = 180;
	const head = items[0]!;
	const angleMatch = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(deg|turn)$/.exec(head);
	if (angleMatch !== null) {
		angle = Number(angleMatch[1]) * (angleMatch[2] === "turn" ? 360 : 1);
		items.shift();
	} else if (head.startsWith("to ")) {
		const side = SIDE_ANGLES[head.replace(/\s+/g, " ")];
		if (side === undefined)
			refuse("background", value, `aims at "${head}", which depends on the box's aspect ratio`);
		angle = side!;
		items.shift();
	}
	if (items.length < 2) refuse("background", value, "needs at least two color stops");
	const stops = items.map((item, index): readonly [number, string] => {
		const parts = splitCssValue(item);
		if (parts.length === 1) return [index / (items.length - 1), parts[0]!];
		const position = parts.length === 2 ? CSS_NUMERIC_WITH_UNIT.exec(parts[1]!) : null;
		if (position?.[2] !== "%")
			return refuse("background", value, `has stop "${item}"; canvas stops are a color and a %`);
		return [Number(position[1]) / 100, parts[0]!];
	});
	return { background: { angle, stops } };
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
		// Every effect-ui-canvas box is a Yoga flex container: `flex` is the
		// target's only display model, so it lowers to nothing, exactly.
		if (value === "flex") return {};
		return refuse(prop, value, "is not flex; canvas boxes are always flex containers");
	}
	if (prop === "background")
		return /gradient\(/.test(value) ? toGradient(value) : { background: toColor(prop, value) };
	if (prop === "border") return toBorder(value);
	if (prop === "borderRadius") return { borderRadius: toRadius(value) };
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
