/**
 * A Konva scene painted only from `styles.ts`, through `yumcss/canvas/konva`.
 * Konva has no layout engine, so the scene places nodes with x / y itself;
 * every look comes from the adapter's configs.
 */
import type KonvaNamespace from "konva";
import { konva } from "yumcss/canvas/konva";
import { styles } from "./styles.ts";

export const WIDTH = 280;
export const HEIGHT = 280;

/** Where the scene puts each element. */
export const at = {
	card: { x: 20, y: 20 },
	title: { x: 40, y: 44 },
	button: { x: 20, y: 172 },
	meter: { x: 20, y: 244 },
} as const;

export function paintScene(Konva: typeof KonvaNamespace) {
	const stage = new Konva.Stage({ width: WIDTH, height: HEIGHT });
	const layer = new Konva.Layer();
	stage.add(layer);
	layer.add(new Konva.Rect({ width: WIDTH, height: HEIGHT, fill: "#ffffff" }));

	const card = konva.toNative(styles.card);
	layer.add(new Konva.Rect({ ...card.box, ...at.card }));
	layer.add(new Konva.Rect({ ...card.border, ...at.card }));
	layer.add(new Konva.Text({ ...konva.toNative(styles.title).text, ...at.title, text: "yumcss" }));

	const native = konva.toNative(styles.button);
	const button = new Konva.Rect({ ...native.box, ...at.button });
	// Konva has no states: the adapter's attribute sets, from pointer events.
	button.on("pointerenter pointerup", () => button.setAttrs(native.hover!.box));
	button.on("pointerleave", () => button.setAttrs(native.box));
	button.on("pointerdown", () => button.setAttrs(native.active!.box));
	layer.add(button);

	layer.add(new Konva.Rect({ ...konva.toNative(styles.meter).box, ...at.meter }));
	layer.draw();
	return { stage, layer, button };
}
