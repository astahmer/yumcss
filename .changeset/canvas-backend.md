---
"yumcss": minor
---

Add `yumcss/canvas`, a style backend for canvas-drawn UI. Its `createCss()`
has the `css.create()` shape of `yumcss/react-strict-dom`: plain CSS
properties and shorthands go in, and the **canvas paint format** comes out, a
library-neutral style object yumcss owns (`CanvasPaintStyle`, version
`yumcss.canvas-paint/1`): pixel numbers, colours, gradient and shadow objects,
four corner radii, resolved text values, Yoga layout under `layout`, and
paint-only `hover` / `active` states.

```ts
import { createCss } from "yumcss/canvas";
import { konva } from "yumcss/canvas/konva";

const css = createCss();
const styles = css.create({
	button: {
		width: "120px",
		height: "40px",
		border: "1px solid #63b3ed",
		backgroundColor: "#3182ce",
		_hover: { backgroundColor: "#2b6cb0" },
	},
});
const { box, border, hover } = konva.toNative(styles.button); // Konva.Rect configs
```

A canvas library reads the format through a `CanvasAdapter` (an id, a
capability per paint feature, `toNative`); `defineCanvasAdapter` refuses what
the library cannot draw before mapping, and `createCanvasAdapterRegistry`
holds adapters by id. `yumcss/canvas/konva` is built in (Konva is an optional
peer, types only): native `Rect` / `Text` / `Path` configs, borders inside the
box as in CSS, `hover` / `active` as attribute sets for pointer events, and
refusals for what Konva cannot draw (conic gradients, shadow lists, spread,
inset shadows, outlines, layout beyond width and height). Anything the format
cannot carry (transforms, filters, grid, per-side border widths…) throws,
naming the property. `createDesignCss` is also exported and lowers the design
vocabulary through the same backend.
