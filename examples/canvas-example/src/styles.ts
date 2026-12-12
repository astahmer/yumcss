/**
 * Every look in the canvas app, from the shared example preset through
 * `yumcss/canvas`: tokens in, effect-ui-canvas style objects out. The view
 * (`app.ts`) sets no style of its own.
 */
import { createDesignCss } from "yumcss/canvas";
import { examplePreset } from "@yumcss/example-preset";

const dss = createDesignCss(examplePreset);

export const styles = {
	card: dss({
		$frame: { fill: "$gray-900", w: "320px", h: "160px", pad: 16, corners: "lg" },
		$layout: { flow: "stackY", gap: 12 },
	}),
	title: dss({ $text: { color: "$white", size: "lg", weight: "bold" } }),
	// `_hover` / `_active` lower to effect-ui-canvas's native paint states.
	button: dss({
		$frame: { fill: "$blue-500", pad: [8, 16], corners: "md", border: "$blue-300" },
		$layout: { flow: "stackX", align: "center" },
		_hover: { $frame: { fill: "$blue-600" } },
		_active: { $frame: { fill: "$blue-800" } },
	}),
	label: dss({ $text: { color: "$white", size: "sm", weight: "semibold" } }),
	meter: dss({ $frame: { fill: ["$blue-500", "$red-500"], h: "8px", corners: "full" } }),
};
