# Style backends — one design system, every target

Status as of 2026-12-13 (plan [021](./plans/021-multi-target-backends.md),
steps 1–6 landed; canvas emits the library-neutral canvas paint format of
plan [062](./plans/062-canvas-paint-format.md)). This is the design note for
the `StyleBackend` layer and the user-facing guide to the non-web targets.

## Why

yumcss's differentiator is the design layer: a typed, token-constrained
vocabulary (~30 Figma-style props, `$frame`/`$layout`/`$text`) resolved
against DTCG tokens. Until now everything downstream of it assumed the
terminal artifact was **CSS class names plus a stylesheet** — which locked
the whole layer to the web. React Native apps, terminal (OpenTUI) apps and
canvas-drawn UI could not reuse any of it, and the existing solutions for
getting Tailwind-shaped styling onto those targets fork the API or compile
class strings at runtime.

The fix is not another port of the API. It is moving the target-specific
part to exactly one place: what a _resolved style declaration_ becomes.

## The layering

```
design vocabulary  css() / createDesignCss()   ← frozen core API, unchanged
  → resolveDesignStyle()      tokens resolved against the preset
  → flat style IR             Record<string, string>, condition-nested keys
  → StyleBackend              ← the new seam: IR → whatever the target consumes
       ├─ css           class names + stylesheet (atom registry + vite extract)
       ├─ react-native  registered style objects on the RN `style` prop
       ├─ opentui       plain style objects on OpenTUI's `style` prop
       └─ canvas        the canvas paint format → any canvas library's adapter
```

Everything upstream of a backend is target-independent: the vocabulary, DTCG
token resolution (`design/resolve.ts`), condition flattening and `cx`
semantics. A backend lowers **one flattened declaration at a time** and owns
its artifact registry. Policy violations throw — a silently dead style is
never acceptable.

### The IR contract

The IR is today's flat style object, pinned by `FlatStyleIR`
(`src/backends/types.ts`) and `tests/backends-ir.test.ts`:

- keys are `prop` or condition-nested `_cond__prop`, `__`-separated,
  **outermost condition first**: `_hover___dark__color` (inner conditions
  keep their `_`, so the separator run between them is three underscores);
- values are already token-resolved — a backend never sees `$surface`,
  only the concrete value;
- produced by the owned flattener: nested objects/arrays flatten,
  `null`/empty entries disappear.

## Targets

| Backend         | Export                | Terminal artifact                        | Unit policy                                                             |
| --------------- | --------------------- | ---------------------------------------- | ----------------------------------------------------------------------- |
| `css` (default) | `yumcss/css`          | class strings + generated stylesheet     | CSS units verbatim                                                      |
| `react-native`  | `yumcss/react-native` | registered style objects (`style` prop)  | automatic: px → unitless dp numbers, rem × 16                           |
| `opentui`       | `yumcss/opentui`      | plain style objects (`style` prop)       | declared-with-default: cells = round(px / cellSize), cellSize default 4 |
| `canvas`        | `yumcss/canvas`       | `CanvasPaintStyle` (canvas paint format) | automatic: px → pixel numbers, rem × 16; `%`/`auto` only in `layout`    |

Selection is per-module via subpath imports — a module graph should not mix
targets, two css instances cannot fight over one registry, and existing web
apps change nothing (zero-churn: the subpaths are purely additive).

### React Native

```ts
import { createDesignCss, createCx } from "yumcss/react-native";
import { examplePreset } from "./yumcss.preset";

// Lengths become unitless dp numbers ("20px" -> 20, "0.5rem" -> 8).
// Shorthand lists split per side / corner like CSS.
const dss = createDesignCss(examplePreset, {
	dark: () => useColorScheme().scheme === "dark",
});
const cx = createCx();

const styles = {
	card: dss({
		$frame: { fill: "$gray-100", corners: "lg", pad: [4, 8] },
		_dark: { $frame: { fill: "$gray-800" } },
	}),
};
// <View style={styles.card} />
```

