/**
 * `yumcss/canvas/konva`: the paint format read into Konva configs, one
 * mapping and one refusal at a time (props checked against Konva 10.14's
 * sources; the pixels are proven in examples/canvas-konva-example).
 */
import { describe, expect, test } from "vitest";
import { createCss } from "../src/canvas.ts";
import { konva } from "../src/canvas-konva.ts";

const css = createCss();
const native = (style: Parameters<typeof css>[0]) => konva.toNative(css(style));

describe("box: a Konva.Rect over the border box", () => {
	test("solid fill, per-corner radii, one outer shadow, opacity, visibility", () => {
		expect(
			native({
				width: "100px",
				height: "40px",
				backgroundColor: "#3b82f6",
				borderRadius: "8px 0 4px 2px",
				boxShadow: "1px 2px 3px rgb(0 0 0 / 0.5)",
				opacity: "0.5",
				visibility: "hidden",
			}),
		).toEqual({
			box: {
				width: 100,
				height: 40,
				opacity: 0.5,
				visible: false,
				fill: "#3b82f6",
				shadowColor: "rgb(0 0 0 / 0.5)",
				shadowBlur: 3,
				shadowOffsetX: 1,
				shadowOffsetY: 2,
				cornerRadius: [8, 0, 4, 2],
			},
		});
	});

	test("linear gradient: CSS's gradient line across the padding box, flat stops", () => {
		expect(
			native({
				width: "100px",
				height: "40px",
				background: "linear-gradient(90deg, red, blue 80%)",
			}).box,
		).toEqual({
			width: 100,
			height: 40,
			fillLinearGradientStartPoint: { x: 0, y: 20 },
			fillLinearGradientEndPoint: { x: 100, y: 20 },
			fillLinearGradientColorStops: [0, "red", 0.8, "blue"],
		});
		// 180deg (the default) runs top to bottom; a border shrinks the padding box.
		const down = native({
			width: "100px",
			height: "40px",
			border: "4px solid black",
			background: "linear-gradient(red, blue)",
		}).box!;
		expect(down.fillLinearGradientStartPoint!.x).toBeCloseTo(50);
		expect(down.fillLinearGradientStartPoint!.y).toBeCloseTo(4);
		expect(down.fillLinearGradientEndPoint!.y).toBeCloseTo(36);
	});

	test("radial gradient: circles, and ellipses through Konva's gradient scale", () => {
		expect(
			native({
				width: "100px",
				height: "50px",
				background: "radial-gradient(circle closest-side at 25% 50%, red, blue)",
			}).box,
		).toMatchObject({
			fillRadialGradientStartPoint: { x: 25, y: 25 },
			fillRadialGradientEndPoint: { x: 25, y: 25 },
			fillRadialGradientStartRadius: 0,
			fillRadialGradientEndRadius: 25,
			fillRadialGradientScale: { x: 1, y: 1 },
			fillRadialGradientColorStops: [0, "red", 1, "blue"],
		});
		// The default ellipse, farthest-corner: the farthest-side ellipse's ratio, through the corner.
		const ellipse = native({
			width: "100px",
			height: "50px",
			background: "radial-gradient(red, blue)",
		}).box!;
		expect(ellipse.fillRadialGradientEndRadius).toBeCloseTo(50 * Math.SQRT2);
		expect(ellipse.fillRadialGradientScale).toEqual({ x: 1, y: 0.5 });
	});

	test("a gradient needs the box size in pixels", () => {
		expect(() => native({ background: "linear-gradient(red, blue)" })).toThrow(
			/a gradient \(Konva gradients are in node pixels\) needs the box size/,
		);
		expect(() =>
			native({ width: "50%", height: "10px", background: "linear-gradient(red, blue)" }),
		).toThrow(/layout.width \("50%"\) has no Konva prop/);
	});
});

