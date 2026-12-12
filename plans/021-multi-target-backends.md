# Plan 021 — Multi-target style backends (CSS / RN StyleSheet / canvas / TUI)

**Status: steps 1–4 and 6 landed 2026-08-25 (IR + css backend extraction,
object-emitting skeleton, `yumcss/react-native`, `yumcss/opentui`, docs +
parity suites); step 5 (`yumcss/canvas`, targeting effect-ui-canvas) built
2026-12-12 on `feat/canvas-backend` with maintainer go-ahead. Design decisions
approved 2026-08-25; implementation go-ahead recorded in session.**

## Context

What exists today (the whole pipeline assumes CSS as the terminal artifact):

```
design vocabulary (css()/createDesignCss: ~30 Figma-style props, $frame/$layout/$text)
  → resolveDesignStyle()        design/types.ts + design/resolve.ts
  → flat StyleObject            keys like `_hover__color`, values are strings
  → ClassNameStrategy           css/class-name-strategy.ts
       ├─ default atomic        hash → opaque class, atom registry
       ├─ named-atoms           readable classes, sheetBacked
       └─ tailwind adapter      external compiler, not sheetBacked
  → atom registry               css/atoms.ts
  → generated stylesheet        vite/css-extract.ts (yumcssExtractVite), unplugin.ts
  → cx()                        merge = drop shadowed class names
```

- Tokens are DTCG (`definePreset`); conditions (`_hover`, `_dark`) are
  preset-declared and flattened into keys before any strategy sees them.
- `tw()` is Tailwind-class-string-shaped by definition — it is NOT the portable
  layer. Everything portable lives in `css()`/`createDesignCss`.
- The existing `ClassNameStrategy` proves one `css()` API can support swappable
  output at the class-name level. This plan generalizes the _terminal artifact_ itself (classes+sheet →
  whatever the target consumes).

## Goal

One sentence: the same `css()`/design-vocabulary source code can be lowered to any
style system — web CSS, React Native StyleSheet, canvas draw styles, TUI styles —
by choosing a backend, with the design layer (vocabulary, tokens, conditions, cx
semantics) staying target-independent.

## What

A `StyleBackend` (name TBD) layer below `resolveDesignStyle()` that owns the
lowering from resolved style objects to target artifacts:

| Backend        | Terminal artifact                                             | Registry/sheet equivalent                 |
| -------------- | ------------------------------------------------------------- | ----------------------------------------- |
| `css` (today)  | class strings + stylesheet                                    | atom registry + `yumcssExtractVite` sheet |
| `react-native` | style objects / refs on the RN `style` prop (array-mergeable) | runtime registry keyed by atom hash       |
| `opentui`      | plain style objects on OpenTUI's `style` prop (spread-merged) | runtime registry keyed by atom hash       |
| `canvas`       | plain style objects consumed by draw code (later — see steps) | runtime registry                          |

In scope:

- Backend interface + the `css` backend as the reference (behavior-preserving).
- Per-backend vocabulary subsets: what compiles, what is a compile error, what
  downgrades with a warning (e.g. `_hover` on RN).
- cx() merge semantics per backend (class merge today; object merge elsewhere).
- Token reuse: same DTCG preset feeds all backends; per-target unit policies
  (px vs unitless numbers vs cells).

Reference: `~/.references/state-machine` (see `reference-repos.md`) — its
"core never imports a substrate / targets are thin" boundary is the same split
this plan makes (design core vs backends). Mined facts: its `native` target
merges styles as RN arrays (`[own, library]`), its `opentui` target merges
OpenTUI styles by spread (`{ ...consumer, ...library }`) — OpenTUI style is a
plain camelCase, unitless-number object (yoga layout). Both non-CSS targets are
therefore "style-object emitters" differing only in merge semantics + registry
wrapper.

Out of scope:

- `tw()` on non-CSS targets (it stays web-only).
- Runtime theme switching on non-CSS targets (var-inline is CSS-only).
- Full RN platform-conditioning (`.ios.ts`/`.android.ts` file conventions).

## Why

- The design layer is the differentiator (typed, token-constrained, ~30 props).
  Today it is web-locked; RN/canvas/TUI apps get nothing from it.
- Dogfooding: any of our own TUI/canvas tooling could consume the same tokens.
- Competitive framing (plan 019): tamagui/nativewind solve RN by forking the API
  or compiling Tailwind classes at runtime; yumcss's design layer is a cleaner
  portable core if the terminal artifact is pluggable.

## How

### Conceptual model

