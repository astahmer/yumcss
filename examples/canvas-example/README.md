# canvas-example — yumcss on effect-ui-canvas

A real [effect-ui-canvas](https://github.com/neolectron/effect-ui-canvas)
component (`src/app.ts`) whose every look comes from the shared example preset
through `yumcss/canvas` (`src/styles.ts`), painted by Skia in Node.

![The card at rest](screenshots/canvas-example.png)
![The button under the pointer: _hover paints $blue-600](screenshots/canvas-example-hover.png)

```sh
pnpm test           # mount on NodeGraphics, assert painted pixels + hover/active
pnpm screenshot     # same, and rewrite screenshots/*.png
pnpm typecheck      # includes test/style-contract.ts, the CanvasStyle ↔ effect-ui-canvas drift guard
```

effect-ui-canvas is pinned by commit (`github:neolectron/effect-ui-canvas#6bf86e4…`).
It ships TypeScript sources, so tests run through vitest, which transforms it
(Node does not strip types under `node_modules`).
