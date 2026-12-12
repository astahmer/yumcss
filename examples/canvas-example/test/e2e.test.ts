/**
 * E2E for examples/canvas-example: the yumcss-styled component mounted on a
 * real effect-ui-canvas host (Skia via @napi-rs/canvas), asserting painted
 * pixels, not style objects:
 *
 * - token colours from the shared preset are what the canvas paints
 *   ($gray-900 card, $blue-500 button, $blue-300 border, gradient ends);
 * - `_hover` paints $blue-600 after `host.pointer("move", …)`, `_active`
 *   $blue-800 while pressed, and the click still reaches the handler;
 * - lengths from tokens land as pixels in the Yoga layout.
 *
 * `CANVAS_SCREENSHOTS=1` (the `screenshot` script) also writes the rest and
 * hover frames to `screenshots/`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { Effect, Layer } from "effect";
import { CanvasHost } from "@neolectron/effect-ui-canvas";
import * as NodeGraphics from "@neolectron/effect-ui-canvas/node";
import { describe, expect, test } from "vitest";
import { App } from "../src/app.ts";

const WIDTH = 320;
const HEIGHT = 160;

type Box = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};
type HostElement = CanvasHost.CanvasHost["Service"]["root"];

const hex = (color: string): readonly [number, number, number] => {
	const value = Number.parseInt(color.slice(1), 16);
	return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

const pixel = (rgba: Uint8ClampedArray, x: number, y: number) => {
	const at = (Math.floor(y) * WIDTH + Math.floor(x)) * 4;
	return [rgba[at], rgba[at + 1], rgba[at + 2]] as const;
};

/** Every element under the root, depth first, with its laid-out box. */
const elements = (
	root: HostElement,
): Array<{ tag: string; box: Box; declared: Record<string, unknown> }> => {
	const out: Array<{ tag: string; box: Box; declared: Record<string, unknown> }> = [];
	const walk = (element: HostElement) => {
		if (element.box !== undefined)
			out.push({ tag: element.tag, box: element.box, declared: element.declared });
		for (const child of element.children) if (child._tag === "Element") walk(child);
	};
	walk(root);
	return out;
};

const run = <A>(body: (host: CanvasHost.CanvasHost["Service"]) => Effect.Effect<A, unknown>) =>
	Effect.gen(function* () {
		const host = yield* CanvasHost.CanvasHost;
		yield* CanvasHost.mount(App, {});
		yield* host.flush;
		return yield* body(host);
	}).pipe(
		Effect.scoped,
		Effect.provide(
			CanvasHost.layer({ width: WIDTH, height: HEIGHT }).pipe(Layer.provide(NodeGraphics.layer())),
		),
		Effect.runPromise,
	);

/** The button label's text. */
const labelOf = (root: HostElement): string | undefined => {
	const texts: string[] = [];
	const walk = (element: HostElement) => {
		for (const child of element.children)
			if (child._tag === "Text") texts.push(child.text);
			else walk(child);
	};
	walk(root);
	return texts.find((text) => text.startsWith("Pressed"));
};

const findBoxes = (host: CanvasHost.CanvasHost["Service"]) => {
	const all = elements(host.root);
	const boxes = all.filter((element) => element.tag === "box");
	const card = boxes[0]!;
	const button = boxes.find((element) => element.declared.hover !== undefined)!;
	const meter = boxes.at(-1)!;
	return { card, button, meter };
};

const screenshot = (name: string, png: Uint8Array) => {
	if (process.env.CANVAS_SCREENSHOTS !== "1") return;
	const directory = new URL("../screenshots/", import.meta.url);
	mkdirSync(directory, { recursive: true });
	writeFileSync(new URL(name, directory), png);
};

