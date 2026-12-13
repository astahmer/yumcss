# showcase — one design system, four targets

The plans/021 write-once demonstration: **`src/shared-styles.ts` is edited
once**, and four runtimes render its shared base styles. Web, React Native and
canvas also apply separate corner-radius extensions; OpenTUI has no radius
representation and keeps its documented refusal behavior.

| target | file                 | lowering                                                                 | runtime          |
| ------ | -------------------- | ------------------------------------------------------------------------ | ---------------- |
| web    | `src/web/App.tsx`    | `createDesignCss(examplePreset)` → resolved declarations via `dss.raw()` | vite             |
| native | `src/native/App.tsx` | `yumcss/react-native` → RN StyleSheet objects                            | react-native-web |
| tui    | `src/tui/app.tsx`    | `yumcss/opentui` → terminal style objects                                | bun + @opentui   |
| canvas | `src/canvas/app.ts`  | `yumcss/canvas` → canvas paint format → `yumcss/canvas/konva`            | node + Konva     |

The shared module is **typed against the preset** (`DesignStyleObject`) so a
token typo fails at the single source, before any target sees it.

The shared base stays inside the four-target vocabulary intersection.
Target-specific corner radii stay explicit; React inline styles receive only
base declarations because they cannot represent nested condition objects.

## Run

```sh
pnpm run test     # browser parity e2e + headless tui + canvas parity
pnpm test:canvas  # canvas lane only (node)
pnpm run dev      # web + native page
pnpm tui         # the terminal app (bun)
```

## What the e2e proves

The same `$blue-500` token renders as `rgb(49, 130, 206)` computed style on
web AND native; corners `lg` is an 8px radius on both; and `pad: [4, 8]`
expands per-side in all four targets (canvas: `layout.paddingTop` 4 and
`layout.paddingLeft` 8 in the paint format, which the Konva scene applies
itself, since Konva has no layout engine). Native, TUI and canvas resolve the shared `_dark` status
condition at runtime; the web inline-style example uses the
base status because React `style` cannot represent nested selectors.
