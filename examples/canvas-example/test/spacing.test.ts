/**
 * The spacing, stacking and text-spacing tokens on a real effect-ui-canvas
 * host: `padX`/`padY` (logical padding), `gapX`/`gapY` (column/row gaps), `z`
 * (paint order among siblings) and `$text.spacing` (a unitless line-height
 * token as a multiple of the font size, an `em` letter-spacing token). Asserts
 * Yoga boxes and painted pixels, not style objects.
 */
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Canvas, CanvasHost } from "@neolectron/effect-ui-canvas";
import * as NodeGraphics from "@neolectron/effect-ui-canvas/node";
import { createCx, createDesignCss } from "yumcss/canvas";
import { examplePreset } from "@yumcss/example-preset";
import { expect, test } from "vitest";

const WIDTH = 200;
const HEIGHT = 160;
const dss = createDesignCss(examplePreset);
const cx = createCx();

const tile = dss({ $frame: { fill: "$blue-500", w: "20px", h: "10px" } });
const styles = {
	// Children keep their own width, so text measures as wide as its line.
	page: cx(dss({ $frame: { w: "200px", h: "160px" } }), { alignItems: "flex-start" }),
	// Wrapping row: 3 tiles fit per line of 80 - 2 × 8 px.
	grid: dss({
		$frame: { w: "80px", pad: "2px", padX: "8px", padY: "4px" },
		$layout: { flow: "stackX", wrap: true, gap: "1px", gapX: "2px", gapY: "6px" },
	}),
	// Sized by its content: padX on both sides, gapX between the tiles.
	row: dss({
		$frame: { pad: "2px", padX: "8px" },
		$layout: { flow: "stackX", gap: "1px", gapX: "2px" },
	}),
	// Two overlapping squares: the earlier sibling paints on top through `z`.
	red: cx(dss({ $frame: { fill: "$red-500", w: "20px", h: "20px", z: 1 } }), {
		position: "absolute",
		left: 120,
		top: 0,
	}),
	blue: cx(dss({ $frame: { fill: "$blue-500", w: "20px", h: "20px" } }), {
		position: "absolute",
		left: 130,
		top: 0,
	}),
	plain: dss({ $text: { size: "base", color: "$gray-900" } }),
	loose: dss({ $text: { size: "base", color: "$gray-900", spacing: { line: "loose" } } }),
	wide: dss({ $text: { size: "base", color: "$gray-900", spacing: { letter: "widest" } } }),
};

const App = Canvas.component({
	name: "Spacing",
	model: Schema.Null,
	message: UiSchema.TaggedEnum({ Noop: {} }),
}).make({
	init: () => null,
	update: { Noop: ($) => $.set(null) },
	view: (h) =>
		h.box
			.style(styles.page)
			.children(
				h.box.style(styles.grid).children(...[0, 1, 2, 3].map(() => h.box.style(tile))),
				h.box.style(styles.row).children(h.box.style(tile), h.box.style(tile)),
				h.box.style(styles.red),
				h.box.style(styles.blue),
				h.text.style(styles.plain).children("Spacing"),
				h.text.style(styles.loose).children("Spacing"),
				h.text.style(styles.wide).children("Spacing"),
			),
});

type HostElement = CanvasHost.CanvasHost["Service"]["root"];
const childElements = (element: HostElement): HostElement[] =>
	element.children.filter((child): child is HostElement => child._tag === "Element");

const render = Effect.gen(function* () {
	const host = yield* CanvasHost.CanvasHost;
	yield* CanvasHost.mount(App, {});
	yield* host.flush;
	const page = childElements(host.root)[0]!;
	const [grid, row, red, blue, plain, loose, wide] = childElements(page);
	return {
		rgba: yield* host.snapshot,
		tiles: childElements(grid!).map((element) => ({ ...element.box! })),
		grid: { ...grid!.box! },
		row: { ...row!.box! },
		red: { ...red!.box! },
		blue: { ...blue!.box! },
		plain: { ...plain!.box! },
		loose: { ...loose!.box! },
		wide: { ...wide!.box! },
	};
}).pipe(
	Effect.scoped,
	Effect.provide(
		CanvasHost.layer({ width: WIDTH, height: HEIGHT }).pipe(Layer.provide(NodeGraphics.layer())),
	),
	Effect.runPromise,
);

const rgb = (rgba: Uint8ClampedArray, x: number, y: number) => {
	const at = (y * WIDTH + x) * 4;
	return `#${[rgba[at], rgba[at + 1], rgba[at + 2]].map((channel) => channel!.toString(16).padStart(2, "0")).join("")}`;
};

test("padX/padY override pad per axis, gapX/gapY override gap per axis", async () => {
	const { tiles, grid, row } = await render;
	// padX 8 on the left and the right, pad's 2 above and below.
	expect(row).toMatchObject({ width: 8 + 20 + 2 + 20 + 8, height: 2 + 10 + 2 });
	// padY 4 on top, padX 8 on the left (not pad's 2).
	expect(tiles[0]).toEqual({ x: grid.x + 8, y: grid.y + 4, width: 20, height: 10 });
	// gapX 2 between columns, gapY 6 between rows (not gap's 1).
	expect(tiles[1]!.x - (tiles[0]!.x + 20)).toBe(2);
	expect(tiles[3]!.y - (tiles[0]!.y + 10)).toBe(6);
	// padY 4 at the bottom too: two rows of 10, one gap of 6.
	expect(grid.height).toBe(4 + 10 + 6 + 10 + 4);
});

test("z paints an earlier sibling over a later one", async () => {
	const { rgba, red, blue } = await render;
	expect(blue.x).toBeLessThan(red.x + red.width);
	// In the overlap, $red-500 (z: 1) shows over $blue-500.
	expect(rgb(rgba, blue.x + 2, 10)).toBe("#e53e3e");
	expect(rgb(rgba, blue.x + 15, 10)).toBe("#3182ce");
});

test("a unitless line-height token multiplies the font size; an em letter spacing widens", async () => {
	const { plain, loose, wide } = await render;
	// "loose" = 2 → 2 × 16 px per line; the default is 1.25 × 16 = 20.
	expect(plain.height).toBe(20);
	expect(loose.height).toBe(32);
	// "widest" = 0.1em → 1.6 px after each of the 7 letters.
	expect(wide.width - plain.width).toBeGreaterThanOrEqual(Math.floor(7 * 1.6));
	expect(wide.width - plain.width).toBeLessThanOrEqual(Math.ceil(7 * 1.6) + 1);
});
