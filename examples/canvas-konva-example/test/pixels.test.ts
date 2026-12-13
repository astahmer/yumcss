/**
 * The scene painted by real Konva (`konva/napi-backend`: Skia through
 * @napi-rs/canvas, in Node), asserting painted pixels, not configs:
 *
 * - colours, per-corner radii, the dashed border's dashes and gaps, a
 *   shadow outside the box, text, a linear gradient's ends;
 * - hover / active after Konva pointer events, through the adapter's
 *   attribute sets, and back.
 *
 * `CANVAS_SCREENSHOTS=1` (the `screenshot` script) also writes the frames
 * to `screenshots/`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { GlobalFonts } from "@napi-rs/canvas";
import Konva from "konva";
import "konva/napi-backend";
import { beforeAll, describe, expect, test } from "vitest";
import { at, HEIGHT, paintScene, WIDTH } from "../src/scene.ts";

type Rgba = readonly [number, number, number, number];
type Layer = ReturnType<typeof paintScene>["layer"];

beforeAll(() => {
	// No system fonts in CI images we can count on: register Inter by path.
	GlobalFonts.registerFromPath(
		createRequire(import.meta.url).resolve(
			"@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
		),
		"Inter",
	);
});

const hex = (color: string): Rgba => {
	const value = Number.parseInt(color.slice(1), 16);
	return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
};

const frame = (layer: Layer) => {
	const data = layer.getContext().getImageData(0, 0, WIDTH, HEIGHT).data;
	const pixel = (x: number, y: number): Rgba => {
		const index = (y * WIDTH + x) * 4;
		return [data[index]!, data[index + 1]!, data[index + 2]!, data[index + 3]!];
	};
	const png = () =>
		Buffer.from(layer.getCanvas().toDataURL("image/png", 1).split(",")[1]!, "base64");
	return { pixel, png };
};

const near = (actual: Rgba, expected: Rgba, tolerance = 3) =>
	actual.every((channel, index) => Math.abs(channel - expected[index]!) <= tolerance);

const WHITE = hex("#ffffff");
const CARD = hex("#1e293b");
const AMBER = hex("#f59e0b");
const RED = hex("#ef4444");

const screenshot = (name: string, png: Uint8Array) => {
	if (process.env.CANVAS_SCREENSHOTS !== "1") return;
	mkdirSync(new URL("../screenshots/", import.meta.url), { recursive: true });
	writeFileSync(new URL(`../screenshots/${name}.png`, import.meta.url), png);
};

describe("a yumcss style painted by Konva", () => {
	test("background, per-corner radii, dashed border, outer shadow", () => {
		const { layer } = paintScene(Konva);
		const { pixel, png } = frame(layer);
		screenshot("konva", png());
		const { x, y } = at.card;
		expect(pixel(x + 120, y + 60)).toEqual(CARD);
		// 24 px top-left corner: its corner pixel is outside the arc; the 4 px
		// top-right one cuts less, so 5 px in from that corner is painted.
		expect(pixel(x + 1, y + 1)).toEqual(WHITE);
		expect(near(pixel(x + 235, y + 5), CARD) || near(pixel(x + 235, y + 5), AMBER)).toBe(true);
		expect(pixel(x + 5, y + 5)).toEqual(WHITE);
		// The 4 px border lies inside the box (its outer edge on the box's edge):
		// the row 1 px inside the top edge has 12 px dashes, and 12 px gaps that
		// show the background, which CSS paints under the whole border box.
		const row = Array.from({ length: 160 }, (_, index) => pixel(x + 40 + index, y + 1));
		const dashes = row.filter((color) => near(color, AMBER)).length;
		const gaps = row.filter((color) => near(color, CARD)).length;
		expect(dashes).toBeGreaterThan(60);
		expect(gaps).toBeGreaterThan(60);
		// Nothing above the box: the border does not straddle its edge.
		expect(pixel(x + 120, y - 1)).toEqual(WHITE);
		// The crisp shadow 12 px down shows below the box, not above it.
		expect(pixel(x + 120, y + 120 + 6)).toEqual(RED);
		expect(pixel(x + 120, y + 120 + 13)).toEqual(WHITE);
	});

	test("text: white glyphs in its line box, none outside", () => {
		const { layer } = paintScene(Konva);
		const { pixel } = frame(layer);
		const { x, y } = at.title;
		let glyphs = 0;
		for (let dy = 0; dy < 32; dy++)
			for (let dx = 0; dx < 110; dx++) if (near(pixel(x + dx, y + dy), WHITE, 8)) glyphs++;
		expect(glyphs).toBeGreaterThan(150);
		// "yumcss" at 24 px bold with 1 px tracking ends well before 110 px.
		for (let dy = 0; dy < 32; dy++) expect(near(pixel(x + 130, y + dy), CARD)).toBe(true);
	});

	test("linear-gradient(90deg) runs left to right", () => {
		const { layer } = paintScene(Konva);
		const { pixel } = frame(layer);
		const left = pixel(at.meter.x + 8, at.meter.y + 6);
		const right = pixel(at.meter.x + 192, at.meter.y + 6);
		expect(left[1]).toBeGreaterThan(left[2]); // green end
		expect(right[2]).toBeGreaterThan(right[1]); // blue end
		expect(pixel(at.meter.x, at.meter.y)).toEqual(WHITE); // the 9999px radius rounds the end
	});

	test("hover and active after pointer events, then back", () => {
		const { layer, button } = paintScene(Konva);
		const centre = () => frame(layer).pixel(at.button.x + 60, at.button.y + 20);
		const shadow = () => frame(layer).pixel(at.button.x + 60, at.button.y + 42);
		expect(centre()).toEqual(hex("#3b82f6"));
		expect(shadow()).toEqual(hex("#0f172a"));
		button.fire("pointerenter");
		layer.draw();
		expect(centre()).toEqual(hex("#2563eb"));
		screenshot("konva-hover", frame(layer).png());
		button.fire("pointerdown");
		layer.draw();
		expect(centre()).toEqual(hex("#1e40af"));
		// `_active: { boxShadow: "none" }` removes the shadow.
		expect(shadow()).toEqual(WHITE);
		button.fire("pointerup");
		layer.draw();
		expect(centre()).toEqual(hex("#2563eb"));
		expect(shadow()).toEqual(hex("#0f172a"));
		button.fire("pointerleave");
		layer.draw();
		expect(centre()).toEqual(hex("#3b82f6"));
	});
});
