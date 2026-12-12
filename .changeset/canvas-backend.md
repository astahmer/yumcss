---
"yumcss": minor
---

Add `yumcss/canvas`: the design vocabulary lowered to
[effect-ui-canvas](https://github.com/neolectron/effect-ui-canvas) `.style()`
objects. Lengths become pixel numbers, `_hover` / `_active` become its native
`hover` / `active` paint states, and anything the canvas cannot express throws.
Per-side and logical padding and margin (`padX`/`padY`), row and column gaps
(`gapX`/`gapY`), `zIndex` (`z`), letter spacing and unitless line-height
tokens (`$text.spacing`) lower to effect-ui-canvas's own props.
