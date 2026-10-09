---
"yumcss": patch
---

Fix `define.preset`'s optional `web` type and the Vite plugin's HMR filter.

`define.preset` without its third (`web`) argument now returns `web?: never` instead of `web?: undefined`, so `createCss(preset)` compiles under `exactOptionalPropertyTypes` and styles keep their token and property checks. The shipped presets declared the same `web?: undefined` and were rejected the same way.

`yumcssExtractVite` and `yumcssUnpluginCss` now only push a stylesheet HMR update for a file their `include`/`exclude` scans. Writing a screenshot, a SQLite database or a README no longer reloads the sheet in every open page; edits to a preset or `css.ts` composition still reload it through the existing composition branch.