Identical styles resolve to **the same object reference** (hash-keyed
registry), so list rendering and memoization see stable identity. `cx`
merges last-wins per property and returns one registered merged object —
matching the eager conflict resolution the web `cx()` has always had.

### OpenTUI

```ts
import { createDesignCss, createCx } from "yumcss/opentui";
import { examplePreset } from "./yumcss.preset";

// Lengths quantize to terminal cells: round(px / cellSize), cellSize 4 by
// default ("20px" -> 5 cells); override with { cellSize: 8 }. Hex colors
// pass through. CSS border shorthands expand to { border: true } +
// borderColor — OpenTUI borders are boolean, one cell thick.
const dss = createDesignCss(examplePreset);
const cx = createCx();

const panel = dss({
	$frame: { fill: "$gray-900", corners: "lg", pad: [1, 2] },
});
// <box style={panel}>…</box>
```

Same skeleton, same registry guarantees, same `cx` merge semantics as RN;
only the value/unit policy differs. Terminals own fonts, so
typography-shape props (`fontSize`, `fontFamily`, …) refuse loudly instead
of emitting dead styles.

### Canvas (the canvas paint format)

```ts
import { createCss } from "yumcss/canvas";
import { konva } from "yumcss/canvas/konva";

// Plain CSS properties, the same shape as yumcss/react-strict-dom's createCss.
const css = createCss();
const styles = css.create({
	button: {
		width: "120px",
		height: "40px",
		backgroundColor: "#3b82f6",
		borderRadius: "6px",
		boxShadow: "0 4px 12px rgb(0 0 0 / 0.3)",
		_hover: { backgroundColor: "#2563eb" },
		_active: { backgroundColor: "#1e40af" },
	},
});
// styles.button: a CanvasPaintStyle any canvas library can read
// → { background: "#3b82f6", radius: [6, 6, 6, 6], shadows: [{ x: 0, y: 4, blur: 12, spread: 0,
//     color: "rgb(0 0 0 / 0.3)", inset: false }], layout: { width: 120, height: 40 },
//     hover: { background: "#2563eb" }, active: { background: "#1e40af" } }
const button = konva.toNative(styles.button); // { box: Konva.RectConfig, hover, active }
```

`css(...styles)` skips falsy styles, merges the rest last-wins, then lowers
them; `css.create({...})` lowers each named style once (a function's result
on each call); `css.raw(...)` returns the merged CSS before lowering.
`createDesignCss(preset)` lowers the design vocabulary (`$frame`, `$text`…)
through the same backend, for a design system shared with other targets
(`examples/showcase`); `createCx()` merges lowered styles.

The artifact is the **canvas paint format** (`CanvasPaintStyle`, version
`yumcss.canvas-paint/1`, design note [plans/062](./plans/062-canvas-paint-format.md)):
CSS resolved into values a canvas renderer uses without parsing CSS. yumcss
owns and documents it and imports no canvas library. Its rules:

- pixels as numbers; `%` and `auto` only in `layout`, where Yoga takes them;
- colours are one CSS `<color>` token as authored (never `currentColor`,
  `var()`, a list);
- no shorthands and no precedence: every key is one longhand, so a state or a
  later style applies by a plain spread, `layout` one level down;
- composite values are one value: a gradient, `radius`, `shadows`, a tagged
  `lineHeight` / `letterSpacing` replace whole;
- layout is grouped under `layout`, in Yoga's terms with every edge resolved,
  so a library without a layout engine rejects it or hands it to one.

The format is closed, so this backend is an **allow-list**: each IR property
below has one declared lowering and anything else throws. (RN and OpenTUI
deny-list because their style props are open.)

