/**
 * Canvas backend + `yumcss/canvas` surface (plans/021 step 5).
 *
 * Pins what is effect-ui-canvas-specific on top of the shared object skeleton:
 *
 * - unit policy (automatic): px → pixel numbers 1:1, rem × 16, unitless →
 *   pixels; `%` / `auto` stay strings only on `Length` props;
 * - shape policy: padding/margin become effect-ui-canvas `Spacing`
 *   (number | [v, h] | [t, r, b, l]), sides and logical pairs map 1:1
 *   (margins take `auto`), line heights follow CSS (unitless = multiple of
 *   the font size, px → `"Npx"`), radii are uniform, the border
 *   shorthand splits into borderWidth + borderColor, fills and gradients
 *   become `background`;
 * - condition policy: `_hover` / `_active` lower to the native `hover` /
 *   `active` paint states (paint only, one state per declaration); `_dark`
 *   follows a resolver; anything else throws;
 * - allow-list: a property effect-ui-canvas has no prop for throws.
 */
import { describe, expect, test } from "vitest";
import { createCanvasBackend } from "../src/backends/canvas.ts";
import { createCx, createDesignCss } from "../src/canvas.ts";
import { examplePreset } from "@yumcss/example-preset";

describe("canvas unit policy", () => {
	test("px lengths become pixel numbers 1:1, rem resolves through 16px", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("width", "20px")).toEqual({ width: 20 });
		expect(backend.declare("width", "0.5rem")).toEqual({ width: 8 });
		expect(backend.declare("gap", "1.5px")).toEqual({ gap: 1.5 });
		expect(backend.declare("top", "-4px")).toEqual({ top: -4 });
		expect(backend.declare("fontSize", "1.125rem")).toEqual({ fontSize: 18 });
	});

	test("unitless lengths count as pixels", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("height", "10")).toEqual({ height: 10 });
		expect(backend.declare("borderWidth", "0")).toEqual({ borderWidth: 0 });
	});

	test("% and auto stay strings only where effect-ui-canvas's Length takes them", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("width", "50%")).toEqual({ width: "50%" });
		expect(backend.declare("maxHeight", "auto")).toEqual({ maxHeight: "auto" });
		expect(backend.declare("flexBasis", "25%")).toEqual({ flexBasis: "25%" });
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
		expect(backend.declare("flexGrow", "1")).toEqual({ flexGrow: 1 });
		expect(() => backend.declare("opacity", "50%")).toThrow(/must be unitless/);
	});
});