The design layer produces a **target-independent IR**: flat, condition-nested,
token-resolved style objects. A backend is a pure(ish) lowering IR → artifacts:

```
                       ┌─ css backend    → class names + stylesheet (today)
style object → IR ─────┼─ rn backend     → style refs + generated StyleSheet module
(tokens, conditions    ├─ canvas backend → style objects for draw calls
 already resolved)     └─ tui backend    → TUI style objects
```

`ClassNameStrategy` does not disappear — it becomes an internal concern of the css
backend (the existing three strategies keep working unchanged).

### Operations / behavior

- Backend selection lives in **subpath exports** (`yumcss/rn`, `yumcss/opentui`):
  each re-exports target-bound `css` / `createDesignCss` / `cx`. Zero changes to
  the frozen core API; per-app granularity (the right scope — a module graph
  should not mix targets); two css instances can't fight over one registry.
  Internally implemented as `createCss({ backend })` — the option exists but the
  subpath is the documented surface.
- Each backend declares: vocabulary subset + per-key value policy, condition
  policy (fold / error / warn), artifact emission, cx merge implementation.
- Runtime-only emission for non-CSS targets (decision): `css()` resolves against
  the preset at runtime and returns target-native values (style objects / refs).
  No Metro/babel integration needed; the atom-hash registry gives dedup for free.
  A build-time Metro story can come later without API change.
