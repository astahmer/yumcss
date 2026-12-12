# Style backends — one design system, every target

Status as of 2026-12-12 (plan [021](./plans/021-multi-target-backends.md),
steps 1–6 landed; canvas targets
[effect-ui-canvas](https://github.com/neolectron/effect-ui-canvas)). This is the
design note for the `StyleBackend` layer and the user-facing guide to the
non-web targets.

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
       └─ canvas        effect-ui-canvas `.style()` objects (hover/active states)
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
| `canvas`        | `yumcss/canvas`       | effect-ui-canvas `.style({...})` objects | automatic: px → pixel numbers, rem × 16; `%`/`auto` only on `Length`    |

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

### Canvas (effect-ui-canvas)

```ts
import { createCss } from "yumcss/canvas";

// Plain CSS properties, the same shape as yumcss/react-strict-dom's createCss.
// Lengths are canvas pixels ("20px" -> 20, "0.5rem" -> 8). `_hover` and
// `_active` become effect-ui-canvas's native `hover` / `active` paint states.
const css = createCss();
const styles = css.create({
	button: {
		backgroundColor: "#3b82f6",
		padding: "8px 16px",
		borderRadius: "6px",
		boxShadow: "0 4px 12px rgb(0 0 0 / 0.3)",
		_hover: { backgroundColor: "#2563eb" },
		_active: { backgroundColor: "#1e40af" },
	},
	bar: (percent: number) => ({ width: `${percent}%`, height: "8px" }),
});
// h.box.style(styles.button).children(…), h.box.style(styles.bar(40))
```

`css(...styles)` skips falsy styles, merges the rest last-wins, then lowers
them; `css.create({...})` lowers each named style once (a function's result
on each call); `css.raw(...)` returns the merged CSS before lowering.
`createDesignCss(preset)` lowers the design vocabulary (`$frame`, `$text`…)
through the same backend, for a design system shared with other targets
(`examples/showcase`); `createCx()` merges lowered styles.

effect-ui-canvas has a closed style schema (Yoga layout + Canvas 2D paint), so
this backend is an **allow-list**: each IR property below has one declared
lowering and anything else throws. (RN and OpenTUI deny-list because their
style props are open.)

| IR property                                                                                                                                                                                                        | canvas prop                                  | lowering                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `width` `height` `min*` `max*` `flexBasis`                                                                                                                                                                         | same                                         | `Length`: px → number, rem × 16, `"N%"`, `"auto"`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `top` `right` `bottom` `left` `gap` `rowGap` `columnGap` `borderWidth` `fontSize` `strokeWidth` `outlineWidth` `outlineOffset`                                                                                     | same                                         | pixel number (no `%`/`auto`: effect-ui-canvas takes numbers only)                                                                                                                                                                                                                                                                                                                                                                                                       |
| `padding` `margin`                                                                                                                                                                                                 | same                                         | `Spacing`: `n` / `[v, h]` / `[t, r, b, l]` (3 values expand to 4)                                                                                                                                                                                                                                                                                                                                                                                                       |
| `paddingTop` … `paddingLeft`, `paddingInline` (`padX`), `paddingBlock` (`padY`)                                                                                                                                    | same                                         | pixel number; a pair's two differing values throw (canvas pads both sides of an axis alike)                                                                                                                                                                                                                                                                                                                                                                             |
| `marginTop` … `marginLeft`, `marginInline`, `marginBlock`                                                                                                                                                          | same                                         | pixel number or `"auto"`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `lineHeight` (`$text.spacing`)                                                                                                                                                                                     | `lineHeight`                                 | as CSS: unitless → multiple of `fontSize` (`1.5`); `em` and `%` → the same multiple; px/rem → `"Npx"`; `normal` → `"normal"`                                                                                                                                                                                                                                                                                                                                            |
| `letterSpacing`                                                                                                                                                                                                    | `letterSpacing`                              | px/rem → pixel number; `em` → `"Nem"` (of the element's `fontSize`); `normal` → `0`; `%` throws                                                                                                                                                                                                                                                                                                                                                                         |
| `zIndex` (`$frame.z`)                                                                                                                                                                                              | `zIndex`                                     | integer (paint and hit order among siblings); `auto` and fractions throw                                                                                                                                                                                                                                                                                                                                                                                                |
| `borderRadius` (`$frame.corners`)                                                                                                                                                                                  | `borderRadius`                               | 1–4 pixel radii in CSS order (equal ones collapse to a number); `%` and `/` (elliptical) throw                                                                                                                                                                                                                                                                                                                                                                          |
| `borderTopLeftRadius` … `borderBottomLeftRadius`                                                                                                                                                                   | same                                         | one pixel radius                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `border` (`$frame.border`)                                                                                                                                                                                         | `borderWidth` `borderStyle` `borderColor`    | `<width> <style> <color>`; `solid` (the default) emits no style, `dashed`/`dotted` do; `none` → `borderWidth: 0`; `double`/`groove`/… and keyword widths throw                                                                                                                                                                                                                                                                                                          |
| `borderStyle` `outlineStyle`                                                                                                                                                                                       | same                                         | `solid`, `dashed`, `dotted`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `outline`                                                                                                                                                                                                          | `outlineWidth` `outlineStyle` `outlineColor` | as `border`, but the style is required (CSS draws no outline without one); `auto` throws                                                                                                                                                                                                                                                                                                                                                                                |
| `boxShadow`                                                                                                                                                                                                        | `boxShadow`                                  | a CSS shadow list → `[{ offsetX, offsetY, blur?, spread?, color, inset? }]`, the first on top; `none` → `[]`; a colour is required (no `currentColor`), a negative blur and non-pixel lengths throw                                                                                                                                                                                                                                                                     |
| `textShadow`                                                                                                                                                                                                       | `textShadow`                                 | the same, 2–3 lengths, no `inset`                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `backgroundColor`                                                                                                                                                                                                  | `background`                                 | one colour                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `background` `backgroundImage`                                                                                                                                                                                     | `background`                                 | one colour (`background` only), or a gradient: `linear-gradient(<angle>\|to <side>, …)` → `{ angle, stops }`; `radial-gradient([circle\|ellipse] [<size keyword>\|<radius>] [at <position>], …)` → `{ type: "radial", … }`; `conic-gradient([from <angle>] [at <position>], …)` → `{ type: "conic", … }`. Stops are a colour and one `%` (conic: or an angle), placed as CSS places missing ones. `repeating-*`, elliptical radii, corner `to` sides and px stops throw |
| `color` `borderColor` `outlineColor` `textDecorationColor` `fill` `stroke`                                                                                                                                         | same                                         | one colour (`var()`, lengths, lists throw)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `opacity` `flexGrow` `flexShrink`                                                                                                                                                                                  | same                                         | unitless number                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `aspectRatio`                                                                                                                                                                                                      | `aspectRatio`                                | `<n>` or `<n> / <m>` → a number; `auto` throws                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `flexDirection` `flexWrap` `alignItems` `alignSelf` `alignContent` `justifyContent` `position` `overflow` `boxSizing` `direction` `visibility` `textAlign` `whiteSpace` `fontStyle` `textTransform` (`$text.case`) | same                                         | exactly effect-ui-canvas's literals (`overflow: auto`, `textAlign: justify`, `visibility: collapse`, `fontStyle: oblique`, … throw)                                                                                                                                                                                                                                                                                                                                     |
| `display`                                                                                                                                                                                                          | `display`                                    | `flex` or `none` (no layout, no paint, no hits); `grid`, `block`, … throw                                                                                                                                                                                                                                                                                                                                                                                               |
| `textDecorationLine` (`$text.decoration`)                                                                                                                                                                          | `textDecoration`                             | `none`, `underline`, `line-through`; `overline` and two lines throw                                                                                                                                                                                                                                                                                                                                                                                                     |
| `textDecoration`                                                                                                                                                                                                   | `textDecoration` `textDecorationColor`       | `<line> [solid] [<color>]`; other styles and thicknesses throw                                                                                                                                                                                                                                                                                                                                                                                                          |
| `textDecorationStyle`                                                                                                                                                                                              | —                                            | `solid` lowers to nothing (canvas decorations are solid); others throw                                                                                                                                                                                                                                                                                                                                                                                                  |
| `objectFit` `objectPosition`                                                                                                                                                                                       | `fit` `objectPosition`                       | `contain`/`cover`/`fill`; a one- or two-value position (keywords, px, `%`) → `[x, y]`; edge offsets (`right 10px top 5px`) throw                                                                                                                                                                                                                                                                                                                                        |
| `strokeLinecap` `strokeLinejoin`                                                                                                                                                                                   | `lineCap` `lineJoin`                         | literals                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `fontWeight`                                                                                                                                                                                                       | `fontWeight`                                 | `normal`/`bold` or a number                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `fontFamily`                                                                                                                                                                                                       | `fontFamily`                                 | string                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `textOverflow`                                                                                                                                                                                                     | `maxLines`                                   | `ellipsis` → `maxLines: 1` (effect-ui-canvas ellipsizes only through `maxLines`); `clip` → nothing                                                                                                                                                                                                                                                                                                                                                                      |
| everything else (`backdropFilter` (`blurBg`), `filter`, `transform`, per-side border widths and styles, `textDecorationThickness`, `textUnderlineOffset`, grid, `cursor`, …)                                       | —                                            | throws `property "…" has no effect-ui-canvas representation`                                                                                                                                                                                                                                                                                                                                                                                                            |

Precedence follows effect-ui-canvas (like React Native): a side wins over its
logical pair, which wins over `padding`/`margin`, `rowGap`/`columnGap` win
over `gap`, and a corner's radius wins over `borderRadius`, whatever order
they come in. CSS instead lets the later declaration win, so a raw
`css({ paddingLeft: 4, padding: 8 })` lowers to a 4 px left padding where the
web shows 8. The design vocabulary always emits `pad` before `padX`/`padY`
and `gap` before `gapX`/`gapY`, so its output is the same on both. A solid
`border` emits no `borderStyle` (so a state may carry its colour alone): `cx`
merging a solid border over an already lowered dashed one keeps the dashes;
set `borderStyle: "solid"` to reset them.

Conditions:

| IR key                       | canvas                                          |
| ---------------------------- | ----------------------------------------------- |
| `_hover__<prop>`             | `hover: { <paint> }`                            |
| `_active__<prop>`            | `active: { <paint> }`                           |
| `_dark__…` (any other)       | resolver like RN, else throws                   |
| `_hover___active__…`         | throws (one state per declaration)              |
| non-paint prop under a state | throws (`padding` cannot change under `_hover`) |

A state carries exactly effect-ui-canvas's `StatePaint`: `background`,
`borderColor`, `borderRadius` (all four corners), `opacity`, `color`, `fill`,
`stroke`, `boxShadow`, `outlineColor` — states repaint, they never re-lay
out. `cx` merges last-wins per property and per paint property inside
`hover` / `active`.

The result is typed `CanvasStyle`, a **structural** mirror of effect-ui-canvas's
`BoxStyle ∪ TextStyle ∪ PathStyle ∪ ImageStyle` (only what a declaration can
produce): yumcss neither imports nor depends on effect-ui-canvas. The mirror is
pinned from the other side by `examples/canvas-example/test/style-contract.ts`,
which fails to compile if the two drift.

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
  structurally-typed objects and never import `react-native`,
  `@opentui/*` or `@neolectron/effect-ui-canvas`.
- **Parity is tested**: cross-backend merge/token/condition-policy parity
  lives in `packages/yumcss/tests/backends-parity.test.ts`; each backend's
  value policy is pinned in `tests/backends-react-native.test.ts`,
  `tests/backends-opentui.test.ts`, `tests/backends-canvas.test.ts` and
  `tests/backends-object.test.ts`.
- **E2E is real, per target** — each backend has a sandbox app that consumes
  it and asserts rendered output on a genuine host (`pnpm test` inside each):

  | App                        | Host                                                                      | Proves                                                                                                                                                                                                                                                                                     |
  | -------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `examples/css-example`     | vite + real Chromium (playwright-core)                                    | computed styles from atomic classes, cx conflict resolution, atom dedup                                                                                                                                                                                                                    |
  | `examples/rn-example`      | react-native-web + real Chromium                                          | emitted RN style objects processed by a real RN-semantics host: per-side shorthand expansion, `_dark` runtime toggle round-trip                                                                                                                                                            |
  | `examples/opentui-example` | real `@opentui/core` renderer (bun), headless span assertions + PTY smoke | exact token colors in rendered spans, border glyphs, `_dark` swap, cell insets                                                                                                                                                                                                             |
  | `examples/canvas-example`  | real effect-ui-canvas host on Skia (`NodeGraphics`), node + vitest        | `createCss` styles equal to their design twins, token colours in painted pixels, `_hover`/`_active` colours after `host.pointer`, pixel lengths in the Yoga layout, shadow pixels outside the box, dashed-border gaps, uppercase measured width, per-corner radius pixels, PNG screenshots |

| `examples/showcase` | ALL FOUR from one shared vocabulary module | the write-once story itself: same `$blue-500`/corners/pad/`_dark` asserted across web, native-web, opentui and canvas renderers (`pnpm test`) |
