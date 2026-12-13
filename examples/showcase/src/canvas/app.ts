/**
 * Canvas target — the shared base vocabulary through `yumcss/canvas`, in the
 * canvas paint format, painted by Konva through `yumcss/canvas/konva`. Canvas
 * keeps fill, padding and (like web/native) the corner-radius extensions;
 * `_dark` resolves when the scene is made. Canvas text does not inherit, so
 * each label takes the shared `$text` module itself.
 *
 * Konva has no layout engine: the scene places nodes itself, reading the
 * format's `layout` (Yoga terms) for the padding, and hands Konva the paint
 * with the box size it computed. Any canvas library with an adapter reads the
 * same styles.
 */
import type KonvaNamespace from "konva";
import { createDesignCss, type CanvasPaintStyle } from "yumcss/canvas";
import { konva } from "yumcss/canvas/konva";
import { examplePreset } from "@yumcss/example-preset";
import { body, bodyCorners, header, headerCorners, status } from "../shared-styles.ts";

export const WIDTH = 184;
export const HEIGHT = 120;
const ROW = 36;

export const makeStyles = (dark = false) => {
	const dss = createDesignCss(examplePreset, { conditions: { dark: () => dark } });
	return {
		header: dss(header, headerCorners),
		headerText: dss({ $text: header.$text }),
		status: dss(status),
		body: dss(body, bodyCorners),
		bodyText: dss({ $text: body.$text }),
	};
};

/** The paint of `style` on a box this size: the layout is the scene's to apply. */
const sized = ({ layout: _layout, ...paint }: CanvasPaintStyle, width: number, height: number) =>
	konva.toNative({ ...paint, layout: { width, height } });

export function paintShowcase(Konva: typeof KonvaNamespace, dark = false) {
	const styles = makeStyles(dark);
	const stage = new Konva.Stage({ width: WIDTH, height: HEIGHT });
	const layer = new Konva.Layer();
	stage.add(layer);
	const width = WIDTH - 4;
	const rows = [
		{ box: styles.header, text: styles.headerText, label: "canvas header" },
		{ box: styles.status, text: undefined, label: "canvas status" },
		{ box: styles.body, text: styles.bodyText, label: "canvas body" },
	] as const;
	const placed = rows.map((row, index) => {
		const at = { x: 2, y: 2 + index * (ROW + 2) };
		const pad = row.box.layout ?? {};
		const text = {
			x: at.x + (pad.paddingLeft ?? 0),
			y: at.y + (pad.paddingTop ?? 0),
		};
		layer.add(new Konva.Rect({ ...sized(row.box, width, ROW).box, ...at }));
		layer.add(
			new Konva.Text({
				...(row.text === undefined ? {} : konva.toNative(row.text).text),
				...text,
				text: row.label,
			}),
		);
		return { box: { ...at, width, height: ROW }, text };
	});
	layer.draw();
	return { layer, styles, header: placed[0]!, status: placed[1]!, body: placed[2]! };
}