| IR property                                                                                                                                                                       | format key                                                   | lowering                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `width` `height` `min*` `max*` `flexBasis`                                                                                                                                        | `layout.*`                                                   | px → number, rem × 16, `"N%"`, `"auto"`                                                                                                                                                                                                                                                                          |
| `padding` `margin`, their sides, `paddingInline` (`padX`) `paddingBlock` (`padY`) `marginInline` `marginBlock`                                                                    | `layout.paddingTop` … `layout.marginLeft`                    | 1–4 values in CSS order spread to the four sides; a logical pair sets both its sides (two differing values throw: which is the start depends on the direction); margins take `"auto"`                                                                                                                            |
| `gap` `rowGap` `columnGap`                                                                                                                                                        | `layout.rowGap` `layout.columnGap`                           | pixel numbers; `gap: <row> [<column>]`                                                                                                                                                                                                                                                                           |
| `top` `right` `bottom` `left`                                                                                                                                                     | `layout.*`                                                   | pixel numbers                                                                                                                                                                                                                                                                                                    |
| `display` `position` `flexDirection` `flexWrap` `flexGrow` `flexShrink` `alignItems` `alignSelf` `alignContent` `justifyContent` `aspectRatio` `boxSizing` `direction` `overflow` | `layout.*`                                                   | Yoga's literals (`display`: `flex` / `none`); `aspectRatio` `<n>` or `<n> / <m>`                                                                                                                                                                                                                                 |
| `backgroundColor`, `background`, `backgroundImage`                                                                                                                                | `background`                                                 | one colour, or `{ kind: "linear", angle, stops }`, `{ kind: "radial", shape, size, center, stops }`, `{ kind: "conic", from, center, stops }`, CSS's defaults filled in; stops `{ offset 0..1, color }` placed as CSS places missing ones. `repeating-*`, elliptical radii, corner `to` sides and px stops throw |
| `borderRadius` (`$frame.corners`), `borderTopLeftRadius` …                                                                                                                        | `radius`                                                     | always `[topLeft, topRight, bottomRight, bottomLeft]`; unset corners are 0, a state's unset corners are the element's; `%` and `/` throw                                                                                                                                                                         |
| `border` (`$frame.border`), `borderWidth` `borderStyle` `borderColor`                                                                                                             | `borderWidth` `borderStyle` `borderColor`                    | each as given; no style is solid; `none` → `borderWidth: 0`; `double`/`groove`/… and keyword widths throw                                                                                                                                                                                                        |
| `outline`, its longhands, `outlineOffset`                                                                                                                                         | `outlineWidth` `outlineStyle` `outlineColor` `outlineOffset` | as `border`, the style required (CSS draws no outline without one)                                                                                                                                                                                                                                               |
| `boxShadow`                                                                                                                                                                       | `shadows`                                                    | `[{ x, y, blur, spread, color, inset }]`, every field resolved, the first on top; `none` → `[]`; a colour is required                                                                                                                                                                                            |
| `textShadow`                                                                                                                                                                      | `textShadows`                                                | `[{ x, y, blur, color }]`                                                                                                                                                                                                                                                                                        |
| `color` `fill` `stroke` `textDecorationColor`                                                                                                                                     | same                                                         | one colour                                                                                                                                                                                                                                                                                                       |
| `fontSize` `fontFamily` `fontStyle` `textAlign` `textTransform` (`$text.case`) `whiteSpace` `textOverflow` `visibility`                                                           | same                                                         | pixels / string / literals                                                                                                                                                                                                                                                                                       |
| `fontWeight`                                                                                                                                                                      | `fontWeight`                                                 | a number: `normal` 400, `bold` 700                                                                                                                                                                                                                                                                               |
| `lineHeight` (`$text.spacing`)                                                                                                                                                    | `lineHeight`                                                 | `{ multiple }` (unitless, `em`, `%`), `{ px }` (px, rem), or `"normal"`: a multiple follows a later `fontSize`                                                                                                                                                                                                   |
| `letterSpacing`                                                                                                                                                                   | `letterSpacing`                                              | pixels, or `{ em }`; `normal` → 0                                                                                                                                                                                                                                                                                |
| `lineClamp` `WebkitLineClamp`                                                                                                                                                     | `maxLines`                                                   | a positive integer                                                                                                                                                                                                                                                                                               |
| `textDecoration` `textDecorationLine` `textDecorationStyle`                                                                                                                       | `textDecoration` `textDecorationColor`                       | one of `none`, `underline`, `line-through`, solid; others throw                                                                                                                                                                                                                                                  |
| `opacity` `zIndex` (`$frame.z`)                                                                                                                                                   | same                                                         | unitless number; integer                                                                                                                                                                                                                                                                                         |
| `strokeWidth` `strokeLinecap` `strokeLinejoin`                                                                                                                                    | `strokeWidth` `lineCap` `lineJoin`                           | vector paint                                                                                                                                                                                                                                                                                                     |
| `objectFit` `objectPosition`                                                                                                                                                      | same                                                         | `contain`/`cover`/`fill`; a one- or two-value position → `[x, y]`                                                                                                                                                                                                                                                |
| everything else (`backdropFilter` (`blurBg`), `filter`, `transform`, per-side border widths and styles, grid, `cursor`, …)                                                        | —                                                            | throws `property "…" has no canvas paint format representation`                                                                                                                                                                                                                                                  |

