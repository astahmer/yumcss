/**
 * Canvas parity leg — the SAME shared vocabulary (src/shared-styles.ts)
 * painted by effect-ui-canvas (Skia, headless). Asserts the values the web,
 * native and tui legs assert: $blue-500 header fill (#3182ce), corners lg as
 * an 8px radius, pad [4, 8] as a 4px top / 8px left inset, and the `_dark`
 * resolver flipping status from $gray-100 to $gray-900.
 */
import { Effect, Layer } from "effect";
import { CanvasHost } from "@neolectron/effect-ui-canvas";
import * as NodeGraphics from "@neolectron/effect-ui-canvas/node";
import { expect, test } from "vitest";
import { makeApp } from "../src/canvas/app.ts";

const WIDTH = 184;
const HEIGHT = 120;

type Host = CanvasHost.CanvasHost["Service"];
type HostElement = Host["root"];

const boxes = (root: HostElement): HostElement[] => {
	const out: HostElement[] = [];
	const walk = (element: HostElement) => {
		out.push(element);
		for (const child of element.children) if (child._tag === "Element") walk(child);
	};
	walk(root);
	return out.filter((element) => element.tag === "box");
};

type Box = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

/** Paint once and copy what the assertions need: boxes are cleared on unmount. */
const render = (dark: boolean) =>
	Effect.gen(function* () {
		const host = yield* CanvasHost.CanvasHost;
		yield* CanvasHost.mount(makeApp(dark), {});
		yield* host.flush;
		const [, header, status] = boxes(host.root);
		const headerText = header!.children.find((child) => child._tag === "Element")!;
		return {
			rgba: yield* host.snapshot,
			header: { ...header!.box! } as Box,
			headerText: { ...headerText.box! } as Box,
			status: { ...status!.box! } as Box,
		};
	}).pipe(
		Effect.scoped,
		Effect.provide(
			CanvasHost.layer({ width: WIDTH, height: HEIGHT }).pipe(Layer.provide(NodeGraphics.layer())),
		),
		Effect.runPromise,
	);

const rgb = (rgba: Uint8ClampedArray, x: number, y: number) => {
	const at = (Math.floor(y) * WIDTH + Math.floor(x)) * 4;
	return `#${[rgba[at], rgba[at + 1], rgba[at + 2]].map((channel) => channel!.toString(16).padStart(2, "0")).join("")}`;
};

test("shared $blue-500 header, lg corners and [4, 8] padding paint on canvas", async () => {
	const { rgba, header, headerText } = await render(false);
	expect(rgb(rgba, header.x + 2, header.y + header.height / 2)).toBe("#3182ce");
	// corners lg = 8px: the header's own corner pixel is left unpainted.
	expect(rgba[(header.y * WIDTH + header.x) * 4 + 3]).toBe(0);
	expect(headerText.x - header.x).toBe(8);
	expect(headerText.y - header.y).toBe(4);
});

test("_dark flips the shared status from $gray-100 to $gray-900", async () => {
	const light = await render(false);
	const dark = await render(true);
	expect(rgb(light.rgba, light.status.x + 1, light.status.y + 1)).toBe("#f3f4f6");
	expect(rgb(dark.rgba, dark.status.x + 1, dark.status.y + 1)).toBe("#111827");
});