describe("canvas-example on a real effect-ui-canvas host", () => {
	test("tokens lower to pixel lengths in the Yoga layout", async () => {
		const { card, button, meter } = await run((host) => Effect.succeed(findBoxes(host)));
		// w/h "320px"/"160px" → 320 × 160; pad 16 → 16 px inset.
		expect(card.box).toEqual({ x: 0, y: 0, width: 320, height: 160 });
		expect(button.box.x).toBe(16);
		expect(button.box.width).toBe(320 - 2 * 16);
		// h "8px" meter, stretched to the padded width.
		expect(meter.box.height).toBe(8);
		expect(meter.box.width).toBe(288);
	});

	test("the preset's token colours are what the canvas paints", async () => {
		const { rgba, boxes, png } = await run((host) =>
			Effect.gen(function* () {
				return { rgba: yield* host.snapshot, boxes: findBoxes(host), png: yield* host.png };
			}),
		);
		screenshot("canvas-example.png", png);
		const { card, button, meter } = boxes;
		// $gray-900 card, sampled in the padding.
		expect(pixel(rgba, card.box.x + 8, card.box.y + card.box.height / 2)).toEqual(hex("#111827"));
		// $blue-500 button fill, left of its label.
		expect(pixel(rgba, button.box.x + 8, button.box.y + button.box.height / 2)).toEqual(
			hex("#3182ce"),
		);
		// $blue-300 1px border (drawn inset), on the button's top edge.
		expect(pixel(rgba, button.box.x + button.box.width / 2, button.box.y)).toEqual(hex("#63b3ed"));
		// Gradient ends: $blue-500 → $red-500 at 135deg, nearly pure at the extremes.
		const start = pixel(rgba, meter.box.x + 4, meter.box.y + 4);
		const end = pixel(rgba, meter.box.x + meter.box.width - 4, meter.box.y + 4);
		expect(start[2]).toBeGreaterThan(start[0]!); // blue-dominant
		expect(end[0]).toBeGreaterThan(end[2]!); // red-dominant
		// The lg radius (8px) leaves the surface's corner pixel unpainted.
		expect(rgba[3]).toBe(0);
		expect(rgba[(8 * WIDTH + 8) * 4 + 3]).toBe(255);
	});

	test("_hover paints $blue-600 under the pointer, _active $blue-800 while pressed", async () => {
		const result = await run((host) =>
			Effect.gen(function* () {
				const { button } = findBoxes(host);
				const x = button.box.x + 8;
				const y = button.box.y + button.box.height / 2;
				const rest = pixel(yield* host.snapshot, x, y);
				host.pointer("move", x, y);
				yield* host.flush;
				const hovered = pixel(yield* host.snapshot, x, y);
				const hoverPng = yield* host.png;
				host.pointer("down", x, y);
				yield* host.flush;
				const pressed = pixel(yield* host.snapshot, x, y);
				host.pointer("up", x, y);
				yield* host.flush;
				const released = pixel(yield* host.snapshot, x, y);
				host.pointer("leave", x, y);
				yield* host.flush;
				const left = pixel(yield* host.snapshot, x, y);
				return { rest, hovered, pressed, released, left, hoverPng };
			}),
		);
		screenshot("canvas-example-hover.png", result.hoverPng);
		expect(result.rest).toEqual(hex("#3182ce"));
		expect(result.hovered).toEqual(hex("#2b6cb0"));
		expect(result.pressed).toEqual(hex("#2a4365"));
		expect(result.released).toEqual(hex("#2b6cb0"));
		expect(result.left).toEqual(hex("#3182ce"));
	});

	test("the click reaches the component: the label counts presses", async () => {
		const label = await run((host) =>
			Effect.gen(function* () {
				const { button } = findBoxes(host);
				const x = button.box.x + 8;
				const y = button.box.y + button.box.height / 2;
				host.pointer("down", x, y);
				host.pointer("up", x, y);
				// The click is a message: let effect/ui run `update` and commit the view.
				for (let tick = 0; tick < 50 && labelOf(host.root) === "Pressed 0×"; tick++) {
					yield* Effect.yieldNow;
					yield* host.flush;
				}
				return labelOf(host.root);
			}),
		);
		expect(label).toBe("Pressed 1×");
	});
});
