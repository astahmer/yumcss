# Follow-up: five generated adapters fail the scheduled proof

[Scheduled Pivot proof matrix, Dec 7](https://github.com/astahmer/yumcss/actions/runs/47832335510) passed the pinned corpus and browser adapter proof, then failed **Typecheck generated adapter output against real packages** (`pnpm run pivot:proof:adapter-output`): 25 passed, 5 failed.

| Fixture                   | First actionable diagnostic                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `vanilla-extract-example` | Generated `HelloWorld.css.tsx` uses `runtimeCss` before declaration (TS2448/TS2454).                      |
| `jss-nested-benchmark`    | Generated `src/examples/inline/app.tsx` has two possibly undefined accesses (TS2532).                     |
| `aphrodite-api-test`      | Generated tests still access Aphrodite class internals (`_name` and `empty`) on strings (TS2339).         |
| `solid-styled-runtime`    | Generated JSX passes `className` where Solid expects `class`, and a theme lookup loses its `colors` type. |
| `mantine-style-props`     | Generated native `span` and `time` elements retain the library props `inline` and `inherit`.              |

Use the pinned references and workflow environment to reproduce. Add a focused regression fixture for each lowering or report an explicit unsupported residual when semantics cannot be preserved. Close this follow-up when the executable matrix reports all 30 cases passing; do not suppress diagnostics to turn the gate green.
