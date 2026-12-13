/**
 * Canvas backend + `yumcss/canvas` surface: CSS lowered to the canvas paint
 * format (plans/062). Pins:
 *
 * - unit policy (automatic): px → pixel numbers 1:1, rem × 16, unitless →
 *   pixels; `%` / `auto` stay strings only in `layout` lengths;
 * - shape policy: shorthands become longhands (padding / margin / gap to
 *   sides and axes, logical pairs to both sides, radii to the four corners of
 *   `radius`), layout keys go to `layout`, line heights and `em` letter
 *   spacing stay tagged multiples, shadow lists become resolved shadow
 *   objects, fills and linear, radial and conic gradients become `background`
 *   with CSS's defaults filled in;
 * - condition policy: `_hover` / `_active` lower to the `hover` / `active`
 *   paint states (paint only, one state per declaration); `_dark` follows a
 *   resolver; anything else throws;
 * - allow-list: a property the format has no key for throws.
 */
import { describe, expect, test } from "vitest";
import { createCanvasBackend } from "../src/backends/canvas.ts";
import { createCss, createCx, createDesignCss } from "../src/canvas.ts";
import { examplePreset } from "@yumcss/example-preset";

describe("canvas unit policy", () => {
	test("px lengths become pixel numbers 1:1, rem resolves through 16px", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("width", "20px")).toEqual({ layout: { width: 20 } });
		expect(backend.declare("width", "0.5rem")).toEqual({ layout: { width: 8 } });
		expect(backend.declare("gap", "1.5px")).toEqual({ layout: { rowGap: 1.5, columnGap: 1.5 } });
		expect(backend.declare("top", "-4px")).toEqual({ layout: { top: -4 } });
		expect(backend.declare("fontSize", "1.125rem")).toEqual({ fontSize: 18 });
	});

	test("unitless lengths count as pixels", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("height", "10")).toEqual({ layout: { height: 10 } });
		expect(backend.declare("borderWidth", "0")).toEqual({ borderWidth: 0 });
	});

	test("% and auto stay strings only on layout lengths", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("width", "50%")).toEqual({ layout: { width: "50%" } });
		expect(backend.declare("maxHeight", "auto")).toEqual({ layout: { maxHeight: "auto" } });
		expect(backend.declare("flexBasis", "25%")).toEqual({ layout: { flexBasis: "25%" } });
		expect(() => backend.declare("top", "50%")).toThrow(/"top" value "50%" uses "%"/);
		expect(() => backend.declare("gap", "auto")).toThrow(/"gap" value "auto" is not a length/);
		expect(() => backend.declare("padding", "10%")).toThrow(/uses "%"/);
	});

	test("units canvas pixels cannot express throw", () => {
		const backend = createCanvasBackend();
		for (const value of ["1em", "10vw", "2ch", "calc(100% - 4px)"])
			expect(() => backend.declare("width", value)).toThrow(/yumcss\/canvas: property "width"/);
	});

	test("unitless numeric props stay unitless", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("opacity", "0.5")).toEqual({ opacity: 0.5 });
		expect(backend.declare("flexGrow", "1")).toEqual({ layout: { flexGrow: 1 } });
		expect(() => backend.declare("opacity", "50%")).toThrow(/must be unitless/);
	});
});

