---
"yumcss": minor
---

`yumcss/canvas` gains `createCss()`, the `css.create()` shape of
`yumcss/react-strict-dom`: plain CSS properties lowered to effect-ui-canvas
`.style()` objects, with `css(...)`, `css.create({...})` (style functions
included) and `css.raw(...)`. It is now the documented way to style a canvas
app; `createDesignCss` lowers the design vocabulary through the same backend.

The canvas backend now maps what effect-ui-canvas cf37061 draws: 2–4 value and
per-corner `borderRadius`, `dashed`/`dotted` borders, `outline*`, `boxShadow`
and `textShadow` lists, radial and conic gradients, `textTransform`,
`textDecoration`, `fontStyle`, `visibility`, `display: none`, `aspectRatio`,
`alignContent`, `boxSizing`, `direction`, `objectFit` and `objectPosition`;
`_hover`/`_active` can carry `boxShadow` and `outlineColor`. What the canvas
cannot draw still throws, naming the property. `CanvasCssFn` now types
`createCss`; the design function's type is `CanvasDesignCssFn`.
