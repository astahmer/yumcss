# Plan 062: a library-neutral canvas paint format

## Current status

Prototype on `feat/canvas-neutral`, as a rework of the canvas backend of plan
[021](./021-multi-target-backends.md) step 5. Not merged; needs the
maintainer go-ahead that new API requires (AGENTS.md). Built: the format
(`CanvasPaintStyle`, `yumcss.canvas-paint/1`), the adapter contract and
registry, the Konva adapter (`yumcss/canvas/konva`) with a real-pixel example,
the showcase canvas lane on Konva. A second, very different renderer (Yoga
layout, its own paint states) reads the format in its own repository, with
its own real-pixel tests and an adapter typed against `yumcss/canvas`; yumcss
neither depends on nor names it.

## Goal

`yumcss/canvas` must style any canvas library (Konva, Leafer, Pixi, a custom
renderer) through one output that yumcss owns. Plan 021 shipped a structural
mirror of one library's `.style()` props: the format was that library's, every
other renderer would have needed its own backend, and the backend had to
follow that library's precedence rules and names.

## Decision

The canvas backend lowers CSS to the **canvas paint format**: CSS resolved
into values a renderer uses without parsing CSS. A renderer reads it through
an **adapter**, an interface + registry with a capability declaration per
paint feature, enforced before mapping.

```
CSS / design vocabulary ─▶ flat IR ─▶ canvas backend ─▶ CanvasPaintStyle ─▶ CanvasAdapter ─▶ library props
                                     (yumcss/canvas)    (format, owned)     konva (in yumcss), others (in their library)
```

### The format (`src/backends/canvas-paint.ts`)

| Concern     | Format                                                                                                                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lengths     | CSS pixels as numbers; `%` / `auto` only in `layout`                                                                                                                                                                                                                              |
| Colours     | one CSS `<color>` token as authored                                                                                                                                                                                                                                               |
| Fill        | `background`: a colour, or `{ kind: "linear", angle, stops }` / `{ kind: "radial", shape, size, center, stops }` / `{ kind: "conic", from, center, stops }`, CSS defaults filled in, stops `{ offset: 0..1, color }`                                                              |
| Radii       | `radius: [topLeft, topRight, bottomRight, bottomLeft]`                                                                                                                                                                                                                            |
| Border      | `borderWidth`, `borderStyle` (absent: solid), `borderColor`; dashes 3 × width with equal gaps, dots round a width apart                                                                                                                                                           |
| Outline     | `outlineWidth`, `outlineStyle` (always present), `outlineColor`, `outlineOffset`                                                                                                                                                                                                  |
| Shadows     | `shadows: [{ x, y, blur, spread, color, inset }]`, `textShadows: [{ x, y, blur, color }]`, every field resolved, first on top                                                                                                                                                     |
| Text        | `color`, `fontSize`, `fontWeight` (number), `fontStyle`, `fontFamily`, `lineHeight` (`"normal"` \| `{ multiple }` \| `{ px }`), `letterSpacing` (px \| `{ em }`), `textTransform`, `textDecoration`, `textDecorationColor`, `textAlign`, `whiteSpace`, `textOverflow`, `maxLines` |
| Other paint | `opacity`, `visibility`, `zIndex`, vector `fill` / `stroke` / `strokeWidth` / `lineCap` / `lineJoin`, `objectFit` / `objectPosition`                                                                                                                                              |
| Layout      | `layout: { … }` in Yoga's names, every edge resolved (`paddingTop`…, `marginLeft`…, `rowGap` / `columnGap`)                                                                                                                                                                       |
| States      | `hover`, `active` (over hover): paint only (`background`, `borderColor`, `radius`, `opacity`, `color`, `fill`, `stroke`, `shadows`, `outlineColor`)                                                                                                                               |

Example, one style through the whole chain:

