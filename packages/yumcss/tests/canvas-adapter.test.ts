/**
 * The canvas adapter contract (plans/062): feature detection over the paint
 * format, capability enforcement before an adapter maps, and the registry,
 * proven with a minimal fake adapter registered without touching yumcss.
 */
import { describe, expect, test } from "vitest";
import {
	CANVAS_PAINT_FEATURES,
	CANVAS_PAINT_FORMAT,
	type CanvasAdapter,
	type CanvasAdapterCapabilities,
	type CanvasPaintFeature,
	canvasPaintFeatures,
	createCanvasAdapterRegistry,
	createCss,
	defineCanvasAdapter,
} from "../src/canvas.ts";
import { konva } from "../src/canvas-konva.ts";

const css = createCss();

/** Every feature at one level, then some overridden. */
const capabilities = (
	level: "exact" | "unsupported",
	overrides: Partial<Record<CanvasPaintFeature, "exact" | "partial" | "unsupported">> = {},
): CanvasAdapterCapabilities => ({
	schema: "yumcss.canvas-adapter-capabilities/1",
	format: CANVAS_PAINT_FORMAT,
	features: {
		...(Object.fromEntries(CANVAS_PAINT_FEATURES.map((feature) => [feature, level])) as Record<
			CanvasPaintFeature,
			"exact"
		>),
		...overrides,
	},
});

/** A fake library that paints solid boxes and nothing else: `{ color }`. */
const fake: CanvasAdapter<{ color?: string }> = defineCanvasAdapter({
	id: "solid-boxes",
	capabilities: capabilities("unsupported", { background: "exact" }),
	toNative: (style) => ({ color: style.background as string | undefined }),
});

describe("canvasPaintFeatures", () => {
	test("names each feature a style uses, with the keys, states included", () => {
		const style = css({
			background: "linear-gradient(red, blue)",
			border: "2px dashed red",
			borderRadius: "4px",
			boxShadow: "0 1px 2px red, inset 0 0 0 1px blue",
			padding: "4px",
			fontSize: "12px",
			letterSpacing: "1px",
			textShadow: "0 1px red",
			_hover: { backgroundColor: "red", opacity: "0.5" },
		});
		expect(Object.fromEntries(canvasPaintFeatures(style))).toEqual({
			"linear-gradient": ["background"],
			border: ["borderWidth", "borderColor"],
			"border-pattern": ["borderStyle"],
			radius: ["radius"],
			shadow: ["shadows"],
			"shadow-list": ["shadows"],
			"shadow-spread": ["shadows"],
			"inset-shadow": ["shadows"],
			text: ["fontSize"],
			"letter-spacing": ["letterSpacing"],
			"text-shadow": ["textShadows"],
			// Resolved styles are frozen with their keys sorted.
			layout: [
				"layout.paddingBottom",
				"layout.paddingLeft",
				"layout.paddingRight",
				"layout.paddingTop",
			],
			states: ["hover"],
			background: ["hover.background"],
			opacity: ["hover.opacity"],
		});
	});

	test("a solid border, no shadow and no spread are no feature of their own", () => {
		const features = canvasPaintFeatures(
			css({ border: "1px solid red", boxShadow: "none", outline: "1px solid red" }),
		);
		expect([...features.keys()]).toEqual(["border", "outline"]);
	});
});

describe("defineCanvasAdapter", () => {
	test("maps what the library declares it draws", () => {
		expect(fake.toNative(css({ backgroundColor: "red" }))).toEqual({ color: "red" });
	});

	test("refuses every unsupported feature before mapping, naming feature, library and keys", () => {
		expect(() => fake.toNative(css({ backgroundColor: "red", padding: "4px" }))).toThrow(
			"yumcss/canvas/solid-boxes: layout is not supported by solid-boxes (layout.paddingBottom, layout.paddingLeft, layout.paddingRight, layout.paddingTop)",
		);
		expect(() => fake.toNative(css({ _hover: { backgroundColor: "red" } }))).toThrow(
			/states is not supported by solid-boxes \(hover\)/,
		);
		expect(() => fake.toNative(css({ background: "radial-gradient(red, blue)" }))).toThrow(
			/radial-gradient is not supported/,
		);
	});

	test("an adapter for another format version is refused at definition", () => {
		expect(() =>
			defineCanvasAdapter({
				id: "future",
				capabilities: {
					...capabilities("exact"),
					format: "yumcss.canvas-paint/2" as typeof CANVAS_PAINT_FORMAT,
				},
				toNative: () => ({}),
			}),
		).toThrow(/reads yumcss.canvas-paint\/2, not yumcss.canvas-paint\/1/);
	});
});

describe("createCanvasAdapterRegistry", () => {
	test("a fake adapter registers next to Konva; ids keep registration order", () => {
		const registry = createCanvasAdapterRegistry([konva, fake]);
		expect(registry.ids).toEqual(["konva", "solid-boxes"]);
		expect(registry.get("solid-boxes")).toBe(fake);
		const style = css({ width: "10px", height: "10px", backgroundColor: "red" });
		expect(registry.get("konva").toNative(style)).toEqual({
			box: { width: 10, height: 10, fill: "red" },
		});
	});

	test("duplicate ids, unknown ids and other format versions throw", () => {
		expect(() => createCanvasAdapterRegistry([fake, fake])).toThrow(
			/"solid-boxes" is registered twice/,
		);
		expect(() => createCanvasAdapterRegistry([fake]).get("pixi")).toThrow(
			/no adapter "pixi" \(registered: solid-boxes\)/,
		);
		expect(() =>
			createCanvasAdapterRegistry([
				{
					...fake,
					capabilities: { ...fake.capabilities, format: "x" as typeof CANVAS_PAINT_FORMAT },
				},
			]),
		).toThrow(/reads x, not yumcss.canvas-paint\/1/);
	});
});