describe("canvas shape policy", () => {
	test("padding and margin lists become effect-ui-canvas Spacing", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("padding", "8px")).toEqual({ padding: 8 });
		expect(backend.declare("padding", "4px 8px")).toEqual({ padding: [4, 8] });
		expect(backend.declare("margin", "1px 2px 3px")).toEqual({ margin: [1, 2, 3, 2] });
		expect(backend.declare("margin", "1px 2px 3px 4px")).toEqual({ margin: [1, 2, 3, 4] });
		expect(() => backend.declare("margin", "auto")).toThrow(/"margin" value "auto"/);
	});

	test("sides and logical pairs map one to one; margins take auto", () => {
		const backend = createCanvasBackend();
		for (const side of ["Top", "Right", "Bottom", "Left", "Inline", "Block"]) {
			expect(backend.declare(`padding${side}`, "0.25rem")).toEqual({ [`padding${side}`]: 4 });
			expect(backend.declare(`margin${side}`, "6px")).toEqual({ [`margin${side}`]: 6 });
			expect(backend.declare(`margin${side}`, "auto")).toEqual({ [`margin${side}`]: "auto" });
		}
		// A pair of equal values is one value; differing start/end values are not.
		expect(backend.declare("paddingInline", "4px 4px")).toEqual({ paddingInline: 4 });
		expect(() => backend.declare("paddingInline", "4px 8px")).toThrow(/needs one value/);
		expect(() => backend.declare("paddingTop", "auto")).toThrow(/"paddingTop" value "auto"/);
		expect(() => backend.declare("marginLeft", "10%")).toThrow(/uses "%"/);
	});

	test("rowGap and columnGap are pixels", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("rowGap", "0.5rem")).toEqual({ rowGap: 8 });
		expect(backend.declare("columnGap", "3px")).toEqual({ columnGap: 3 });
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

	test("radii are uniform pixels", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("borderRadius", "0.5rem")).toEqual({ borderRadius: 8 });
		expect(backend.declare("borderRadius", "4px 4px")).toEqual({ borderRadius: 4 });
		expect(() => backend.declare("borderRadius", "4px 8px")).toThrow(/canvas corners are uniform/);
		expect(() => backend.declare("borderRadius", "50%")).toThrow(/not a pixel radius/);
		expect(() => backend.declare("borderRadius", "4px / 8px")).toThrow(/not a pixel radius/);
	});

	test("the border shorthand splits into borderWidth + borderColor", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("border", "1px solid #3182ce")).toEqual({
			borderWidth: 1,
			borderColor: "#3182ce",
		});
		expect(backend.declare("border", "2px solid rgb(0, 0, 0)")).toEqual({
			borderWidth: 2,
			borderColor: "rgb(0, 0, 0)",
		});
		expect(backend.declare("border", "none")).toEqual({ borderWidth: 0 });
		expect(() => backend.declare("border", "1px dashed red")).toThrow(/canvas borders are solid/);
		expect(() => backend.declare("border", "thin solid red")).toThrow(/keyword width/);
	});

	test("fills become background; linear gradients become { angle, stops }", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("backgroundColor", "#3182ce")).toEqual({ background: "#3182ce" });
		expect(backend.declare("background", "rgb(0 0 0 / 50%)")).toEqual({
			background: "rgb(0 0 0 / 50%)",
		});
		expect(backend.declare("background", "linear-gradient(135deg, #3182ce, #E53E3E)")).toEqual({
			background: {
				angle: 135,
				stops: [
					[0, "#3182ce"],
					[1, "#E53E3E"],
				],
			},
		});
		expect(
			backend.declare("background", "linear-gradient(to right, red 10%, rgb(0, 0, 255) 90%)"),
		).toEqual({
			background: {
				angle: 90,
				stops: [
					[0.1, "red"],
					[0.9, "rgb(0, 0, 255)"],
				],
			},
		});
		expect(backend.declare("background", "linear-gradient(0.25turn, red, blue, lime)")).toEqual({
			background: {
				angle: 90,
				stops: [
					[0, "red"],
					[0.5, "blue"],
					[1, "lime"],
				],
			},
		});
	});

	test("backgrounds canvas cannot paint throw", () => {
		const backend = createCanvasBackend();
		expect(() => backend.declare("background", "url(a.png)")).toThrow(/not a single color/);
		expect(() => backend.declare("background", "radial-gradient(red, blue)")).toThrow(
			/not a color or a linear-gradient/,
		);
		expect(() => backend.declare("background", "linear-gradient(to top right, red, blue)")).toThrow(
			/aspect ratio/,
		);
		expect(() => backend.declare("backgroundColor", "var(--surface)")).toThrow(
			/not a single color/,
		);
		expect(() => backend.declare("color", "12px")).toThrow(/not a single color/);
	});

	test("typography lowers to effect-ui-canvas text props", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("fontWeight", "700")).toEqual({ fontWeight: 700 });
		expect(backend.declare("fontWeight", "bold")).toEqual({ fontWeight: "bold" });
		expect(backend.declare("fontFamily", "ui-sans-serif, sans-serif")).toEqual({
			fontFamily: "ui-sans-serif, sans-serif",
		});
		expect(backend.declare("lineHeight", "20px")).toEqual({ lineHeight: "20px" });
		expect(backend.declare("lineHeight", ".75rem")).toEqual({ lineHeight: "12px" });
		expect(backend.declare("lineHeight", "1.5")).toEqual({ lineHeight: 1.5 });
		expect(backend.declare("lineHeight", "1.25em")).toEqual({ lineHeight: 1.25 });
		expect(backend.declare("lineHeight", "150%")).toEqual({ lineHeight: 1.5 });
		expect(backend.declare("lineHeight", "normal")).toEqual({ lineHeight: "normal" });
		expect(backend.declare("letterSpacing", "-0.025em")).toEqual({ letterSpacing: "-0.025em" });
		expect(backend.declare("letterSpacing", "0.125rem")).toEqual({ letterSpacing: 2 });
		expect(backend.declare("letterSpacing", "0")).toEqual({ letterSpacing: 0 });
		expect(backend.declare("letterSpacing", "normal")).toEqual({ letterSpacing: 0 });
		expect(backend.declare("textAlign", "center")).toEqual({ textAlign: "center" });
		expect(backend.declare("whiteSpace", "pre-wrap")).toEqual({ whiteSpace: "pre-wrap" });
		expect(backend.declare("textOverflow", "ellipsis")).toEqual({ maxLines: 1 });
		expect(() => backend.declare("lineHeight", "2vh")).toThrow(/uses "vh"/);
		expect(() => backend.declare("lineHeight", "-1")).toThrow(/"lineHeight" value "-1"/);
		expect(() => backend.declare("letterSpacing", "10%")).toThrow(/uses "%"/);
		expect(() => backend.declare("textAlign", "justify")).toThrow(/"textAlign" value "justify"/);
	});

	test("display: flex is the canvas box model; any other display throws", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("display", "flex")).toEqual({});
		for (const value of ["grid", "none", "block"])
			expect(() => backend.declare("display", value)).toThrow(/always flex containers/);
	});

	test("enumerated layout props accept exactly effect-ui-canvas's literals", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("overflow", "scroll")).toEqual({ overflow: "scroll" });
		expect(backend.declare("strokeLinecap", "round")).toEqual({ lineCap: "round" });
		expect(() => backend.declare("overflow", "auto")).toThrow(/"overflow" value "auto"/);
		expect(() => backend.declare("flexWrap", "wrap-reverse")).toThrow(/"flexWrap"/);
		expect(() => backend.declare("position", "fixed")).toThrow(/"position"/);
	});
});

