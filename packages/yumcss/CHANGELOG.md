# yumcss

## 0.2.6

### Patch Changes

- [`ee12657`](https://github.com/astahmer/yumcss/commit/ee1265712174d2e3b6678571b7e77bcbe07e8a02) Thanks [@astahmer](https://github.com/astahmer)! - Production builds are faster on large projects, with the same generated styles. One large app's Vite build went from 8.6 s on 0.2.5 to 6.1 s (medians of six alternating builds on a 12-core Linux machine).

  - Files that merely contain the text `css` or a backslash are no longer parsed. Only files whose imports can reach a CSS source are.
  - The parser's syntax tree is read straight from its memory instead of through JSON, on 64-bit Linux and macOS with Node 22 or later. This reserves 6 GiB of address space, not memory; where that is refused, the build falls back to JSON with the same output. Windows keeps the JSON path.
  - Each pass over a file visits only the kinds of syntax it needs instead of the whole file.
  - Recording where each style was written no longer recounts the lines of the whole file for every style.

## 0.2.5

### Patch Changes

- [`5ae9942`](https://github.com/astahmer/yumcss/commit/5ae9942d9913959ad76d1ec97ae156b6f847f5b6) Thanks [@astahmer](https://github.com/astahmer)! - Production builds spend much less time in the Vite plugin: a file's styles are extracted right after its transform, while its parse is still cached, and work only hot updates need is skipped. The emitted CSS and JavaScript are unchanged.

- [`015f6c1`](https://github.com/astahmer/yumcss/commit/015f6c19f6ad0c382fef87054a15363837997648) Thanks [@astahmer](https://github.com/astahmer)! - The Vite plugin walks a parsed file faster and asks which constants are safe to fold once per file instead of once per pass. The emitted CSS and JavaScript are unchanged.

- [`de34e6d`](https://github.com/astahmer/yumcss/commit/de34e6d1035930f52813251720d3d56184a98b68) Thanks [@astahmer](https://github.com/astahmer)! - Walk each parsed file once: the Vite plugin's passes over one file now replay the first walk instead of traversing the same program again.

## 0.2.4

### Patch Changes

- [#16](https://github.com/astahmer/yumcss/pull/16) [`d6e51a1`](https://github.com/astahmer/yumcss/commit/d6e51a159ea2786ad968e66e998a617d9aea8e24) Thanks [@OzakIOne](https://github.com/OzakIOne)! - Fix typing for selectors and conditions nested inside each other on open and record-typed preset configs, and add `@starting-style` to `AnySelector`.

## 0.2.3

### Patch Changes

- Style constants re-exported through a barrel (`export { x } from "./constants"` or `export * from "./constants"`) now emit CSS and fold to the same classes as direct imports, and the stylesheet refreshes when the defining file changes.

## 0.2.2

### Patch Changes

- [`4b83fff`](https://github.com/astahmer/yumcss/commit/4b83ffffb90b79412fe1fe364279fd7e5c72f9a7) Thanks [@astahmer](https://github.com/astahmer)! - Fix imported literal style objects whose values reference same-module constants (spreads or template interpolation): their nested-rule properties now emit CSS and fold at build time instead of being silently dropped, and a spread marked static that cannot be evaluated keeps a residual instead of vanishing.

- [#13](https://github.com/astahmer/yumcss/pull/13) [`dd56098`](https://github.com/astahmer/yumcss/commit/dd560986e5d59f3cb7e79e5220f5c97c260d8425) Thanks [@OzakIOne](https://github.com/OzakIOne)! - `yumcssExtractVite` takes `onMissingExtraction: "warn" | "error" | "off"` (default `"warn"`, the current behaviour). `"error"` fails the build after listing every `css.class(...)` call site in the file whose arguments cannot be extracted, instead of printing one warning line per site that is easy to lose in a build log. A non-extractable call site produces a class name with no CSS rule, so a monorepo that shares style objects across packages wants `"error"`.

## 0.2.1

### Patch Changes

- [#9](https://github.com/astahmer/yumcss/pull/9) [`5f6ec75`](https://github.com/astahmer/yumcss/commit/5f6ec750eb0235fc0731ababf5d29e11ac3f8c71) Thanks [@neolectron](https://github.com/neolectron)! - `yumcssExtractVite` and `yumcssUnpluginCss.vite` now scan Vite's resolved `root` instead of `process.cwd()` when `root` is not set. Builds started from another folder (for example a monorepo root) no longer pick up unrelated projects' `css()` calls and fail with `Unknown condition`.

## 0.2.0

### Minor Changes

- [#7](https://github.com/astahmer/yumcss/pull/7) [`762afdd`](https://github.com/astahmer/yumcss/commit/762afdd397ea23743eebff4de7ff19ed549fcff5) Thanks [@neolectron](https://github.com/neolectron)! - Add `yumcss/canvas`, a style backend for canvas-drawn UI. Its `createCss()`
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

## 0.1.4

### Patch Changes

- [`71363e4`](https://github.com/astahmer/yumcss/commit/71363e4c81b0285679beb9084e24825c8187bdc9) Thanks [@astahmer](https://github.com/astahmer)! - Fold `css.class()` / `css()` calls whose style constant is nested inside another constant written with `as const` or `satisfies`. A shape such as `const press = { phone: touchTarget, touch: touchTarget } as const` used in a multi-argument `css.class(base, press, sizeMd, …)` keeps its classes at build time again, instead of shipping the `css()` runtime and warning `Cannot statically extract css.class argument` at every call site.

## 0.1.3

### Patch Changes

- [`c250346`](https://github.com/astahmer/yumcss/commit/c250346b7615648b1aa713089b78d4c2e152abb4) Thanks [@astahmer](https://github.com/astahmer)! - Fold `css.class()` / `css()` calls whose style constant also has read-only uses in the module (spread into another style, nested as a condition value, read as a member, or shadowed by a same-name parameter). Only a mutation of the constant, or a value that is not statically resolvable, keeps the call at runtime and warns at `file:line`.

## 0.1.2

### Patch Changes

- [`25b8a5d`](https://github.com/astahmer/yumcss/commit/25b8a5d106fe65fc55fb6f5fb0b64f9e94c2ef89) Thanks [@astahmer](https://github.com/astahmer)! - Extract CSS for exported literal constants and named constants imported from relative modules. Vite now warns with the file and line when a `css.class` argument cannot be resolved statically.

## 0.1.0

### Minor Changes

- [`70bc179`](https://github.com/astahmer/yumcss/commit/70bc17988ce63d2f092e85e1607460512cf46dab) Thanks [@astahmer](https://github.com/astahmer)! - Release preparation: publishable package metadata (files/engines/repository/license),
  changesets wiring, provenance-enabled publish workflow, pack-smoke tests. No runtime changes.

### Patch Changes

- [`5dd25e9`](https://github.com/astahmer/yumcss/commit/5dd25e962eace16a83c2d0057c1334886f4f2c09) Thanks [@astahmer](https://github.com/astahmer)! - Fix `define.preset`'s optional `web` type and the Vite plugin's HMR filter.

  `define.preset` without its third (`web`) argument now returns `web?: never` instead of `web?: undefined`, so `createCss(preset)` compiles under `exactOptionalPropertyTypes` and styles keep their token and property checks. The shipped presets declared the same `web?: undefined` and were rejected the same way.

  `yumcssExtractVite` and `yumcssUnpluginCss` now only push a stylesheet HMR update for a file their `include`/`exclude` scans. Writing a screenshot, a SQLite database or a README no longer reloads the sheet in every open page; edits to a preset or `css.ts` composition still reload it through the existing composition branch.

- [`a5c9674`](https://github.com/astahmer/yumcss/commit/a5c9674996bb24f81fe9fd5dbfac1914fb58b466) Thanks [@astahmer](https://github.com/astahmer)! - Complete the CSS-in-JS pivot foundations with shared source scanning, explicit
  Panda discovery stages, target-aware semantic lowerings, validator evidence,
  and additional ecosystem migration adapters and fixtures.

- [`c2baca5`](https://github.com/astahmer/yumcss/commit/c2baca5270778bc18aee6d9b3d67474252a2a9d4) Thanks [@astahmer](https://github.com/astahmer)! - Reload CSS compositions correctly when the YumCSS scan root differs from the Vite project root, such as in a monorepo. Vite resolves both the initial composition dependency graph and subsequent preset reloads relative to its own root.
