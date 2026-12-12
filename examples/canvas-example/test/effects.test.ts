/**
 * The paint effects effect-ui-canvas cf37061 added, written as plain CSS
 * through `createCss` and painted by Skia on a real host. Asserts pixels and
 * Yoga boxes, not style objects:
 *
 * - `box-shadow` paints outside the element's box (and not past its blur);
 * - `border: 2px dashed` leaves gaps along the edge a solid border fills;
 * - `text-transform: uppercase` is measured before layout: the box is as
 *   wide as the capitals;
 * - `border-radius` with four values cuts each corner by its own radius.
 */
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Canvas, CanvasHost } from "@neolectron/effect-ui-canvas";
import * as NodeGraphics from "@neolectron/effect-ui-canvas/node";
import { createCss } from "yumcss/canvas";
import { expect, test } from "vitest";

const WIDTH = 240;
const HEIGHT = 120;
const css = createCss();

const styles = css.create({
	page: { width: "240px", height: "120px", alignItems: "flex-start", backgroundColor: "#ffffff" },
	shadowed: {
		position: "absolute",
		left: "20px",
		top: "20px",
		width: "40px",
		height: "30px",
		backgroundColor: "#3182ce",
		boxShadow: "0 10px 0 0 #E53E3E",
	},
	dashed: {
		position: "absolute",
		left: "80px",
		top: "20px",
		width: "60px",
		height: "30px",
		border: "2px dashed #111827",
	},
	solid: {
		position: "absolute",
		left: "80px",
		top: "70px",
		width: "60px",
		height: "30px",
		border: "2px solid #111827",
	},
	corners: {
		position: "absolute",
		left: "160px",
		top: "20px",
		width: "60px",
		height: "60px",
		backgroundColor: "#111827",
		borderRadius: "0 20px 0 20px",
	},
	label: (transform: "none" | "uppercase") => ({
		position: "absolute",
		left: "20px",
		top: "80px",
		fontSize: "16px",
		color: "#111827",
		textTransform: transform,
	}),
});

const Message = UiSchema.TaggedEnum({ Set: { upper: Schema.Boolean } });

const make = (upper: boolean) =>
	Canvas.component({ name: "Effects", model: Schema.Boolean, message: Message }).make({
		init: () => upper,
		update: { Set: ($, { upper }) => $.set(upper) },
		view: (h, upper) =>
			h.box
				.style(styles.page)
				.children(
					h.box.style(styles.shadowed),
					h.box.style(styles.dashed),
					h.box.style(styles.solid),
					h.box.style(styles.corners),
					h.text.style(styles.label(upper ? "uppercase" : "none")).children("status ok"),
				),
	});

const paint = (upper: boolean) =>
	Effect.gen(function* () {
		const host = yield* CanvasHost.CanvasHost;
		yield* CanvasHost.mount(make(upper), {});
		yield* host.flush;
		const rgba = yield* host.snapshot;
		const page = host.root.children.find((c) => c._tag === "Element")!;
		const elements =
			page._tag === "Element" ? page.children.filter((c) => c._tag === "Element") : [];
		const label = elements.at(-1);
		return {
			rgba,
			labelWidth: label?._tag === "Element" ? label.box?.width : undefined,
			measure: (text: string) => {
				const ctx = host.surface.context;
				ctx.font = "normal normal 16px sans-serif";
				return Math.ceil(ctx.measureText(text).width);
			},
		};
	}).pipe(
		Effect.scoped,
		Effect.provide(
			CanvasHost.layer({ width: WIDTH, height: HEIGHT }).pipe(Layer.provide(NodeGraphics.layer())),
		),
		Effect.runPromise,
	);

const at = (rgba: Uint8ClampedArray, x: number, y: number) => {
	const i = (y * WIDTH + x) * 4;
	return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
};

test("box-shadow paints outside the box, offset by its y", async () => {
	const { rgba } = await paint(false);
	// The box is 20..60 × 20..50; its shadow is the same box 10 px lower.
	expect(at(rgba, 40, 30)).toEqual([49, 130, 206, 255]);
	expect(at(rgba, 40, 55)).toEqual([229, 62, 62, 255]);
	expect(at(rgba, 40, 59)).toEqual([229, 62, 62, 255]);
	expect(at(rgba, 40, 60)).toEqual([255, 255, 255, 255]);
	expect(at(rgba, 40, 18)).toEqual([255, 255, 255, 255]);
});

test("a dashed border leaves gaps a solid one fills", async () => {
	const { rgba } = await paint(false);
	const runs = (y: number) => {
		let count = 0;
		let inked = false;
		for (let x = 80; x < 140; x++) {
			const now = (at(rgba, x, y)[0] ?? 255) < 128;
			if (now && !inked) count++;
			inked = now;
		}
		return count;
	};
	expect(runs(70)).toBe(1);
	expect(runs(20)).toBeGreaterThan(3);
});

test("uppercase text is measured in capitals", async () => {
	const plain = await paint(false);
	const upper = await paint(true);
	expect(plain.labelWidth).toBe(plain.measure("status ok"));
	expect(upper.labelWidth).toBe(upper.measure("STATUS OK"));
	expect(upper.labelWidth).toBeGreaterThan(plain.labelWidth!);
});

test("four radii cut each corner by its own", async () => {
	const { rgba } = await paint(false);
	// 0 20px 0 20px: top-left and bottom-right square, the other two cut.
	expect(at(rgba, 160, 20)).toEqual([17, 24, 39, 255]);
	expect(at(rgba, 219, 79)).toEqual([17, 24, 39, 255]);
	expect(at(rgba, 219, 20)).toEqual([255, 255, 255, 255]);
	expect(at(rgba, 160, 79)).toEqual([255, 255, 255, 255]);
});