```ts
css({ width: "120px", height: "40px", padding: "8px 16px", backgroundColor: "#3b82f6",
      borderRadius: "8px", border: "2px dashed #fff", boxShadow: "0 4px 0 #0f172a",
      _hover: { backgroundColor: "#2563eb" } })
// → CanvasPaintStyle
{ background: "#3b82f6", radius: [8, 8, 8, 8], borderWidth: 2, borderStyle: "dashed", borderColor: "#fff",
  shadows: [{ x: 0, y: 4, blur: 0, spread: 0, color: "#0f172a", inset: false }],
  layout: { width: 120, height: 40, paddingTop: 8, paddingRight: 16, paddingBottom: 8, paddingLeft: 16 },
  hover: { background: "#2563eb" } }
// → konva.toNative({ ...style, layout: { width: 120, height: 40 } })   (padding is the app's layout to apply)
{ box: { width: 120, height: 40, fill: "#3b82f6", cornerRadius: [8, 8, 8, 8], shadowColor: "#0f172a",
         shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 4 },
  border: { width: 118, height: 38, offsetX: -1, offsetY: -1, cornerRadius: [7, 7, 7, 7],
            stroke: "#fff", strokeWidth: 2, dash: [6, 6] },
  hover: { box: { …, fill: "#2563eb" }, border: { … } } }
// → a Yoga-based renderer's own adapter (outside yumcss), into its style props
{ background: "#3b82f6", borderRadius: [8, 8, 8, 8], borderWidth: 2, borderStyle: "dashed", borderColor: "#fff",
  boxShadow: [{ offsetX: 0, offsetY: 4, blur: 0, spread: 0, color: "#0f172a", inset: false }],
  width: 120, height: 40, paddingTop: 8, paddingRight: 16, paddingBottom: 8, paddingLeft: 16,
  hover: { background: "#2563eb" } }
```

### Why each choice

- **Resolved longhands, no precedence.** A shorthand in the output forces
  every renderer to re-implement CSS's cascade (which side wins over which
  pair). The backend expands shorthands as CSS does, in declaration order, so
  a state or a later style applies by a spread. Plan 021's mirror shipped
  the target's own precedence (a side always beat its pair) and documented a
  divergence from CSS; that divergence is gone.
- **Colours as authored, not normalised.** Every canvas `fillStyle` parses CSS
  colours, so a string is the common denominator (Konva, Leafer, effect-ui-canvas
  take strings; Pixi's `Color` parses them). Normalising to `rgba()` would
  mean a CSS colour parser in the runtime (names, `hsl`, `hwb`, `lab`,
  `oklch`…), several KB, for the one renderer path that needs it. Instead an
  adapter whose library parses fewer forms rejects the rest: Konva parses
  shadow colours itself (`Util.colorToRGBA`: hex, `rgb()`, `hsl()`, names) and
  silently skips a shadow it cannot parse, so the Konva adapter throws on
  other forms. Trade-off: the format does not guarantee a colour a given
  library can parse; its adapter must.
- **Tagged `lineHeight` / `letterSpacing`.** A multiple follows the element's
  final `fontSize` (CSS computes it after the cascade); resolving it to pixels
  in the backend would go stale when `cx` merges a later `fontSize`. Konva
  wants a multiple, Pixi pixels, Leafer either: each adapter converts, and
  throws when it needs a `fontSize` the style lacks.
- **`radius` always four corners.** Konva and Leafer take exactly
  `[tl, tr, br, bl]`. Unset corners are CSS's initial 0; a state's unset
  corners are the element's (and, for `active`, `hover`'s). Trade-off: `cx`
  merges lowered styles per key, so `cx(a, { borderTopLeftRadius: 0 })`
  replaces `a`'s whole radius; `css(a, b)` (merge before lowering) cascades
  the corner. Tested and documented.
- **Composite values replace whole.** The engine's default `cx` deep-merges
  objects, which would mix two gradients' keys (or `{ multiple }` with
  `{ px }`). The canvas backend gives the engine a `combine` that merges only
  `layout`, `hover`, `active` key by key.
- **Layout apart, in Yoga's terms.** Libraries without a layout engine
  (Konva) reject or hand it to one; Yoga-based stacks (effect-ui-canvas,
  `@pixi/layout`) take it as is; flow-based ones (Leafer) map it.
- **States paint-only.** A state never moves anything, so a renderer repaints
  only the element; this is also what every renderer can express without
  re-running layout.
- **Border without a style is solid.** As on React Native and in Tailwind's
  preflight; canvas borders have no `none` style. Documented deviation from
  CSS's initial `border-style: none`.
- **Format version.** `CANVAS_PAINT_FORMAT = "yumcss.canvas-paint/1"`; an
  adapter declares the version it reads, and `defineCanvasAdapter` /
  the registry refuse another. Objects do not carry it (it would weigh on
  every style).

### Adapters (`src/backends/canvas-adapter.ts`)