describe("canvas refusal policy (allow-list)", () => {
	test("properties without an effect-ui-canvas prop throw", () => {
		const backend = createCanvasBackend();
		for (const prop of [
			"boxShadow",
			"backdropFilter",
			"textTransform",
			"textDecorationLine",
			"borderTopWidth",
			"cursor",
			"gridTemplateColumns",
		])
			expect(() => backend.declare(prop, "1")).toThrow(
				new RegExp(`"${prop}" has no effect-ui-canvas representation`),
			);
	});

	test("diagnose reports the refusal without throwing", () => {
		const backend = createCanvasBackend();
		expect(backend.diagnose?.("boxShadow", "0 0 2px red")).toEqual([
			expect.objectContaining({ property: "boxShadow", lossiness: "unsupported" }),
		]);
		expect(backend.diagnose?.("color", "red")).toEqual([]);
	});
});

describe("canvas condition policy", () => {
	test("_hover / _active lower to the native paint states", () => {
		const backend = createCanvasBackend();
		expect(backend.declare("_hover__backgroundColor", "#2b6cb0")).toEqual({
			hover: { background: "#2b6cb0" },
		});
		expect(backend.declare("_active__opacity", "0.5")).toEqual({ active: { opacity: 0.5 } });
		expect(backend.declare("_hover__border", "solid #fff")).toEqual({
			hover: { borderColor: "#fff" },
		});
	});

	test("non-paint props under a state throw at lowering time", () => {
		const backend = createCanvasBackend();
		expect(() => backend.declare("_hover__padding", "4px")).toThrow(
			/property "padding" cannot change under "_hover"/,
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
			borderRadius: 8,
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
	test("design vocabulary lowers to one canvas style object", () => {
		const dss = createDesignCss(examplePreset);
		expect(
			dss({
				$frame: { fill: "$blue-500", pad: [4, 8], border: "$gray-200", w: "50%" },
				$layout: { flow: "stackX", align: "center", gap: "8px" },
				$text: { size: "lg", weight: "bold", truncate: true },
			}),
		).toEqual({
			background: "#3182ce",
			padding: [4, 8],
			borderWidth: 1,
			borderColor: "#e5e7eb",
			width: "50%",
			flexDirection: "row",
			justifyContent: "center",
			alignItems: "center",
			gap: 8,
			fontSize: 18,
			fontWeight: 700,
			overflow: "hidden",
			whiteSpace: "nowrap",
			maxLines: 1,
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
			padding: 2,
			paddingInline: 8,
			paddingBlock: 4,
			zIndex: 3,
			flexDirection: "row",
			gap: 2,
			columnGap: 6,
			rowGap: 10,
			fontSize: 16,
			lineHeight: 1.5,
			letterSpacing: "0.025em",
		});
		// Unitless line-height tokens stay multiples of the font size; a raw length becomes pixels.
		expect(dss({ $text: { spacing: "tight" } })).toEqual({ lineHeight: 1.25 });
		expect(dss({ $text: { spacing: "20px" } })).toEqual({ lineHeight: "20px" });
		expect(dss({ $text: { spacing: { letter: "tighter" } } })).toEqual({
			letterSpacing: "-0.05em",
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
		expect(Object.isFrozen(a.padding)).toBe(true);
	});

	test("cx merges last-wins per property, and per paint property inside a state", () => {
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
	});
});
