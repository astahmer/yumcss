// yumcss/canvas: design vocabulary → effect-ui-canvas style objects, plus cx.
import { createCx, createDesignCss } from "../../src/canvas.ts";
import { fixturePreset } from "./fixture-preset.ts";

const css = createDesignCss(fixturePreset);

export const a = css({
	$frame: { fill: "red.500", pad: "4px" },
	_hover: { $frame: { fill: "red.600" } },
});
export const b = createCx()(a);
