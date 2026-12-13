/**
 * The looks of the Konva scene, as plain CSS properties lowered by
 * `yumcss/canvas` to the canvas paint format. The same style objects feed
 * any canvas library through its adapter; `scene.ts` reads them into Konva.
 */
import { createCss } from "yumcss/canvas";

const css = createCss();

export const styles = css.create({
	card: {
		width: "240px",
		height: "120px",
		backgroundColor: "#1e293b",
		// Per-corner radii: 24 px top-left and bottom-right, 4 px the others.
		borderRadius: "24px 4px",
		border: "4px dashed #f59e0b",
		// A crisp shadow 12 px below: outside the box, so it shows under it.
		boxShadow: "0 12px 0 #ef4444",
	},
	title: {
		color: "#ffffff",
		fontFamily: "Inter",
		fontSize: "24px",
		fontWeight: "700",
		lineHeight: "32px",
		letterSpacing: "1px",
	},
	// `_hover` / `_active` become `hover` / `active` paint states; the Konva
	// adapter returns them as attribute sets for pointer events.
	button: {
		width: "120px",
		height: "40px",
		backgroundColor: "#3b82f6",
		borderRadius: "8px",
		boxShadow: "0 4px 0 #0f172a",
		_hover: { backgroundColor: "#2563eb" },
		_active: { backgroundColor: "#1e40af", boxShadow: "none" },
	},
	meter: {
		width: "200px",
		height: "12px",
		borderRadius: "9999px",
		background: "linear-gradient(90deg, #22c55e, #3b82f6)",
	},
});
