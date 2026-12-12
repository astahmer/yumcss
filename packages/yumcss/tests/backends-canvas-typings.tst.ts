/**
 * Type-level contract of the `yumcss/canvas` surface — the canvas twin of
 * backends-opentui-typings.tst.ts. Same typed design vocabulary; the result
 * is typed as `CanvasStyle`, a structural mirror of effect-ui-canvas's style
 * props (the real `.style()` assignability is checked in
 * examples/canvas-example, which depends on effect-ui-canvas).
 */
import { expect, test } from "tstyche";
import {
	createCss,
	createCx,
	createDesignCss,
	type CanvasBackground,
	type CanvasBoxShadow,
	type CanvasStyle,
} from "yumcss/canvas";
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

test("the resolved artifact is a CanvasStyle with typed state paint", () => {
	const style = dss({ $frame: { fill: "$gray-100" } });
	expect(style).type.toBe<CanvasStyle>();
	expect(style.padding).type.toBe<
		number | readonly [number, number] | readonly [number, number, number, number] | undefined
	>();
	expect(style.lineHeight).type.toBe<number | `${number}px` | "normal" | undefined>();
	expect(style.letterSpacing).type.toBe<number | `${number}em` | undefined>();
	expect(style.marginInline).type.toBe<number | "auto" | undefined>();
	expect(style.paddingBlock).type.toBe<number | undefined>();
	expect(style.zIndex).type.toBe<number | undefined>();
	expect(style.hover?.background).type.toBe<CanvasBackground | undefined>();
	expect(style.boxShadow).type.toBe<ReadonlyArray<CanvasBoxShadow> | undefined>();
	expect(style.borderRadius).type.toBe<
		| number
		| readonly [number, number]
		| readonly [number, number, number]
		| readonly [number, number, number, number]
		| undefined
	>();
	expect(style.objectPosition).type.toBe<
		readonly [number | `${number}%`, number | `${number}%`] | undefined
	>();
});

test("design case, decoration, 2–4 corners and border styles are accepted", () => {
	expect(dss).type.toBeCallableWith({
		$frame: { corners: ["lg", 0, "md"], border: { color: "$gray-200", style: "dashed" } },
		$text: { case: "upper", decoration: "underline" },
	});
});

test("createCss takes CSS properties, states included, and returns a CanvasStyle", () => {
	const css = createCss();
	expect(css).type.toBeCallableWith(
		{ backgroundColor: "#3b82f6", padding: "8px 16px", _hover: { backgroundColor: "#2563eb" } },
		false,
		null,
		undefined,
	);
	expect(css({ color: "red" })).type.toBe<CanvasStyle>();
	expect(css.raw({ color: "red" })).type.not.toBe<CanvasStyle>();
	const styles = css.create({
		card: { boxShadow: "0 4px 12px rgb(0 0 0 / 0.3)" },
		bar: (percent: number) => ({ width: `${percent}%` }),
	});
	expect(styles.card).type.toBe<CanvasStyle>();
	expect(styles.bar).type.toBe<(percent: number) => CanvasStyle>();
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

test("cx merges canvas styles, arrays and falsy skips into a CanvasStyle", () => {
	const cx = createCx();
	const box = dss({ $frame: { fill: "$gray-100" } });
	expect(cx(box, [box], undefined, null, false)).type.toBe<CanvasStyle>();
});