Inside one `css(...)` call the cascade is CSS's: a later longhand overrides
an earlier shorthand (`{ borderRadius: "8px", borderTopLeftRadius: "2px" }` →
`radius: [2, 8, 8, 8]`). `cx` merges already-lowered styles per format key
(`layout`, `hover` and `active` key by key); a composite value replaces whole,
so to cascade one corner over another style's radius, pass both to `css(...)`.

Conditions:

| IR key                       | canvas                                          |
| ---------------------------- | ----------------------------------------------- |
| `_hover__<prop>`             | `hover: { <paint> }`                            |
| `_active__<prop>`            | `active: { <paint> }` (over `hover`)            |
| `_dark__…` (any other)       | resolver like RN, else throws                   |
| `_hover___active__…`         | throws (one state per declaration)              |
| non-paint prop under a state | throws (`padding` cannot change under `_hover`) |

A state carries paint only: `background`, `borderColor`, `radius`, `opacity`,
`color`, `fill`, `stroke`, `shadows`, `outlineColor`. States repaint, they
never re-lay out.

#### Adapters: one format, any canvas library

A canvas library reads the format through a `CanvasAdapter`: an `id`, a
`capabilities` declaration (`exact` / `partial` / `unsupported` for each of
the format's features: gradients by kind, border patterns, shadow lists,
spread, inset shadows, outlines, text effects, layout, states…) and
`toNative(style)`. `defineCanvasAdapter` refuses every feature marked
`unsupported` before mapping (`yumcss/canvas/konva: inset-shadow is not
supported by konva (shadows)`); `canvasPaintFeatures(style)` lists what a
style uses; `createCanvasAdapterRegistry([...])` holds adapters by id. A
library may ship its own adapter, type-only on `yumcss/canvas`.

`yumcss/canvas/konva` is the built-in one (Konva ≥ 10, an optional peer, types
only). It returns native configs, one node per thing Konva paints: `box`
(`Konva.Rect`: fill, gradients, `cornerRadius`, shadow), `border` (a second
`Konva.Rect`, stroke only, inset by half its width so the border lies inside
the box as in CSS, with the background under its dash gaps), `text`
(`Konva.Text`) and `path` (`Konva.Path`).