describe("canvas shape policy", () => {
	test("padding and margin lists become the four sides, in CSS order", () => {
		const backend = createCanvasBackend();
		const sides = (prop: string, top: unknown, right: unknown, bottom: unknown, left: unknown) => ({
			layout: {
				[`${prop}Top`]: top,
				[`${prop}Right`]: right,
				[`${prop}Bottom`]: bottom,
				[`${prop}Left`]: left,
			},
		});
		expect(backend.declare("padding", "8px")).toEqual(sides("padding", 8, 8, 8, 8));
		expect(backend.declare("padding", "4px 8px")).toEqual(sides("padding", 4, 8, 4, 8));
		expect(backend.declare("margin", "1px 2px 3px")).toEqual(sides("margin", 1, 2, 3, 2));
		expect(backend.declare("margin", "1px 2px 3px 4px")).toEqual(sides("margin", 1, 2, 3, 4));
		expect(backend.declare("margin", "0 auto")).toEqual(sides("margin", 0, "auto", 0, "auto"));
		expect(() => backend.declare("padding", "auto")).toThrow(/"padding" value "auto"/);
	});

	test("sides map one to one, logical pairs to both their sides; margins take auto", () => {
		const backend = createCanvasBackend();
		for (const side of ["Top", "Right", "Bottom", "Left"]) {
			expect(backend.declare(`padding${side}`, "0.25rem")).toEqual({
				layout: { [`padding${side}`]: 4 },
			});
			expect(backend.declare(`margin${side}`, "auto")).toEqual({
				layout: { [`margin${side}`]: "auto" },
			});
		}
		expect(backend.declare("paddingInline", "6px")).toEqual({
			layout: { paddingLeft: 6, paddingRight: 6 },
		});
		expect(backend.declare("marginBlock", "auto")).toEqual({
			layout: { marginTop: "auto", marginBottom: "auto" },
		});
		// A pair of equal values is one value; differing start/end values are not.
		expect(backend.declare("paddingInline", "4px 4px")).toEqual({
			layout: { paddingLeft: 4, paddingRight: 4 },
		});
		expect(() => backend.declare("paddingInline", "4px 8px")).toThrow(/needs one value/);
		expect(() => backend.declare("paddingTop", "auto")).toThrow(/"paddingTop" value "auto"/);
		expect(() => backend.declare("marginLeft", "10%")).toThrow(/uses "%"/);
	});

	test("gap is a row and a column gap, in pixels", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("rowGap", "0.5rem")).toEqual({ layout: { rowGap: 8 } });
		expect(backend.declare("columnGap", "3px")).toEqual({ layout: { columnGap: 3 } });
		expect(backend.declare("gap", "4px 8px")).toEqual({ layout: { rowGap: 4, columnGap: 8 } });
		expect(() => backend.declare("rowGap", "normal")).toThrow(/"rowGap" value "normal"/);
	});

	test("zIndex is an integer", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("zIndex", "2")).toEqual({ zIndex: 2 });
		expect(backend.declare("zIndex", "-1")).toEqual({ zIndex: -1 });
		expect(() => backend.declare("zIndex", "auto")).toThrow(/not an integer/);
		expect(() => backend.declare("zIndex", "1.5")).toThrow(/not an integer/);
		expect(() => backend.declare("_hover__zIndex", "2")).toThrow(/cannot change under "_hover"/);
	});

	test("radius is always the four corners [tl, tr, br, bl], from 1 to 4 values or longhands", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("borderRadius", "0.5rem")).toEqual({ radius: [8, 8, 8, 8] });
		expect(backend.declare("borderRadius", "4px 8px")).toEqual({ radius: [4, 8, 4, 8] });
		expect(backend.declare("borderRadius", "1px 2px 3px")).toEqual({ radius: [1, 2, 3, 2] });
		expect(backend.declare("borderRadius", "1px 2px 3px 0")).toEqual({ radius: [1, 2, 3, 0] });
		// A corner alone: the others are CSS's initial 0.
		expect(backend.declare("borderTopLeftRadius", "6px")).toEqual({ radius: [6, 0, 0, 0] });
		expect(backend.declare("borderBottomRightRadius", "1rem")).toEqual({
			radius: [0, 0, 16, 0],
		});
		// Longhands after the shorthand override one corner, as in CSS.
		const css = createCss();
		expect(css({ borderRadius: "8px", borderTopLeftRadius: "2px" }).radius).toEqual([2, 8, 8, 8]);
		expect(css({ borderTopLeftRadius: "2px", borderRadius: "8px" }).radius).toEqual([8, 8, 8, 8]);
		expect(() => backend.declare("borderRadius", "50%")).toThrow(/not a pixel radius/);
		expect(() => backend.declare("borderRadius", "4px / 8px")).toThrow(/not a pixel radius/);
		expect(() => backend.declare("borderTopLeftRadius", "4px 8px")).toThrow(
			/not a pixel radius|is not a length/,
		);
		expect(() => backend.declare("borderRadius", "1px 2px 3px 4px 5px")).toThrow(/"borderRadius"/);
		// A state may round its corners differently; its unset corners are the element's.
		expect(backend.declare("_hover__borderRadius", "0 8px")).toEqual({
			hover: { radius: [0, 8, 0, 8] },
		});
		expect(
			css({
				borderRadius: "4px",
				_hover: { borderTopLeftRadius: "8px" },
				_active: { borderTopRightRadius: "0" },
			}),
		).toEqual({
			radius: [4, 4, 4, 4],
			hover: { radius: [8, 4, 4, 4] },
			// `active` paints over `hover`, so its unset corners are hover's.
			active: { radius: [8, 0, 4, 4] },
		});
	});

	test("the border shorthand splits into borderWidth, borderStyle, borderColor, as given", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("border", "1px solid #3182ce")).toEqual({
			borderWidth: 1,
			borderStyle: "solid",
			borderColor: "#3182ce",
		});
		expect(backend.declare("border", "2px rgb(0, 0, 0)")).toEqual({
			borderWidth: 2,
			borderColor: "rgb(0, 0, 0)",
		});
		expect(backend.declare("border", "none")).toEqual({ borderWidth: 0 });
		expect(backend.declare("border", "1px dashed red")).toEqual({
			borderWidth: 1,
			borderStyle: "dashed",
			borderColor: "red",
		});
		expect(backend.declare("border", "dotted 3px #000")).toEqual({
			borderWidth: 3,
			borderStyle: "dotted",
			borderColor: "#000",
		});
		expect(backend.declare("borderStyle", "dashed")).toEqual({ borderStyle: "dashed" });
		expect(() => backend.declare("border", "1px double red")).toThrow(/uses style "double"/);
		expect(() => backend.declare("borderStyle", "groove")).toThrow(/"borderStyle" value "groove"/);
		expect(() => backend.declare("border", "thin solid red")).toThrow(/keyword width/);
		expect(() => backend.declare("_hover__border", "dashed red")).toThrow(/as "borderStyle"/);
	});

	test("outline shorthand and longhands; the shorthand needs a style, as in CSS", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("outline", "2px dashed #3182ce")).toEqual({
			outlineWidth: 2,
			outlineStyle: "dashed",
			outlineColor: "#3182ce",
		});
		expect(backend.declare("outline", "1px solid red")).toEqual({
			outlineWidth: 1,
			outlineStyle: "solid",
			outlineColor: "red",
		});
		expect(backend.declare("outline", "none")).toEqual({ outlineWidth: 0 });
		expect(backend.declare("outlineOffset", "-2px")).toEqual({ outlineOffset: -2 });
		expect(backend.declare("outlineWidth", "0.125rem")).toEqual({ outlineWidth: 2 });
		expect(backend.declare("outlineStyle", "dotted")).toEqual({ outlineStyle: "dotted" });
		expect(backend.declare("_hover__outlineColor", "red")).toEqual({
			hover: { outlineColor: "red" },
		});
		expect(() => backend.declare("outline", "2px red")).toThrow(/has no style/);
		expect(() => backend.declare("outline", "auto")).toThrow(/uses style "auto"/);
		expect(() => backend.declare("_hover__outlineWidth", "2px")).toThrow(/under "_hover"/);
	});

	test("box-shadow and text-shadow lists become shadow objects, the first on top", () => {
		const backend = createCanvasBackend();
		expect(
			backend.declare("boxShadow", "0 4px 12px -2px rgb(0 0 0 / 0.3), inset 1px 1px #fff"),
		).toEqual({
			shadows: [
				{ x: 0, y: 4, blur: 12, spread: -2, color: "rgb(0 0 0 / 0.3)", inset: false },
				{ x: 1, y: 1, blur: 0, spread: 0, color: "#fff", inset: true },
			],
		});
		expect(backend.declare("boxShadow", "red 0 0 0 2px")).toEqual({
			shadows: [{ x: 0, y: 0, blur: 0, spread: 2, color: "red", inset: false }],
		});
		expect(backend.declare("boxShadow", "none")).toEqual({ shadows: [] });
		expect(backend.declare("textShadow", "1px 1px 2px black, 0 0 1rem blue")).toEqual({
			textShadows: [
				{ x: 1, y: 1, blur: 2, color: "black" },
				{ x: 0, y: 0, blur: 16, color: "blue" },
			],
		});
		expect(backend.declare("_hover__boxShadow", "0 0 4px red")).toEqual({
			hover: { shadows: [{ x: 0, y: 0, blur: 4, spread: 0, color: "red", inset: false }] },
		});
		expect(() => backend.declare("boxShadow", "0 0 2px")).toThrow(/has no colour/);
		expect(() => backend.declare("boxShadow", "0 0 -2px red")).toThrow(/negative blur/);
		expect(() => backend.declare("boxShadow", "2px red")).toThrow(/needs 2 to 4 lengths/);
		expect(() => backend.declare("boxShadow", "0 0 1em red")).toThrow(/uses "em"/);
		expect(() => backend.declare("textShadow", "1px 1px 2px 3px red")).toThrow(
			/needs 2 to 3 lengths/,
		);
		expect(() => backend.declare("textShadow", "inset 1px 1px red")).toThrow(/"textShadow"/);
	});

	test("fills become background; linear gradients become { kind, angle, stops }", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("backgroundColor", "#3182ce")).toEqual({ background: "#3182ce" });
		expect(backend.declare("background", "rgb(0 0 0 / 50%)")).toEqual({
			background: "rgb(0 0 0 / 50%)",
		});
		expect(backend.declare("background", "linear-gradient(135deg, #3182ce, #E53E3E)")).toEqual({
			background: {
				kind: "linear",
				angle: 135,
				stops: [
					{ offset: 0, color: "#3182ce" },
					{ offset: 1, color: "#E53E3E" },
				],
			},
		});
		expect(
			backend.declare("background", "linear-gradient(to right, red 10%, rgb(0, 0, 255) 90%)"),
		).toEqual({
			background: {
				kind: "linear",
				angle: 90,
				stops: [
					{ offset: 0.1, color: "red" },
					{ offset: 0.9, color: "rgb(0, 0, 255)" },
				],
			},
		});
		expect(backend.declare("background", "linear-gradient(0.25turn, red, blue, lime)")).toEqual({
			background: {
				kind: "linear",
				angle: 90,
				stops: [
					{ offset: 0, color: "red" },
					{ offset: 0.5, color: "blue" },
					{ offset: 1, color: "lime" },
				],
			},
		});
	});

	test("radial and conic gradients, and stops placed as CSS places them", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("background", "radial-gradient(red, blue)")).toEqual({
			background: {
				kind: "radial",
				shape: "ellipse",
				size: "farthest-corner",
				center: ["50%", "50%"],
				stops: [
					{ offset: 0, color: "red" },
					{ offset: 1, color: "blue" },
				],
			},
		});
		expect(backend.declare("background", "radial-gradient(red 10%, blue)")).toEqual({
			background: {
				kind: "radial",
				shape: "ellipse",
				size: "farthest-corner",
				center: ["50%", "50%"],
				stops: [
					{ offset: 0.1, color: "red" },
					{ offset: 1, color: "blue" },
				],
			},
		});
		expect(
			backend.declare(
				"backgroundImage",
				"radial-gradient(circle closest-side at top left, red, blue)",
			),
		).toEqual({
			background: {
				kind: "radial",
				shape: "circle",
				size: "closest-side",
				center: ["0%", "0%"],
				stops: [
					{ offset: 0, color: "red" },
					{ offset: 1, color: "blue" },
				],
			},
		});
		expect(backend.declare("background", "radial-gradient(12px at 10px 25%, red, blue)")).toEqual({
			background: {
				kind: "radial",
				shape: "circle",
				size: 12,
				center: [10, "25%"],
				stops: [
					{ offset: 0, color: "red" },
					{ offset: 1, color: "blue" },
				],
			},
		});
		expect(
			backend.declare(
				"background",
				"conic-gradient(from 0.25turn at 50% 50%, red, blue 180deg, red)",
			),
		).toEqual({
			background: {
				kind: "conic",
				from: 90,
				center: ["50%", "50%"],
				stops: [
					{ offset: 0, color: "red" },
					{ offset: 0.5, color: "blue" },
					{ offset: 1, color: "red" },
				],
			},
		});
		expect(backend.declare("background", "conic-gradient(red, blue)")).toEqual({
			background: {
				kind: "conic",
				from: 0,
				center: ["50%", "50%"],
				stops: [
					{ offset: 0, color: "red" },
					{ offset: 1, color: "blue" },
				],
			},
		});
		// Missing positions spread between their neighbours; none goes back before the one before it.
		expect(
			backend.declare("background", "linear-gradient(red 20%, blue, lime, black 80%, white 50%)"),
		).toEqual({
			background: {
				kind: "linear",
				angle: 180,
				stops: [
					{ offset: 0.2, color: "red" },
					{ offset: 0.4, color: "blue" },
					{ offset: 0.6000000000000001, color: "lime" },
					{ offset: 0.8, color: "black" },
					{ offset: 0.8, color: "white" },
				],
			},
		});
	});

	test("backgrounds canvas cannot paint throw", () => {
		const backend = createCanvasBackend();
		expect(() => backend.declare("background", "url(a.png)")).toThrow(/not a single color/);
		expect(() => backend.declare("background", "repeating-linear-gradient(red, blue)")).toThrow(
			/not a color or a linear, radial or conic gradient/,
		);
		expect(() => backend.declare("background", "radial-gradient(10px 20px, red, blue)")).toThrow(
			/ellipse radii/,
		);
		expect(() => backend.declare("background", "radial-gradient(50%, red, blue)")).toThrow(
			/radial gradients take/,
		);
		expect(() => backend.declare("background", "linear-gradient(red 10px, blue)")).toThrow(
			/a canvas stop is a color and one position/,
		);
		expect(() => backend.declare("background", "linear-gradient(to top right, red, blue)")).toThrow(
			/aspect ratio/,
		);
		expect(() => backend.declare("backgroundColor", "var(--surface)")).toThrow(
			/not a single color/,
		);
		expect(() => backend.declare("color", "12px")).toThrow(/not a single color/);
	});

	test("typography: numeric weights, tagged line heights and em letter spacing", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("fontWeight", "700")).toEqual({ fontWeight: 700 });
		expect(backend.declare("fontWeight", "bold")).toEqual({ fontWeight: 700 });
		expect(backend.declare("fontWeight", "normal")).toEqual({ fontWeight: 400 });
		expect(() => backend.declare("fontWeight", "bolder")).toThrow(/"fontWeight" value "bolder"/);
		expect(backend.declare("fontFamily", "ui-sans-serif, sans-serif")).toEqual({
			fontFamily: "ui-sans-serif, sans-serif",
		});
		expect(backend.declare("lineHeight", "20px")).toEqual({ lineHeight: { px: 20 } });
		expect(backend.declare("lineHeight", ".75rem")).toEqual({ lineHeight: { px: 12 } });
		expect(backend.declare("lineHeight", "1.5")).toEqual({ lineHeight: { multiple: 1.5 } });
		expect(backend.declare("lineHeight", "1.25em")).toEqual({ lineHeight: { multiple: 1.25 } });
		expect(backend.declare("lineHeight", "150%")).toEqual({ lineHeight: { multiple: 1.5 } });
		expect(backend.declare("lineHeight", "normal")).toEqual({ lineHeight: "normal" });
		expect(backend.declare("letterSpacing", "-0.025em")).toEqual({
			letterSpacing: { em: -0.025 },
		});
		expect(backend.declare("letterSpacing", "0.125rem")).toEqual({ letterSpacing: 2 });
		expect(backend.declare("letterSpacing", "0")).toEqual({ letterSpacing: 0 });
		expect(backend.declare("letterSpacing", "normal")).toEqual({ letterSpacing: 0 });
		expect(backend.declare("textAlign", "center")).toEqual({ textAlign: "center" });
		expect(backend.declare("whiteSpace", "pre-wrap")).toEqual({ whiteSpace: "pre-wrap" });
		expect(backend.declare("textOverflow", "ellipsis")).toEqual({ textOverflow: "ellipsis" });
		expect(backend.declare("WebkitLineClamp", "2")).toEqual({ maxLines: 2 });
		expect(backend.declare("lineClamp", "3")).toEqual({ maxLines: 3 });
		expect(() => backend.declare("lineClamp", "none")).toThrow(/positive number of lines/);
		expect(() => backend.declare("lineHeight", "2vh")).toThrow(/uses "vh"/);
		expect(() => backend.declare("lineHeight", "-1")).toThrow(/"lineHeight" value "-1"/);
		expect(() => backend.declare("letterSpacing", "10%")).toThrow(/uses "%"/);
		expect(() => backend.declare("textAlign", "justify")).toThrow(/"textAlign" value "justify"/);
	});

	test("display: flex is the canvas box model and none takes the element out; others throw", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("display", "flex")).toEqual({ layout: { display: "flex" } });
		expect(backend.declare("display", "none")).toEqual({ layout: { display: "none" } });
		for (const value of ["grid", "block", "contents"])
			expect(() => backend.declare("display", value)).toThrow(/is not flex or none/);
	});

	test("Yoga props go to layout; visibility, fonts and text effects map one to one", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("aspectRatio", "16 / 9")).toEqual({ layout: { aspectRatio: 16 / 9 } });
		expect(backend.declare("aspectRatio", "1.5")).toEqual({ layout: { aspectRatio: 1.5 } });
		expect(backend.declare("alignContent", "space-between")).toEqual({
			layout: { alignContent: "space-between" },
		});
		expect(backend.declare("boxSizing", "content-box")).toEqual({
			layout: { boxSizing: "content-box" },
		});
		expect(backend.declare("direction", "rtl")).toEqual({ layout: { direction: "rtl" } });
		expect(backend.declare("visibility", "hidden")).toEqual({ visibility: "hidden" });
		expect(backend.declare("fontStyle", "italic")).toEqual({ fontStyle: "italic" });
		expect(backend.declare("textTransform", "capitalize")).toEqual({ textTransform: "capitalize" });
		expect(backend.declare("textDecorationLine", "line-through")).toEqual({
			textDecoration: "line-through",
		});
		expect(backend.declare("textDecoration", "underline solid #f00")).toEqual({
			textDecoration: "underline",
			textDecorationColor: "#f00",
		});
		expect(backend.declare("textDecorationColor", "red")).toEqual({ textDecorationColor: "red" });
		expect(backend.declare("textDecorationStyle", "solid")).toEqual({});
		expect(backend.declare("objectFit", "cover")).toEqual({ objectFit: "cover" });
		expect(backend.declare("objectPosition", "right top")).toEqual({
			objectPosition: ["100%", "0%"],
		});
		expect(backend.declare("objectPosition", "top")).toEqual({ objectPosition: ["50%", "0%"] });
		expect(backend.declare("objectPosition", "10px 25%")).toEqual({ objectPosition: [10, "25%"] });
		for (const [prop, value, why] of [
			["aspectRatio", "auto", /not a positive ratio/],
			["alignContent", "baseline", /"alignContent" value "baseline"/],
			["visibility", "collapse", /"visibility" value "collapse"/],
			["fontStyle", "oblique", /"fontStyle" value "oblique"/],
			["textTransform", "full-width", /"textTransform"/],
			["textDecorationLine", "overline", /not one of none, underline, line-through/],
			["textDecoration", "underline wavy", /uses "wavy"/],
			["textDecoration", "underline line-through", /draws two lines/],
			["textDecorationStyle", "dashed", /canvas decorations are solid/],
			["objectFit", "scale-down", /"objectFit"/],
			["objectPosition", "right 10px top 5px", /one- or two-value position/],
		] as const)
			expect(() => backend.declare(prop, value)).toThrow(why);
	});

	test("enumerated props accept exactly the format's literals", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("overflow", "scroll")).toEqual({ layout: { overflow: "scroll" } });
		expect(backend.declare("strokeLinecap", "round")).toEqual({ lineCap: "round" });
		expect(() => backend.declare("overflow", "auto")).toThrow(/"overflow" value "auto"/);
		expect(() => backend.declare("flexWrap", "wrap-reverse")).toThrow(/"flexWrap"/);
		expect(() => backend.declare("position", "fixed")).toThrow(/"position"/);
	});
});