- Condition policy (decision, per-backend declared, strict by default):
  unsupported condition = **type error + runtime throw** (loud beats a silently
  dead style). A backend may whitelist conditions that map to a native notion
  (e.g. `_dark` on RN via `Appearance.getColorScheme()` — only if the style
  resolution path can observe it; otherwise it errors too). No build-time
  folding in v1 (that requires the build integration we're deferring).

### Tech choices

| Choice                     | Decision                                                                                                    | Rationale                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Where the abstraction sits | Below `resolveDesignStyle`, not inside `ClassNameStrategy`                                                  | Strategy only names classes; RN/canvas don't have classes at all                                |
| `tw()` portability         | none — stays CSS-only                                                                                       | Tailwind semantics are class-string-shaped; faking it elsewhere is nativewind's pain, not ours  |
| IR shape                   | reuse today's flat `StyleObject` (keys `_cond__prop`)                                                       | Already target-independent; zero churn for the css backend                                      |
| Target selection surface   | subpath exports (`yumcss/rn`, `yumcss/opentui`)                                                             | Frozen-API-safe; per-app granularity; no registry collisions                                    |
| Non-CSS emission           | runtime-only                                                                                                | No Metro/babel integration; dedup via atom-hash registry; build-time can layer on later         |
| Ambition model             | layered: shared tokens+vocabulary always; shared call sites wherever the backend's vocabulary subset allows | "Both" of write-once and share-the-system, enforced by the type system instead of a mode switch |
| TUI target                 | OpenTUI (plain style objects, yoga layout)                                                                  | Concrete consumer identified via ~/.references/state-machine                                    |

### Architecture

```
app code (css()/createDesignCss calls, any target)
   │
   ├─ web: vite/unplugin fold+extract (unchanged)
   └─ non-web: backend-specific pipeline (codegen CLI? babel? runtime?)  ← Q4
```

## What this allows

- One design system + token preset across web, RN, OpenTUI (and later canvas) apps.
- Per-target compile errors instead of silent style drift (RN can't hover → type
  error, not a dead style).
- cx() semantics defined once at the IR level, implemented per backend.

## What this does not allow

- No cross-target _runtime_ style sharing (a TUI build can't consume a web sheet).
- No new user-facing API beyond target selection (freeze policy holds).
- No promise that every CSS property makes sense on every target — the vocabulary
  subsets are per-backend and typed.

## Implementation steps (draft, post-go-ahead)

1. Formalize the IR: document today's flat StyleObject as the contract (types +
   tests), extract the css backend from `create-css.ts` behind the new interface —
   pure refactor, byte-identical outputs.
2. Object-emitting skeleton (serves RN + OpenTUI + canvas): runtime registry
   keyed by atom hash, per-backend value/unit policy, per-backend merge
   (array vs spread), strict condition policy.
3. `yumcss/rn` subpath: RN vocabulary subset (flexbox, camelCase, unitless
   numbers, no selectors/units/cascade), cx() → merged registered style object,
   parity tests vs css-backend merge semantics.
4. `yumcss/opentui` subpath: same skeleton, OpenTUI vocabulary (borders,
   color downsample policy, cell spacing policy `round(step/4)` default),
   parity tests.
5. canvas backend — built against a concrete consumer,
   [effect-ui-canvas](https://github.com/neolectron/effect-ui-canvas) (see
   "Step 5 design note" below). The "no layout, paint-state only" worry did not
   hold: effect-ui-canvas lays out with Yoga and has typed paint states.
6. Docs + parity suites per target (pattern: existing tw/css parity suites).

## Open questions

1. ~~Ambition~~ → **resolved**: layered model (see Tech choices) — tokens and
   vocabulary always shared; call-site portability wherever the backend's typed
   vocabulary subset allows. Write-once is a property of the subset, not a mode.
2. ~~API surface~~ → **resolved**: subpath exports (`yumcss/rn`,
   `yumcss/opentui`), implemented via an internal `createCss({ backend })`.
3. ~~Priority~~ → **resolved**: RN and OpenTUI together — they share the
   object-emitting skeleton; canvas deferred until a real consumer exists.
4. ~~Metro gap~~ → **resolved**: runtime-only; build-time Metro story deferred.
5. ~~Conditions~~ → **resolved**: strict per-backend policy (error by default;
   whitelisted native mappings like RN `_dark` only where observable at
   resolution time).
6. ~~TUI consumer~~ → **resolved**: OpenTUI, identified via the state-machine
   reference repo (`packages/opentui` shows the exact style-prop shape).

Remaining (smaller):

7. ~~cx() return shape on object backends~~ → **resolved**: single merged value
   everywhere (see decisions log) — matches today's eager conflict-resolution
   semantics and the existing cx parity tests.
8. ~~Token unit policy~~ → **resolved**: per-backend unit policy over the same
   DTCG tokens (see decisions log); RN automatic, OpenTUI declared-with-default.
9. ~~Package split~~ → **resolved**: no new packages — subpath exports only.
   Object backends emit structurally-typed plain objects and never import
   `react-native` / opentui types, so `yumcss` stays dependency-free.

## Acceptance criteria

- [x] css backend behind the new interface: existing suites (parity, adapter,
      named-atoms) green byte-identical (step 1, size baseline +91 B min for the
      seam — intentional, sanctioned via `pnpm test:size -u`).
- [x] Each implemented backend: vocabulary-subset typing, condition policy tests,
      cx merge parity tests against the css backend semantics.
  - [x] react-native (step 3): value/unit policy + shorthand expansion +
        condition-policy + stable-identity/cx tests (`backends-react-native.test.ts`).
        Note: export is `yumcss/react-native` (module `src/rn.ts`, avoids the
        `react-native.ts` vs `react-native/` resolution clash).
  - [x] opentui (step 4): value/unit policy (`cellSize` default 4,
        px→cells via round(px/cellSize), rem ×16), boolean border model,
        condition-policy + stable-identity/cx tests
        (`tests/backends-opentui.test.ts`). Vocabulary subset enforced at
        runtime as structural plain-object typing (no @opentui imports);
        module `src/opentui.ts` avoids resolution clashes.
  - [x] Cross-backend parity suite `packages/yumcss/tests/backends-parity.test.ts`:
        cx merge later-wins-per-property vs css-backend semantics, token-value
        consistency across targets, condition-policy parity (css conditions
        are stylesheet-scoped atoms vs object backends' eager strict resolvers).
  - [x] Host-app E2E per target (2026-08-25): `examples/css-example` (vite +
        Chromium computed-style assertions), `examples/rn-example`
        (react-native-web host: shorthand expansion + _dark toggle e2e),
        `examples/opentui-example` (real @opentui render: headless span/color
        assertions + PTY smoke).
- [x] No new required user-facing API for existing web apps (zero-churn upgrade;
      object backends are additive subpath exports).

- [x] canvas (step 5, 2026-12-12): `yumcss/canvas` against effect-ui-canvas;
      allow-list lowering, native `hover`/`active` states, strict refusals
      (`tests/backends-canvas.test.ts`), parity lane, host E2E
      (`examples/canvas-example`) and showcase lane.

Build-time Metro remains explicitly deferred because this workspace has no
concrete consumer to validate it.

## Step 5 design note — `yumcss/canvas` (2026-12-12)

**Consumer.** `@neolectron/effect-ui-canvas`: an effect/ui host painting to
Canvas 2D with Yoga layout. Elements `box`/`text`/`image`/`path` take a typed
`.style({...})` (Effect Schemas in its `src/Style.ts`), with `hover` / `active`
paint-only state objects. That is a style-object target, so it reuses the
object skeleton (step 2) like RN and OpenTUI.

**Surface.** One additive subpath, `yumcss/canvas`, with the same three
functions as the other object targets (`createDesignCss`, `createCx`,
`createCanvasBackend`), registered as `StyleBackendId.Canvas` in the built-in
factory list and the generic contract suite. No new core API.

**Policies.**

| Concern            | Decision                                                                                                            | Why                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Vocabulary         | allow-list: every accepted IR prop has one lowering, everything else throws                                         | effect-ui-canvas's schema is closed; an unknown prop is a dead style. RN/OpenTUI style props are open, hence their deny-list         |
| Units              | automatic, like RN: px → number 1:1, rem × 16, unitless → px; `%`/`auto` only on `Length` props                     | canvas lengths are CSS pixels, so the mapping is exact; `%` is only accepted where effect-ui-canvas's `Length` accepts it            |
| `_hover`/`_active` | native: nested into `hover: {...}` / `active: {...}`; only `StatePaint` props; one state per declaration            | these are the target's own states; a layout prop under a state would be silently ignored by the host, so it throws                   |
| other conditions   | resolver like RN/OpenTUI (`{ conditions: { dark } }`), else throw                                                   | same contract as the other object targets; a resolver for `hover`/`active` itself is refused                                         |
| Shapes             | `Spacing` tuples, uniform radius, border → width + color, fill/gradient → `background`                              | effect-ui-canvas's own shapes; anything else (per-side padding, unequal corners, dashed borders) throws                              |
| Typing             | structural `CanvasStyle` mirror, no effect-ui-canvas import; drift pinned by a compile-time contract in the example | keeps `yumcss` dependency-free (decision 2026-08-25); a type-only import would need the package at typecheck time for every consumer |

**Engine change.** The object engine learned one target-neutral port,
`ObjectBackendOptions.states: ObjectStatePolicy` (names, routing key,
diagnose). The slot validation lives in `backends/object-states.ts`
(`createObjectStates`), which only the canvas backend imports, so RN/OpenTUI
carry only the routing hooks.

**Trade-offs taken.**

- `blurBg`, text case/decoration, per-side border widths/radii and grid have
  no canvas lowering and throw. Shared modules must stay inside the canvas
  subset. (`$text.spacing`, `padX`/`padY`, `gapX`/`gapY` and `z` threw until
  effect-ui-canvas 9296029 gained the props; see the follow-up below.)
- `textOverflow: ellipsis` → `maxLines: 1`. Exact for `$text.truncate` (always
  with `nowrap`); for raw `css()` without `nowrap` it also caps wrapping text to
  one line, which CSS would not.
- `display: flex` lowers to nothing because it is the only box model; that is
  exact, not a drop.
- Size: `yumcss/canvas` (design css + cx, fixture preset) is 36,193 B min /
  12,437 B gz, budgeted. The engine hooks add ~330 B min / ~130 B gz to
  `yumcss/react-native` and `yumcss/opentui`; the `yumcss/backends` registry
  grows by the canvas lowering (~6.3 KB min / ~2 KB gz) because it registers
  every built-in. Web lanes are unchanged.

**Evidence.** `tests/backends-canvas.test.ts` (unit/shape/condition/refusal),
`tests/backends-parity.test.ts` (canvas alongside css/RN/OpenTUI),
`tests/backends-canvas-typings.tst.ts`, `examples/canvas-example` (real Skia
host: painted token colours, hover/active colours after `host.pointer`, PNG
screenshots) and the showcase canvas lane.

## Step 5 follow-up — spacing, stacking and text spacing (2026-12-12)

effect-ui-canvas `9296029` added per-side and logical padding/margin (margins
take `auto`), `rowGap`/`columnGap`, `zIndex`, `letterSpacing` (px or `em`) and
CSS-faithful `lineHeight` (a number multiplies `fontSize`, pixels are
`"Npx"`, `"normal"`). The canvas backend now maps every one of them 1:1:

| IR (design key)                                       | canvas                                                   |
| ----------------------------------------------------- | -------------------------------------------------------- |
| `paddingInline`/`paddingBlock` (`padX`/`padY`), sides | same prop, pixels; a pair's differing values throw       |
| `margin*` sides and pairs                             | same prop, pixels or `"auto"`                            |
| `rowGap`/`columnGap` (`gapY`/`gapX`)                  | same prop, pixels                                        |
| `zIndex` (`z`)                                        | integer; `auto` throws                                   |
| `lineHeight` (`$text.spacing`)                        | unitless/`em`/`%` → multiple; px/rem → `"Npx"`; `normal` |
| `letterSpacing` (`$text.spacing.letter`)              | px/rem → pixels; `em` → `"Nem"`; `normal` → 0            |

Trade-offs: precedence is effect-ui-canvas's (a side over its pair over the
shorthand, regardless of order), so a raw `css()` that puts a shorthand after
a longhand lowers differently from the web; the design vocabulary always
emits shorthand first, so its output matches. Canvas text does not inherit:
`em` and multiples are of the element's own `fontSize`, which is exactly what
CSS computes for the element itself, but a parent's `lineHeight` does not
reach its children. `zIndex` orders siblings only (no stacking-context
escape), and `auto` is refused rather than guessed as 0.

Size: `yumcss/canvas` (design css + cx, fixture preset) 36,193 → 37,107 B min
(+914) and 12,437 → 12,724 B gz (+287), budget raised to 37,700 / 12,950.
The lowering is canvas-only, so RN, OpenTUI and the web lanes are unchanged.

Evidence: `tests/backends-canvas.test.ts` (mappings and remaining refusals),
`tests/backends-canvas-typings.tst.ts`, the widened drift contract in
`examples/canvas-example/test/style-contract.ts` (exact type equality for the
new value shapes), and `examples/canvas-example/test/spacing.test.ts` (padX /
padY / gapX / gapY in Yoga boxes, `z` in painted pixels, unitless and `em`
text spacing on a real Skia host).

## Step 5 follow-up — `createCss` and the paint props (2026-12-13)

**`createCss` is the primary canvas API.** `yumcss/canvas` gains `createCss(options?)`,
the same shape as `yumcss/react-strict-dom`'s: `css(...styles)` (falsy
skipped, merged last-wins, then lowered), `css.create({ name: style | (...args)
=> style })` and `css.raw(...)`. It takes plain CSS properties and lowers
through the same canvas backend as `createDesignCss`, which stays exported
(every object target has one) and remains the write-once path the showcase
uses. Rationale: a canvas-only app has no reason to learn the design
vocabulary; React Strict DOM set the precedent for a `css.create` surface on
an object target. `CanvasCssFn` now names the `createCss` function and the
design function is `CanvasDesignCssFn` (the subpath is unreleased, so no
alias is kept).