| Konva          | supports                                                                                                                                                                                 | rejects (throws)                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| fill           | colours; linear and radial gradients (radial ellipses through `fillRadialGradientScale`), given the box size in pixels                                                                   | conic gradients; gradients without `layout.width` / `layout.height` in pixels                           |
| border, radius | solid, dashed (3 × width), dotted (round, a width apart); per-corner radii                                                                                                               | a border without the box size in pixels                                                                 |
| shadows        | one outer shadow, colour in a form Konva parses (hex, `rgb()`, `hsl()`, names)                                                                                                           | shadow lists, spread, `inset`, other colour forms (Konva would drop the shadow silently)                |
| text           | font, weight + style in `fontStyle`, `lineHeight` as a multiple, `letterSpacing` in pixels, align, underline / line-through, one text shadow, wrapping, ellipsis, `maxLines` as a height | `text-transform`, `textDecorationColor`, text-shadow lists; `em` / px values without `fontSize`         |
| other          | opacity (per node), visibility, vector `fill` / `stroke`                                                                                                                                 | outlines, `zIndex` (Konva's is a sibling index), `objectFit`                                            |
| layout         | `layout.width` / `layout.height` in pixels → the nodes' `width` / `height`                                                                                                               | every other layout key: Konva has no layout engine; lay out with your own (the format is in Yoga terms) |
| states         | `hover` / `active` as complete attribute sets for `setAttrs` from pointer events                                                                                                         | —                                                                                                       |

## Condition policy (strict)

Conditions are preset-declared (`_hover`, `_dark`, …) and flattened into IR
keys before any backend sees them. On object backends a condition only
applies if you provide a resolver:

```ts
createDesignCss(preset, { dark: () => scheme === "dark" });
```

- `_dark` participates when the resolver returns `true`; re-resolve when the
  scheme changes and the object updates.
- Any condition without a resolver **throws at resolve time**
  (`condition "_hover" is not supported by this target`). No build-time
  folding in v1 — that needs build integration we are deliberately
  deferring. Loud beats silently dead.

The web css backend is unchanged: conditions stay in class names and the
stylesheet handles them natively.

## What stays web-only

- `tw()` — its semantics are class-string-shaped by definition; faking that
  on other targets is someone else's pain.
- Runtime theme switching via CSS custom properties — vars are a stylesheet
  concept. Non-web targets share tokens through the same DTCG preset instead.

## Guarantees

- **Zero churn for existing web apps**: nothing changes unless you import a
  new subpath. The runtime-size budget test keeps watching the core.
- **No new packages, no new dependencies**: object backends emit plain
  structurally-typed objects and never import `react-native` or
  `@opentui/*`; `yumcss/canvas/konva` imports Konva's types only (an
  optional peer).
- **Parity is tested**: cross-backend merge/token/condition-policy parity
  lives in `packages/yumcss/tests/backends-parity.test.ts`; each backend's
  value policy is pinned in `tests/backends-react-native.test.ts`,
  `tests/backends-opentui.test.ts`, `tests/backends-canvas.test.ts` and
  `tests/backends-object.test.ts`; the canvas adapter contract and the Konva
  mapping in `tests/canvas-adapter.test.ts` and `tests/canvas-konva.test.ts`.
- **E2E is real, per target** — each backend has a sandbox app that consumes
  it and asserts rendered output on a genuine host (`pnpm test` inside each):

  | App                             | Host                                                                      | Proves                                                                                                                                                                                                                            |
  | ------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `examples/css-example`          | vite + real Chromium (playwright-core)                                    | computed styles from atomic classes, cx conflict resolution, atom dedup                                                                                                                                                           |
  | `examples/rn-example`           | react-native-web + real Chromium                                          | emitted RN style objects processed by a real RN-semantics host: per-side shorthand expansion, `_dark` runtime toggle round-trip                                                                                                   |
  | `examples/opentui-example`      | real `@opentui/core` renderer (bun), headless span assertions + PTY smoke | exact token colors in rendered spans, border glyphs, `_dark` swap, cell insets                                                                                                                                                    |
  | `examples/canvas-konva-example` | real Konva 10.14 on Skia (`konva/napi-backend`), node + vitest            | colours, per-corner radius pixels, a dashed border inside the box with the background under its gaps, shadow pixels outside the box, text, gradient ends, `_hover`/`_active` after Konva pointer events and back, PNG screenshots |

| `examples/showcase` | ALL FOUR from one shared vocabulary module | the write-once story itself: same `$blue-500`/corners/pad/`_dark` asserted across web, native-web, opentui and canvas renderers (`pnpm test`) |