describe("canvas refusal policy (allow-list)", () => {
	test("properties without a format key throw", () => {
		const backend = createCanvasBackend();
		for (const prop of [
			"backdropFilter",
			"textDecorationThickness",
			"textUnderlineOffset",
			"borderTopWidth",
			"borderTopStyle",
			"cursor",
			"gridTemplateColumns",
			"filter",
			"transform",
		])
			expect(() => backend.declare(prop, "1")).toThrow(
				new RegExp(`"${prop}" has no canvas paint format representation`),
			);
	});

	test("diagnose reports the refusal without throwing", () => {
		const backend = createCanvasBackend();
		expect(backend.diagnose?.("backdropFilter", "blur(4px)")).toEqual([
			expect.objectContaining({ property: "backdropFilter", lossiness: "unsupported" }),
		]);
		expect(backend.diagnose?.("boxShadow", "0 0 2px")).toEqual([
			expect.objectContaining({
				property: "boxShadow",
				message: expect.stringMatching(/no colour/),
			}),
		]);
		expect(backend.diagnose?.("color", "red")).toEqual([]);
	});
});

describe("canvas condition policy", () => {
	test("_hover / _active lower to the hover / active paint states", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("_hover__backgroundColor", "#2b6cb0")).toEqual({
			hover: { background: "#2b6cb0" },
		});
		expect(backend.declare("_active__opacity", "0.5")).toEqual({ active: { opacity: 0.5 } });
		expect(backend.declare("_hover__borderColor", "#fff")).toEqual({
			hover: { borderColor: "#fff" },
		});
		// A border style is no paint a state changes: the shorthand's "solid" is refused.
		expect(() => backend.declare("_hover__border", "solid #fff")).toThrow(/as "borderStyle"/);
	});

	test("non-paint props under a state throw at lowering time", () => {
		const backend = createCanvasBackend();
		expect(() => backend.declare("_hover__padding", "4px")).toThrow(
			/property "padding" \(as "layout"\) cannot change under "_hover"/,
		);
		expect(() => backend.declare("_active__border", "1px solid red")).toThrow(
			/"border" \(as "borderWidth"\) cannot change under "_active"/,
		);
		expect(() => backend.declare("_hover__fontSize", "12px")).toThrow(/under "_hover"/);
	});

	test("nested states cannot be expressed and throw", () => {
		const backend = createCanvasBackend();
		expect(() => backend.declare("_hover___active__color", "red")).toThrow(
			/"_hover" and "_active" cannot nest/,
		);
	});

	test("conditions without a native state or a resolver throw", () => {
		const backend = createCanvasBackend();
		for (const condition of ["_dark", "_focus", "_disabled", "_md"])
			expect(() => backend.declare(`${condition}__color`, "red")).toThrow(
				new RegExp(`condition "${condition}" is not supported by this target`),
			);
	});

	test("a resolver for a native state is refused at construction", () => {
		expect(() => createCanvasBackend({ conditions: { hover: () => true } })).toThrow(
			/"_hover" is a native paint state here and takes no resolver/,
		);
	});

	test("the design vocabulary nests _hover / _active into the state objects", () => {
		const dss = createDesignCss(examplePreset);
		expect(
			dss({
				$frame: { fill: "$blue-500", corners: "lg" },
				$text: { color: "$white" },
				_hover: { $frame: { fill: "$blue-600" }, $text: { color: "$gray-100" } },
				_active: { $frame: { fill: "$blue-800" } },
			}),
		).toEqual({
			background: "#3182ce",
			radius: [8, 8, 8, 8],
			color: "#ffffff",
			hover: { background: "#2b6cb0", color: "#f3f4f6" },
			active: { background: "#2a4365" },
		});
	});

	test("_dark follows its resolver, also inside a state", () => {
		let dark = false;
		const dss = createDesignCss(examplePreset, { conditions: { dark: () => dark } });
		const intent = {
			$frame: { fill: "$gray-100" },
			_dark: { $frame: { fill: "$gray-800" } },
			_hover: { _dark: { $frame: { fill: "$gray-900" } } },
		} as const;
		expect(dss(intent)).toEqual({ background: "#f3f4f6" });
		dark = true;
		expect(dss(intent)).toEqual({ background: "#1f2937", hover: { background: "#111827" } });
	});

	test("raw css-shaped media keys are refused, not dropped", () => {
		const dss = createDesignCss(examplePreset);
		expect(() =>
			dss({ "@media (min-width: 40rem)": { $frame: { fill: "$gray-100" } } } as never),
		).toThrow(/is not supported by this target/);
	});
});