**Paint props.** effect-ui-canvas `cf37061` added shadows, outlines, per-corner
radii, dashed/dotted lines, radial/conic gradients, text effects and Yoga
passthroughs, each proven pixel-exact under incremental repaint by its
oracle. The backend maps them instead of throwing:

| IR (design key)                                                 | canvas                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------- |
| `borderRadius` with 2–4 values (`corners`), corner longhands    | `borderRadius` tuple in CSS order, `border*Radius`                  |
| `border` with `dashed`/`dotted` (`border.style`), `borderStyle` | `borderStyle`                                                       |
| `outline`, `outlineWidth/Color/Style/Offset`                    | same; the shorthand needs a style, as CSS                           |
| `boxShadow`, `textShadow` lists                                 | shadow objects (`inset` box shadows too), colour required           |
| `background`/`backgroundImage` `radial-`/`conic-gradient()`     | `{ type: "radial" \| "conic", … }`; stops placed as CSS places them |
| `textTransform` (`case`), `textDecorationLine` (`decoration`)   | `textTransform`, `textDecoration` (+ `textDecorationColor`)         |
| `fontStyle`, `visibility`, `display: none`                      | same                                                                |
| `aspectRatio`, `alignContent`, `boxSizing`, `direction`         | same                                                                |
| `objectFit`, `objectPosition`                                   | `fit`, `objectPosition` `[x, y]`                                    |
| under `_hover`/`_active`: `boxShadow`, `outlineColor`, radii    | `hover`/`active` (effect-ui-canvas `StatePaint` gained them)        |