`CanvasAdapter<TNative> = { id, capabilities, toNative(style) }`. Capabilities
are `exact` / `partial` / `unsupported` per `CanvasPaintFeature` (28 features:
gradients by kind, border patterns, radius, shadow, shadow list, spread, inset,
outline, opacity, visibility, z-index, text, letter spacing, transform,
decoration, decoration colour, text shadow(s), wrap, overflow, path, object fit,
layout, states). `defineCanvasAdapter` runs `canvasPaintFeatures(style)` and
throws on every `unsupported` one, naming the feature, the library and the
keys, before the adapter maps; `partial` features are mapped and the adapter
throws on the values it cannot draw. `createCanvasAdapterRegistry([...])`
holds adapters by id (registration order, duplicate and version checks); a
test registers a fake adapter next to Konva. Adapter ids are plain strings:
every adapter but Konva lives outside yumcss, so there is no closed set for a
`const` identity object; the registry owns uniqueness.

### Konva (`src/canvas-konva.ts`)

Verified against Konva 10.14's sources (`lib/Shape.js`, `lib/shapes/Rect.js`,
`lib/shapes/Text.js`, `lib/Util.js`, `lib/Context.js`). Konva is an optional
peer, imported for types only; the adapter is plain object mapping.

- **Nodes.** A Konva node paints one thing, so a style returns up to four
  native configs: `box` (`Konva.Rect`: fill, gradients, `cornerRadius`,
  shadow), `border` (a second `Konva.Rect`, stroke only), `text`
  (`Konva.Text`), `path` (`Konva.Path`).
- **Border inside the box.** Konva strokes across a rect's edge; CSS borders
  lie inside. One Rect inset by half the border would stop its fill at the
  stroke's centre line: under dash gaps the box's own shadow showed through
  (seen in the first screenshot). Two native Rects are exact: the fill and
  shadow over the whole border box, the border Rect inset by `strokeWidth / 2`
  (`offsetX` / `offsetY`, `width` / `height` − width, `cornerRadius` −
  width / 2). Trade-offs: one more node per bordered element; the border Rect
  uses `offset`, which is also Konva's rotation pivot (a rotated bordered
  element must rotate a Group around both); a border needs the box size in
  pixels. A `sceneFunc` would do it in one node but makes the adapter a
  renderer and Konva users expect `Rect` configs.
- **Layout.** Konva has no layout engine. `layout.width` / `layout.height` in
  pixels become the nodes' `width` / `height` (the one layout Konva has, and
  what gradients and an inside border need); every other layout key throws,
  pointing at `style.layout`. Rejected: ignoring layout silently; a
  "throw or return" option (a mode); returning layout in the native result
  (the format already exposes it, and a field the user can forget to read is
  a silent drop).
- **States.** Konva has none. `hover` and `active` come back as complete
  attribute sets: the element's paint under each state, plus `undefined` for
  attributes another set adds, so one `setAttrs` from a pointer event moves a
  node between any two states (`_active: { boxShadow: "none" }` removes the
  hover's shadow). Wiring stays the app's (four `on(...)` lines).
- **Gradients.** CSS sizes gradients by the padding box; Konva's are in node
  pixels, so a gradient needs `layout.width` / `height`. Linear: CSS's
  gradient line length `|w sin a| + |h cos a|` through the centre. Radial:
  CSS ending shapes (side / corner keywords, circle or ellipse), ellipses
  through Konva 10's `fillRadialGradientScale`. Conic: unsupported (Konva has
  no conic fill).
- **Shadows.** One outer shadow (`shadowColor`, `shadowBlur`, offsets; CSS's
  blur radius is the canvas `shadowBlur`). Lists, spread and inset are
  unsupported. Konva draws fill + stroke + shadow through a buffer canvas, so
  a shadow is cast once.
- **Text.** `fontStyle` carries style and weight (`"italic 600"`, Konva puts
  it first in the canvas font); `lineHeight` as a multiple (px ÷ `fontSize`);
  `letterSpacing` in px (`em` × `fontSize`); `textDecoration` `""` for none;
  `whiteSpace` maps wrapping only (`nowrap` → `wrap: "none"`, else `"word"`):
  Konva never collapses spaces, which stays the app's text; `maxLines` → a
  `height` of `maxLines × lineHeight × fontSize` with `ellipsis`. Unsupported:
  `textTransform` (Konva cannot change the text), `textDecorationColor` (Konva
  draws decorations in the fill), text-shadow lists.