describe("canvas surface", () => {
	test("design vocabulary lowers to one canvas paint style", () => {
		const dss = createDesignCss(examplePreset);
		expect(
			dss({
				$frame: { fill: "$blue-500", pad: [4, 8], border: "$gray-200", w: "50%" },
				$layout: { flow: "stackX", align: "center", gap: "8px" },
				$text: { size: "lg", weight: "bold", truncate: true },
			}),
		).toEqual({
			background: "#3182ce",
			borderWidth: 1,
			borderStyle: "solid",
			borderColor: "#e5e7eb",
			fontSize: 18,
			fontWeight: 700,
			whiteSpace: "nowrap",
			textOverflow: "ellipsis",
			layout: {
				paddingTop: 4,
				paddingRight: 8,
				paddingBottom: 4,
				paddingLeft: 8,
				width: "50%",
				display: "flex",
				flexDirection: "row",
				justifyContent: "center",
				alignItems: "center",
				rowGap: 8,
				columnGap: 8,
				overflow: "hidden",
			},
		});
	});

	test("padX/padY, gapX/gapY, z and $text.spacing tokens lower to canvas props", () => {
		const dss = createDesignCss(examplePreset);
		expect(
			dss({
				$frame: { pad: "2px", padX: "8px", padY: "4px", z: 3 },
				$layout: { flow: "stackX", gap: "2px", gapX: "6px", gapY: "10px" },
				$text: { size: "base", spacing: { line: "normal", letter: "wide" } },
			}),
		).toEqual({
			zIndex: 3,
			fontSize: 16,
			lineHeight: { multiple: 1.5 },
			letterSpacing: { em: 0.025 },
			layout: {
				paddingTop: 4,
				paddingRight: 8,
				paddingBottom: 4,
				paddingLeft: 8,
				display: "flex",
				flexDirection: "row",
				rowGap: 10,
				columnGap: 6,
			},
		});
		// Unitless line-height tokens stay multiples of the font size; a raw length becomes pixels.
		expect(dss({ $text: { spacing: "tight" } })).toEqual({ lineHeight: { multiple: 1.25 } });
		expect(dss({ $text: { spacing: "20px" } })).toEqual({ lineHeight: { px: 20 } });
		expect(dss({ $text: { spacing: { letter: "tighter" } } })).toEqual({
			letterSpacing: { em: -0.05 },
		});
	});

	test("identical styles resolve to the same frozen reference", () => {
		const dss = createDesignCss(examplePreset);
		const a = dss({
			$frame: { fill: "$gray-100", pad: [4, 8] },
			_hover: { $frame: { fill: "$gray-200" } },
		});
		const b = dss({
			$frame: { fill: "$gray-100", pad: [4, 8] },
			_hover: { $frame: { fill: "$gray-200" } },
		});
		expect(a).toBe(b);
		expect(Object.isFrozen(a)).toBe(true);
		expect(Object.isFrozen(a.hover)).toBe(true);
		expect(Object.isFrozen(a.layout)).toBe(true);
	});

	test("cx merges last-wins per key; layout and states merge key by key", () => {
		const dss = createDesignCss(examplePreset);
		const cx = createCx();
		const base = dss({
			$frame: { fill: "$gray-100" },
			_hover: { $frame: { fill: "$gray-200" }, $text: { color: "$gray-700" } },
		});
		const patch = dss({ $frame: { fill: "$blue-500" }, _hover: { $text: { color: "$red-500" } } });
		const merged = cx(base, [patch], false, null, undefined);
		expect(merged).toEqual({
			background: "#3182ce",
			hover: { background: "#e5e7eb", color: "#E53E3E" },
		});
		expect(cx(base, [patch])).toBe(merged);
		// Composite values replace whole: two gradients never mix their keys.
		const css = createCss();
		const linear = css({ background: "linear-gradient(red, blue)", padding: "4px" });
		const radial = css({ background: "radial-gradient(red, blue)", paddingTop: "8px" });
		const both = cx(linear, radial);
		expect(both.background).toEqual(radial.background);
		expect(both.layout).toEqual({
			paddingTop: 8,
			paddingRight: 4,
			paddingBottom: 4,
			paddingLeft: 4,
		});
		expect(cx(css({ lineHeight: "1.5" }), css({ lineHeight: "20px" })).lineHeight).toEqual({
			px: 20,
		});
		// `radius` too: to cascade one corner over another style's radius, merge before lowering.
		expect(cx(css({ borderRadius: "8px" }), css({ borderTopLeftRadius: "0" })).radius).toEqual([
			0, 0, 0, 0,
		]);
		expect(css({ borderRadius: "8px" }, { borderTopLeftRadius: "0" }).radius).toEqual([0, 8, 8, 8]);
	});
});

