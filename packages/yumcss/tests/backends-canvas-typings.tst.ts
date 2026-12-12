/**
 * Type-level contract of the `yumcss/canvas` surface — the canvas twin of
 * backends-opentui-typings.tst.ts. Same typed design vocabulary; the result
 * is typed as `CanvasStyle`, a structural mirror of effect-ui-canvas's style
 * props (the real `.style()` assignability is checked in
 * examples/canvas-example, which depends on effect-ui-canvas).
 */
import { expect, test } from "tstyche";
import { createCx, createDesignCss, type CanvasStyle } from "yumcss/canvas";
import { examplePreset } from "@yumcss/example-preset";

const dss = createDesignCss(examplePreset);

test("design dss() accepts the three modules with token values", () => {
	expect(dss).type.toBeCallableWith({
		$frame: { fill: "$green-500", corners: "md", pad: "2px" },
		$layout: { align: "center", gap: "4px" },
		$text: { size: "sm", color: "$gray-700" },
	});
});

test("unknown tokens are a type error", () => {
	// @ts-expect-error is not assignable to type
	dss({ $frame: { fill: "$nope" } });
});

test("_hover and _active nest modules", () => {
	expect(dss).type.toBeCallableWith({
		_hover: { $frame: { fill: "$gray-800" } },
		_active: { $frame: { fill: "$gray-900" } },
	});
});

test("the resolved artifact is a CanvasStyle with typed state paint", () => {
	const style = dss({ $frame: { fill: "$gray-100" } });
	expect(style).type.toBe<CanvasStyle>();
	expect(style.padding).type.toBe<
		number | readonly [number, number] | readonly [number, number, number, number] | undefined
	>();
	expect(style.hover?.background).type.toBe<
		string | import("yumcss/canvas").CanvasLinearGradient | undefined
	>();
});

test("surface options accept condition resolvers", () => {
	expect(
		createDesignCss(examplePreset, { conditions: { dark: () => false } }),
	).type.toBeCallableWith();
});

test("cx merges canvas styles, arrays and falsy skips into a CanvasStyle", () => {
	const cx = createCx();
	const box = dss({ $frame: { fill: "$gray-100" } });
	expect(cx(box, [box], undefined, null, false)).type.toBe<CanvasStyle>();
});