Still refused, loudly: `oblique`, `double`/`groove`/… lines, `outline: auto`,
elliptical and `%` radii, `repeating-*` and elliptical-radius gradients, px
colour stops, wavy/dashed/double decorations, decoration thickness and
offset, overlines, `visibility: collapse`, `display` other than flex/none,
`aspect-ratio: auto`, edge-offset positions, `currentColor` shadows, blur
filters, transforms, grid, per-side border widths and styles.

Trade-offs: `display: flex` now emits `display: "flex"` instead of nothing, so
a later `flex` can undo a `none` when merged; every `stackX`/`stackY` style
carries it. A solid border emits no `borderStyle` (so a state can carry the
colour alone); `cx`-merging a solid border over an already lowered dashed one
keeps the dashes. Corner longhands win over `borderRadius` whatever their
order, like the other effect-ui-canvas precedences.

Size: `yumcss/canvas` design lane (design css + cx, fixture preset) 37,107 →
42,344 B min (+5,237, +14%) and 12,724 → 14,507 B gz (+1,783): the shorthand
parsers (gradients, shadows, positions, lines). Budget 43,000 / 14,750. The new
`createCss + cx` lane is 19,755 B min / 7,503 B gz (budget 20,100 / 7,650): no
design resolver, so the primary path is less than half the design one.
RN/OpenTUI are unchanged; web lanes keep their min size (a few gz bytes moved
by one).

