// yumcss/canvas: CSS style objects → effect-ui-canvas style objects, plus cx.
import { createCss, createCx } from "../../src/canvas.ts";

const css = createCss();

export const styles = css.create({
	button: {
		backgroundColor: "red",
		padding: "4px",
		boxShadow: "0 1px 2px #000",
		_hover: { backgroundColor: "blue" },
	},
});
export const b = createCx()(styles.button);
