/**
 * `src/styles.ts` is written with `createCss` (plain CSS properties); the
 * same looks written in the design vocabulary with `createDesignCss` and the
 * shared preset lower to the very same canvas style objects. So the pixels
 * the e2e test asserts hold for both entry points.
 */
import { createDesignCss } from "yumcss/canvas";
import { examplePreset } from "@yumcss/example-preset";
import { expect, test } from "vitest";
import { styles } from "../src/styles.ts";

const dss = createDesignCss(examplePreset);

test("each createCss style equals its design-vocabulary twin", () => {
	expect(styles).toEqual({
		card: dss({
			$frame: { fill: "$gray-900", w: "320px", h: "160px", pad: 16, corners: "lg" },
			$layout: { flow: "stackY", gap: 12 },
		}),
		title: dss({ $text: { color: "$white", size: "lg", weight: "bold" } }),
		button: dss({
			$frame: { fill: "$blue-500", pad: [8, 16], corners: "md", border: "$blue-300" },
			$layout: { flow: "stackX", align: "center" },
			_hover: { $frame: { fill: "$blue-600" } },
			_active: { $frame: { fill: "$blue-800" } },
		}),
		label: dss({ $text: { color: "$white", size: "sm", weight: "semibold" } }),
		meter: dss({ $frame: { fill: ["$blue-500", "$red-500"], h: "8px", corners: "full" } }),
	});
});