Evidence: `tests/backends-canvas.test.ts` (each new mapping, each remaining
refusal, the design keys, `createCss` merging/create/raw/states/rejections),
`tests/backends-canvas-typings.tst.ts` (`createCss` and the new value types),
the drift contract widened to `ImageStyle` and exact equality for every new
prop, `examples/canvas-example/test/styles.test.ts` (each `createCss` style of
the app equals its design twin, so screenshots are byte-identical) and
`test/effects.test.ts` on a real Skia host (shadow pixels outside the box,
dashed-border gaps, uppercase measured width, per-corner radius pixels).

## Revalidated host evidence — 2026-09-22

The bounded non-web hosts were rerun after the later runtime/codegen changes:

- `rn-example`: TypeScript passed; the React Native Web Chromium E2E passed
  shorthand expansion, dark-toggle transitions, later-wins merging, and zero
  console/page errors.
- `opentui-example`: TypeScript passed; the real `@opentui/core` headless
  assertions and PTY smoke passed labels, cell padding, borders, token
  backgrounds, dark boot behavior, and zero fallback markers.

This strengthens the experimental host claim. It does not promote native-device
React Native, arbitrary OpenTUI applications, canvas, or build-time Metro.

## Decisions log

| Date       | Decision                                                                                                                                                                                              | Rationale                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-08-25 | Abstraction below `resolveDesignStyle`, not in `ClassNameStrategy`                                                                                                                                    | Strategy names classes; other targets have no classes                                                                                                                                  |
| 2026-08-25 | `tw()` stays CSS-only                                                                                                                                                                                 | Class-string semantics are inherently web                                                                                                                                              |
| 2026-08-25 | Target selection via subpath exports                                                                                                                                                                  | Frozen-API-safe; per-app scope; no registry collisions                                                                                                                                 |
| 2026-08-25 | Runtime-only emission for non-CSS targets                                                                                                                                                             | No Metro/babel integration; hash-registry dedup; build-time can layer later                                                                                                            |
| 2026-08-25 | Layered ambition: shared tokens+vocabulary always, shared call sites per vocabulary subset                                                                                                            | Both user goals without a mode switch; typing enforces portability                                                                                                                     |
| 2026-08-25 | Strict condition policy (error by default)                                                                                                                                                            | Loud failure beats silently dead styles; folding needs build integration we defer                                                                                                      |
| 2026-08-25 | TUI target = OpenTUI; RN + OpenTUI first, canvas deferred                                                                                                                                             | Concrete consumer mined from ~/.references/state-machine; both share the object-emitting skeleton                                                                                      |
| 2026-08-25 | cx() returns one merged value on every backend (class string / merged registered style object)                                                                                                        | Today's cx resolves conflicts eagerly; arrays would defer resolution to render order and break parity semantics. Hash-registry the merged object → stable reference for RN memoization |
| 2026-08-25 | Unit policy per backend over the same DTCG tokens: RN = automatic (px token value → unitless dp number, 1:1); OpenTUI = declared policy, default `step → round(step/4)` cells, per-preset overridable | RN dp ≈ px at 1x so the mapping is honest; px→cells has no honest automatic conversion, so OpenTUI declares one with a 4px-per-step default                                            |
| 2026-08-25 | No split packages — subpath exports only; object backends never import react-native/opentui types                                                                                                     | Keeps yumcss dependency-free; plain objects type structurally                                                                                                                          |
| 2026-12-12 | Canvas targets effect-ui-canvas: allow-list lowering, `_hover`/`_active` as native paint states via an injected engine state policy, structural `CanvasStyle` type                                    | Closed target schema; states are the host's own; keeps yumcss dependency-free while a compile-time contract in the example pins the mirror                                             |
