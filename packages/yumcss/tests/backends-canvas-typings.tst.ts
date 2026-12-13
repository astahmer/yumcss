/**
 * Type-level contract of the `yumcss/canvas` surface — the canvas twin of
 * backends-opentui-typings.tst.ts. Same typed design vocabulary; the result
 * is a `CanvasPaintStyle` (plans/062), and `yumcss/canvas/konva` returns
 * Konva's own config types.
 */
import { expect, test } from "tstyche";
import type { RectConfig } from "konva/lib/shapes/Rect";
import type { TextConfig } from "konva/lib/shapes/Text";
import {
	createCss,
	createCx,
	createDesignCss,
	type CanvasAdapter,
	type CanvasFill,
	type CanvasLayout,
	type CanvasPaintStyle,
	type CanvasRadii,
	type CanvasShadow,
} from "yumcss/canvas";
import { konva, type KonvaNative } from "yumcss/canvas/konva";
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

test("padX/padY, gapX/gapY, z and $text.spacing are accepted", () => {
	expect(dss).type.toBeCallableWith({
		$frame: { padX: "4px", padY: "2px", z: 1 },
		$layout: { gapX: "4px", gapY: "2px" },
		$text: { spacing: { line: "normal", letter: "wide" } },
	});
});

test("_hover and _active nest modules", () => {
	expect(dss).type.toBeCallableWith({
		_hover: { $frame: { fill: "$gray-800" } },
		_active: { $frame: { fill: "$gray-900" } },
	});
});

test("the resolved artifact is a CanvasPaintStyle: resolved values, layout apart", () => {
	const style = dss({ $frame: { fill: "$gray-100" } });
	expect(style).type.toBe<CanvasPaintStyle>();
	expect(style.radius).type.toBe<CanvasRadii | undefined>();
	expect(style.radius).type.toBe<readonly [number, number, number, number] | undefined>();
	expect(style.lineHeight).type.toBe<
		"normal" | { readonly multiple: number } | { readonly px: number } | undefined
	>();
	expect(style.letterSpacing).type.toBe<number | { readonly em: number } | undefined>();
	expect(style.fontWeight).type.toBe<number | undefined>();
	expect(style.layout).type.toBe<CanvasLayout | undefined>();
	expect(style.layout?.marginLeft).type.toBe<number | "auto" | undefined>();
	expect(style.layout?.paddingTop).type.toBe<number | undefined>();
	expect(style.layout?.width).type.toBe<number | "auto" | `${number}%` | undefined>();
	expect(style.zIndex).type.toBe<number | undefined>();
	expect(style.hover?.background).type.toBe<CanvasFill | undefined>();
	expect(style.shadows).type.toBe<readonly CanvasShadow[] | undefined>();
	expect(style.objectPosition).type.toBe<
		readonly [x: number | `${number}%`, y: number | `${number}%`] | undefined
	>();
	// No shorthands survive lowering.
	expect(style).type.not.toHaveProperty("padding");
	expect(style).type.not.toHaveProperty("borderRadius");
	expect(style).type.not.toHaveProperty("boxShadow");
	// A state carries paint only.
	expect<NonNullable<CanvasPaintStyle["hover"]>>().type.not.toHaveProperty("layout");
});

test("the Konva adapter takes a CanvasPaintStyle and returns Konva's own configs", () => {
	expect(konva).type.toBe<CanvasAdapter<KonvaNative>>();
	const native = konva.toNative(dss({ $frame: { fill: "$gray-100" } }));
	expect(native.box).type.toBe<RectConfig | undefined>();
	expect(native.border).type.toBe<RectConfig | undefined>();
	expect(native.text).type.toBe<TextConfig | undefined>();
	expect(native.hover?.box).type.toBe<RectConfig | undefined>();
	expect(konva.toNative).type.not.toBeCallableWith({ padding: 4 });
});

test("design case, decoration, 2–4 corners and border styles are accepted", () => {
	expect(dss).type.toBeCallableWith({
		$frame: { corners: ["lg", 0, "md"], border: { color: "$gray-200", style: "dashed" } },
		$text: { case: "upper", decoration: "underline" },
	});
});

test("createCss takes CSS properties, states included, and returns a CanvasPaintStyle", () => {
	const css = createCss();
	expect(css).type.toBeCallableWith(
		{ backgroundColor: "#3b82f6", padding: "8px 16px", _hover: { backgroundColor: "#2563eb" } },
		false,
		null,
		undefined,
	);
	expect(css({ color: "red" })).type.toBe<CanvasPaintStyle>();
	expect(css.raw({ color: "red" })).type.not.toBe<CanvasPaintStyle>();
	const styles = css.create({
		card: { boxShadow: "0 4px 12px rgb(0 0 0 / 0.3)" },
		bar: (percent: number) => ({ width: `${percent}%` }),
	});
	expect(styles.card).type.toBe<CanvasPaintStyle>();
	expect(styles.bar).type.toBe<(percent: number) => CanvasPaintStyle>();
	expect(styles.bar).type.not.toBeCallableWith("40");
	expect(createCss({ conditions: { dark: () => true } })).type.toBeCallableWith({
		_dark: { color: "#fff" },
	});
});

test("createCss takes style objects, not strings", () => {
	expect(createCss()).type.not.toBeCallableWith("red");
});

test("surface options accept condition resolvers", () => {
	expect(
		createDesignCss(examplePreset, { conditions: { dark: () => false } }),
	).type.toBeCallableWith();
});

test("cx merges canvas paint styles, arrays and falsy skips into a CanvasPaintStyle", () => {
	const cx = createCx();
	const box = dss({ $frame: { fill: "$gray-100" } });
	expect(cx(box, [box], undefined, null, false)).type.toBe<CanvasPaintStyle>();
});