- **Other.** Opacity per node (a box and its text fade each on their own,
  not as one group, which differs from CSS where they overlap); `zIndex`
  unsupported (Konva's is a sibling index set on the node, not a value);
  outlines and `objectFit` unsupported.

### Renderers outside yumcss

A renderer that already lays out with Yoga and has its own paint states reads
the format in its own package: an adapter typed against `yumcss/canvas`
(types only, yumcss an optional peer) that renames a handful of keys
(`radius` → its radius prop, `shadows` → its shadow list, `{ multiple }` →
its line-height number) and spreads `layout` into its Yoga props. That was
prototyped on a real one, which declares every feature `exact` but
`text-overflow` and passes the pixel tests that used to live in yumcss
(shadows outside the box, dashed gaps, uppercase width, per-corner radii,
hover / active after pointer input, Yoga boxes). Chosen over making that
library's style API accept the format directly: two accepted shapes would be
a dual path there, and its own schema stays the single source of its props.

## Generalisation (checked against the sources, not built)

| Feature       | Leafer (leafer-ui `main`, `@leafer-ui/interface`)                                                                                                                                                                                    | Pixi v8.23 (+ `@pixi/layout` 3.2.1)                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Radius        | `cornerRadius: [tl, tr, br, bl]` ✔                                                                                                                                                                                                   | `roundRect(x, y, w, h, radius)`: one radius; four need a path (`arcTo`) the adapter draws                      |
| Border inside | `strokeAlign: "inside"` ✔ (one node, exact)                                                                                                                                                                                          | `stroke({ alignment: 1 })` (1 = inside) ✔                                                                      |
| Dashes        | `dashPattern: number[]` ✔                                                                                                                                                                                                            | none in core: `border-pattern` unsupported                                                                     |
| Gradients     | `{ type: "linear" \| "radial" \| "angular", from, to, stops: [{ offset, color }] }` ✔ (conic = angular)                                                                                                                              | `FillGradient` linear / radial, `colorStops: [{ offset, color }]` ✔; no conic                                  |
| Shadows       | `shadow` and `innerShadow`: one or a list of `{ x, y, blur, spread, color }` ✔ (inset ✔)                                                                                                                                             | none on Graphics in core (pixi-filters `DropShadowFilter`); Text `dropShadow` one, polar (`angle`, `distance`) |
| Text          | `fontWeight` number, `italic`, `textCase` (upper/lower/title), `textDecoration` `under` / `delete` + colour, `letterSpacing` / `lineHeight` number or `{ type: "percent" \| "px", value }`, `textWrap`, `textOverflow: "ellipsis"` ✔ | `fontWeight` string, `letterSpacing` px, `lineHeight` px, `whiteSpace`, `wordWrap`; no decoration              |
| Layout        | own flow layout (`flow: "x" \| "y"`, `gap`, `padding: [t, r, b, l]`, `flowAlign`, `flowWrap`, `autoWidth`, `widthRange`): a partial map from Yoga terms, margins unsupported                                                         | `@pixi/layout` is Yoga: `layout` maps as is                                                                    |
| States        | `hoverStyle` / `pressStyle` (`IStateStyle`) on UI nodes ✔                                                                                                                                                                            | none: attribute sets, as for Konva                                                                             |

So the format carries what Leafer needs nearly one to one (Leafer is the
closest to CSS of the three), Pixi needs an adapter that draws per-corner
radii itself and rejects dashes and box shadows, and both fit the contract
(capabilities + enforced refusals). Nothing in the format had to change for
them. `hoverStyle` / `pressStyle` on Leafer is from its documentation and
was not checked in source.

## Size

Measured with `tests/runtime-size.test.ts` against `feat/canvas-backend`:

| Entry                                      | before (min / gz) | after (min / gz) | delta        |
| ------------------------------------------ | ----------------- | ---------------- | ------------ |
| `yumcss/canvas` createDesignCss + cx       | 42344 / 14507     | 44398 / 15188    | +2054 / +681 |
| `yumcss/canvas` createCss + cx             | 19755 / 7503      | 21805 / 8176     | +2050 / +673 |
| `yumcss/react-native` createDesignCss + cx | 33655 / 11215     | 33776 / 11285    | +121 / +70   |
| `yumcss/opentui` createDesignCss + cx      | 34343 / 11459     | 34464 / 11534    | +121 / +75   |
| `yumcss/canvas/konva` createCss + toNative | —                 | 31067 / 11171    | new subpath  |

The canvas growth is the resolution work moved out of renderers (sides,
corners, gradient and shadow defaults, tagged text values, the layout group,
`finish`). React Native and OpenTUI pay for the engine's `combine` / `finish`
hook. The adapter contract and Konva cost only their importers.

## Open questions

- Should states allow more paint (`textDecoration`, `borderStyle`)? Konva and
  Leafer could; the paint-only set is what every renderer repaints without
  layout.
- Does Konva need a Group-level opacity to match CSS group compositing? A
  `group` part with `opacity` would; Konva then multiplies per child
  (not isolated) unless cached.
- Colour normalisation stays out until a renderer needs it in yumcss.