describe("border: a second Konva.Rect, stroked inside the box", () => {
	test("inset by half its width; radii shrink by as much; dashes 3 × the width", () => {
		const { box, border } = native({
			width: "100px",
			height: "40px",
			backgroundColor: "white",
			borderRadius: "8px",
			border: "4px dashed #f59e0b",
		});
		expect(box).toEqual({ width: 100, height: 40, fill: "white", cornerRadius: [8, 8, 8, 8] });
		expect(border).toEqual({
			width: 96,
			height: 36,
			offsetX: -2,
			offsetY: -2,
			stroke: "#f59e0b",
			strokeWidth: 4,
			dash: [12, 12],
			cornerRadius: [6, 6, 6, 6],
		});
	});

	test("dots are round, a width apart; the colour defaults to color, then black", () => {
		expect(
			native({ width: "10px", height: "10px", border: "2px dotted", color: "red" }).border,
		).toMatchObject({ stroke: "red", dash: [0, 4], lineCap: "round" });
		expect(native({ width: "10px", height: "10px", borderWidth: "1px" }).border).toMatchObject({
			stroke: "black",
		});
	});

	test("a border needs the box size in pixels", () => {
		expect(() => native({ border: "1px solid red" })).toThrow(
			/a border \(Konva strokes across a rect's edge\) needs the box size/,
		);
	});
});

describe("text: a Konva.Text", () => {
	test("font, weight + style in fontStyle, line height as a multiple, spacing in pixels", () => {
		expect(
			native({
				color: "#fff",
				fontFamily: "Inter",
				fontSize: "20px",
				fontWeight: "600",
				fontStyle: "italic",
				lineHeight: "30px",
				letterSpacing: "0.1em",
				textAlign: "center",
				textDecoration: "underline",
				textShadow: "0 1px 2px #000",
			}).text,
		).toEqual({
			fill: "#fff",
			fontFamily: "Inter",
			fontSize: 20,
			fontStyle: "italic 600",
			lineHeight: 1.5,
			letterSpacing: 2,
			align: "center",
			textDecoration: "underline",
			shadowColor: "#000",
			shadowBlur: 2,
			shadowOffsetX: 0,
			shadowOffsetY: 1,
		});
		expect(native({ lineHeight: "1.25", textDecoration: "none" }).text).toEqual({
			lineHeight: 1.25,
			textDecoration: "",
		});
		expect(native({ lineHeight: "normal" }).text).toEqual({});
	});

	test("wrapping, ellipsis, and maxLines as a height Konva cuts at", () => {
		expect(native({ whiteSpace: "nowrap", textOverflow: "ellipsis" }).text).toEqual({
			wrap: "none",
			ellipsis: true,
		});
		expect(native({ whiteSpace: "pre-wrap" }).text).toEqual({ wrap: "word" });
		expect(native({ fontSize: "10px", lineHeight: "1.5", lineClamp: "2" }).text).toEqual({
			fontSize: 10,
			lineHeight: 1.5,
			height: 30,
			ellipsis: true,
		});
	});

	test("font-size-relative values need fontSize", () => {
		expect(() => native({ letterSpacing: "0.1em" })).toThrow(/needs fontSize on Konva/);
		expect(() => native({ lineHeight: "20px" })).toThrow(/needs fontSize on Konva/);
		expect(() => native({ fontSize: "10px", height: "20px", lineClamp: "2" })).toThrow(
			/maxLines sets the text node's height/,
		);
	});
});

describe("path: a Konva.Path", () => {
	test("vector fill and stroke map one to one", () => {
		expect(
			native({
				fill: "red",
				stroke: "blue",
				strokeWidth: "2",
				strokeLinecap: "round",
				strokeLinejoin: "bevel",
			}),
		).toEqual({
			path: { fill: "red", stroke: "blue", strokeWidth: 2, lineCap: "round", lineJoin: "bevel" },
		});
	});
});

describe("states: attribute sets for pointer events", () => {
	test("each set holds every attribute another sets, so one setAttrs moves between any two", () => {
		const style = native({
			width: "10px",
			height: "10px",
			backgroundColor: "#3b82f6",
			_hover: { backgroundColor: "#2563eb", boxShadow: "0 2px 0 black" },
			_active: { backgroundColor: "#1e40af", boxShadow: "none" },
		});
		const shadowOff = {
			shadowColor: undefined,
			shadowBlur: undefined,
			shadowOffsetX: undefined,
			shadowOffsetY: undefined,
		};
		expect(style.box).toEqual({ width: 10, height: 10, fill: "#3b82f6", ...shadowOff });
		expect(style.hover).toEqual({
			box: {
				width: 10,
				height: 10,
				fill: "#2563eb",
				shadowColor: "black",
				shadowBlur: 0,
				shadowOffsetX: 0,
				shadowOffsetY: 2,
			},
		});
		// `active` paints over `hover`; its "none" takes the hover shadow away.
		expect(style.active).toEqual({ box: { width: 10, height: 10, fill: "#1e40af", ...shadowOff } });
	});

	test("a state reaches the node it paints: text colour, border colour, radius", () => {
		const style = native({
			width: "10px",
			height: "10px",
			border: "2px solid red",
			borderRadius: "4px",
			color: "black",
			_hover: { borderColor: "blue", color: "white", borderTopLeftRadius: "0" },
		});
		expect(style.hover?.border).toMatchObject({ stroke: "blue", cornerRadius: [0, 3, 3, 3] });
		expect(style.hover?.text).toEqual({ width: 10, height: 10, fill: "white" });
		expect(style.text).toEqual({ width: 10, height: 10, fill: "black" });
	});
});

describe("refusals: what Konva cannot draw throws, by feature", () => {
	test.each([
		[{ background: "conic-gradient(red, blue)" }, /conic-gradient is not supported by konva/],
		[{ boxShadow: "0 0 1px red, 0 0 2px blue" }, /shadow-list is not supported/],
		[{ boxShadow: "0 0 1px 2px red" }, /shadow-spread is not supported/],
		[{ boxShadow: "inset 0 0 1px red" }, /inset-shadow is not supported/],
		[{ outline: "1px solid red" }, /outline is not supported/],
		[{ zIndex: "2" }, /z-index is not supported/],
		[{ textTransform: "uppercase" }, /text-transform is not supported/],
		[{ textDecorationColor: "red" }, /text-decoration-color is not supported/],
		[{ textShadow: "0 0 1px red, 0 0 2px blue" }, /text-shadow-list is not supported/],
		[{ objectFit: "cover" }, /object-fit is not supported/],
		[{ padding: "4px" }, /layout.paddingBottom \(4\) has no Konva prop/],
		[{ display: "none" }, /layout.display \("none"\) has no Konva prop/],
		[{ width: "auto" }, /layout.width \("auto"\) has no Konva prop/],
		[{ boxShadow: "0 0 1px oklch(0.5 0.1 200)" }, /not one Konva parses for shadows/],
	] as const)("%o", (style, error) => {
		expect(() => native(style)).toThrow(error);
	});
});
