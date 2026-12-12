/**
 * Every look in the canvas app, written as plain CSS properties and lowered
 * by `yumcss/canvas`'s `createCss` to effect-ui-canvas style objects. The
 * view (`app.ts`) sets no style of its own. The values are the shared example
 * preset's tokens ($gray-900, $blue-500, the lg radius…): test/styles.test.ts
 * proves each style equals the design-vocabulary one, so the pixels are the
 * same either way.
 */
import { createCss } from "yumcss/canvas";

const css = createCss();

export const styles = css.create({
	card: {
		display: "flex",
		flexDirection: "column",
		gap: "12px",
		width: "320px",
		height: "160px",
		padding: "16px",
		borderRadius: "8px",
		backgroundColor: "#111827",
	},
	title: { color: "#ffffff", fontSize: "18px", fontWeight: "700" },
	// `_hover` / `_active` lower to effect-ui-canvas's native paint states.
	button: {
		display: "flex",
		flexDirection: "row",
		justifyContent: "center",
		alignItems: "center",
		padding: "8px 16px",
		borderRadius: "6px",
		border: "1px solid #63b3ed",
		backgroundColor: "#3182ce",
		_hover: { backgroundColor: "#2b6cb0" },
		_active: { backgroundColor: "#2a4365" },
	},
	label: { color: "#ffffff", fontSize: "14px", fontWeight: "600" },
	meter: {
		height: "8px",
		borderRadius: "9999px",
		background: "linear-gradient(135deg, #3182ce, #E53E3E)",
	},
});