describe("design vocabulary on the new canvas props", () => {
	test("case, decoration, 2–4 corners and border styles lower instead of throwing", () => {
		const dss = createDesignCss(examplePreset);
		expect(dss({ $text: { case: "upper", decoration: "underline" } })).toEqual({
			textTransform: "uppercase",
			textDecoration: "underline",
		});
		expect(
			dss({ $text: { case: "title", decoration: { type: "strikethrough", color: "$red-500" } } }),
		).toEqual({
			textTransform: "capitalize",
			textDecoration: "line-through",
			textDecorationColor: "#E53E3E",
		});
		expect(dss({ $frame: { corners: ["lg", 0] } })).toEqual({ radius: [8, 0, 8, 0] });
		expect(dss({ $frame: { corners: ["lg", "md", 0, "sm"] } })).toEqual({
			radius: [8, 6, 0, 2],
		});
		expect(
			dss({ $frame: { border: { color: "$gray-200", width: "2px", style: "dashed" } } }),
		).toEqual({
			borderWidth: 2,
			borderStyle: "dashed",
			borderColor: "#e5e7eb",
		});
		// What canvas cannot draw still throws, loudly.
		expect(() => dss({ $text: { decoration: { type: "underline", style: "wavy" } } })).toThrow(
			/"textDecorationStyle" value "wavy"/,
		);
		expect(() => dss({ $text: { decoration: { type: "underline", thickness: "2px" } } })).toThrow(
			/"textDecorationThickness" has no canvas paint format representation/,
		);
		expect(() => dss({ $frame: { border: { color: "$gray-200", style: "double" } } })).toThrow(
			/"double"/,
		);
		expect(() => dss({ $frame: { blurBg: "4px" } })).toThrow(/"backdropFilter"/);
	});
});

