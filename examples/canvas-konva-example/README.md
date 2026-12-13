# canvas-konva-example — yumcss on Konva

Plain CSS properties (`src/styles.ts`) lowered by `yumcss/canvas` to the
canvas paint format, read into native Konva configs by `yumcss/canvas/konva`,
and painted by real Konva in Node (`konva/napi-backend`: Skia through
@napi-rs/canvas). `src/scene.ts` sets no look of its own; it only places
nodes, since Konva has no layout engine.

![The scene at rest](screenshots/konva.png)
![The button under the pointer: _hover paints #2563eb](screenshots/konva-hover.png)

```sh
pnpm test           # paint with Konva, assert pixels, drive hover / active with Konva events
pnpm screenshot     # same, and rewrite screenshots/*.png
pnpm typecheck
```

The pixel test checks the background, per-corner radii, a 4 px dashed border
inside the box with the background under its gaps, a shadow outside the box,
text, a linear gradient's ends, and hover / active / back after
`pointerenter` / `pointerdown` / `pointerup` / `pointerleave`. Text uses Inter
(`@fontsource-variable/inter`), registered by path, so it does not depend on
system fonts.
