---
"yumcss": minor
---

Add `yumcss/canvas`, a style backend for
[effect-ui-canvas](https://github.com/neolectron/effect-ui-canvas). Its
`createCss()` has the `css.create()` shape of `yumcss/react-strict-dom`: plain
CSS properties and shorthands go in, effect-ui-canvas `.style()` objects come
out, through `css(...)`, `css.create({...})` (style functions included) and
`css.raw(...)`.

```ts
import { createCss } from "yumcss/canvas";

const css = createCss();
const styles = css.create({
	button: {
		padding: "8px 16px",
		border: "1px solid #63b3ed",
		backgroundColor: "#3182ce",
		_hover: { backgroundColor: "#2b6cb0" },
	},
});
// h.box.style(styles.button)
```

Lengths become pixel numbers, and `_hover` / `_active` become effect-ui-canvas's
native `hover` / `active` paint states. Supported: flex layout, sizes, per-side
padding and margin, gaps, `zIndex`, colours and linear, radial and conic
gradients, 1–4 value and per-corner `borderRadius`, solid, dashed and dotted
borders, `outline*`, `boxShadow` (including `inset`) and `textShadow` lists,
font size, weight, family and style, CSS line heights, letter spacing,
`textTransform`, `textDecoration`, `visibility`, `display: none`,
`aspectRatio`, `alignContent`, `boxSizing`, `direction`, `objectFit` and
`objectPosition`. Anything the canvas cannot draw (transforms, filters, grid,
per-side border widths…) throws, naming the property. `createDesignCss` is
also exported and lowers the design vocabulary through the same backend.
