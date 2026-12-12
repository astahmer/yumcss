# yumcss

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
