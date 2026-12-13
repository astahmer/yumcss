// yumcss/canvas/konva: CSS style objects → canvas paint styles → Konva configs.
import { createCss } from "../../src/canvas.ts";
import { konva } from "../../src/canvas-konva.ts";

const css = createCss();

export const button = konva.toNative(
	css({
		width: "96px",
		height: "32px",
		backgroundColor: "red",
		borderRadius: "4px",
		boxShadow: "0 1px 2px #000",
		_hover: { backgroundColor: "blue" },
	}),
);
