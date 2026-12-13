/**
 * Canvas parity leg — the SAME shared vocabulary (src/shared-styles.ts) in the
 * canvas paint format, painted by Konva (Skia via @napi-rs/canvas, headless).
 * Asserts the values the web, native and tui legs assert: $blue-500 header
 * fill (#3182ce), corners lg as an 8px radius, pad [4, 8] as a 4px top / 8px
 * left inset, and the `_dark` resolver flipping status from $gray-100 to
 * $gray-900 — first in the format, then in pixels.
 */
import Konva from "konva";
import "konva/napi-backend";
import { expect, test } from "vitest";
import { HEIGHT, makeStyles, paintShowcase, WIDTH } from "../src/canvas/app.ts";

const rgb = (layer: ReturnType<typeof paintShowcase>["layer"], x: number, y: number) => {
	const data = layer.getContext().getImageData(0, 0, WIDTH, HEIGHT).data;
	const at = (y * WIDTH + x) * 4;
	return {
		hex: `#${[data[at], data[at + 1], data[at + 2]].map((channel) => channel!.toString(16).padStart(2, "0")).join("")}`,
		alpha: data[at + 3],
	};
};

test("the shared vocabulary in the canvas paint format", () => {
	const { header, status } = makeStyles(false);
	expect(header.background).toBe("#3182ce");
	expect(header.radius).toEqual([8, 8, 8, 8]);
	expect(header.layout).toEqual({
		paddingTop: 4,
		paddingRight: 8,
		paddingBottom: 4,
		paddingLeft: 8,
	});
	expect(header.color).toBe("#ffffff");
	expect(status.background).toBe("#f3f4f6");
	expect(makeStyles(true).status.background).toBe("#111827");
});

test("shared $blue-500 header, lg corners and [4, 8] padding paint with Konva", () => {
	const { layer, header } = paintShowcase(Konva);
	expect(rgb(layer, header.box.x + 2, header.box.y + header.box.height / 2).hex).toBe("#3182ce");
	// corners lg = 8px: the header's own corner pixel is left unpainted.
	expect(rgb(layer, header.box.x, header.box.y).alpha).toBe(0);
	expect(header.text.x - header.box.x).toBe(8);
	expect(header.text.y - header.box.y).toBe(4);
});

test("_dark flips the shared status from $gray-100 to $gray-900", () => {
	const light = paintShowcase(Konva, false);
	const dark = paintShowcase(Konva, true);
	expect(rgb(light.layer, light.status.box.x + 1, light.status.box.y + 1).hex).toBe("#f3f4f6");
	expect(rgb(dark.layer, dark.status.box.x + 1, dark.status.box.y + 1).hex).toBe("#111827");
});