describe("createCss: CSS properties in, canvas paint styles out", () => {
	test("merges falsy-skipped styles last-wins, then lowers them", () => {
		const css = createCss();
		const muted = false as boolean;
		expect(
			css(
				{ backgroundColor: "#3b82f6", padding: "8px 16px", color: "white" },
				muted && { color: "gray" },
				null,
				undefined,
				{ padding: "4px", borderRadius: "6px" },
			),
		).toEqual({
			background: "#3b82f6",
			color: "white",
			radius: [6, 6, 6, 6],
			layout: { paddingTop: 4, paddingRight: 4, paddingBottom: 4, paddingLeft: 4 },
		});
	});

	test("_hover / _active become the hover / active paint states; shorthands are parsed", () => {
		const css = createCss();
		expect(
			css({
				backgroundColor: "#3b82f6",
				border: "1px dashed #fff",
				borderRadius: "6px 0",
				boxShadow: "0 4px 12px rgb(0 0 0 / 0.3)",
				outline: "2px dotted transparent",
				outlineOffset: "2px",
				_hover: { backgroundColor: "#2563eb", outlineColor: "#93c5fd" },
				_active: { boxShadow: "none" },
			}),
		).toEqual({
			background: "#3b82f6",
			borderWidth: 1,
			borderStyle: "dashed",
			borderColor: "#fff",
			radius: [6, 0, 6, 0],
			shadows: [{ x: 0, y: 4, blur: 12, spread: 0, color: "rgb(0 0 0 / 0.3)", inset: false }],
			outlineWidth: 2,
			outlineStyle: "dotted",
			outlineColor: "transparent",
			outlineOffset: 2,
			hover: { background: "#2563eb", outlineColor: "#93c5fd" },
			active: { shadows: [] },
		});
	});

	test("create lowers named styles once and wraps style functions", () => {
		const css = createCss();
		const styles = css.create({
			label: { fontSize: "12px", textTransform: "uppercase", letterSpacing: "0.08em" },
			bar: (percent: number) => ({ width: `${percent}%`, height: "8px" }),
		});
		expect(styles.label).toEqual({
			fontSize: 12,
			textTransform: "uppercase",
			letterSpacing: { em: 0.08 },
		});
		expect(styles.bar(40)).toEqual({ layout: { width: "40%", height: 8 } });
		// Same input, same frozen object: cheap for a renderer to diff.
		expect(styles.bar(40)).toBe(styles.bar(40));
		expect(css({ fontSize: "12px", textTransform: "uppercase", letterSpacing: "0.08em" })).toBe(
			styles.label,
		);
	});

	test("raw returns the merged CSS before lowering", () => {
		const css = createCss();
		expect(css.raw({ padding: "8px 16px" }, false, { _hover: { color: "red" } })).toEqual({
			padding: "8px 16px",
			_hover: { color: "red" },
		});
	});

	test("rejects what the format cannot carry, at lowering time, with the property named", () => {
		const css = createCss();
		expect(() => css({ display: "grid" })).toThrow(/"display" value "grid"/);
		expect(() => css({ boxShadow: "0 0 4px" })).toThrow(
			/"boxShadow" value "0 0 4px" has no colour/,
		);
		expect(() => css({ _hover: { padding: "4px" } })).toThrow(/cannot change under "_hover"/);
		expect(() => css({ _focus: { color: "red" } })).toThrow(/condition "_focus" is not supported/);
		expect(() => css({ filter: "blur(2px)" })).toThrow(
			/"filter" has no canvas paint format representation/,
		);
		const styles = () => css.create({ bad: { width: "10vw" } });
		expect(styles).toThrow(/uses "vw"/);
	});

	test("_dark follows a resolver, as on React Native", () => {
		let dark = false;
		const css = createCss({ conditions: { dark: () => dark } });
		const style = { color: "#111", _dark: { color: "#eee" } };
		expect(css(style)).toEqual({ color: "#111" });
		dark = true;
		expect(css(style)).toEqual({ color: "#eee" });
	});
});
