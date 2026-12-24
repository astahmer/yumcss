# @yumcss/codemod

## 0.2.6

### Patch Changes

- Updated dependencies [[`ee12657`](https://github.com/astahmer/yumcss/commit/ee1265712174d2e3b6678571b7e77bcbe07e8a02)]:
  - yumcss@0.2.6

## 0.2.5

### Patch Changes

- Updated dependencies [[`5ae9942`](https://github.com/astahmer/yumcss/commit/5ae9942d9913959ad76d1ec97ae156b6f847f5b6), [`015f6c1`](https://github.com/astahmer/yumcss/commit/015f6c19f6ad0c382fef87054a15363837997648), [`de34e6d`](https://github.com/astahmer/yumcss/commit/de34e6d1035930f52813251720d3d56184a98b68)]:
  - yumcss@0.2.5

## 0.2.4

### Patch Changes

- Updated dependencies [[`d6e51a1`](https://github.com/astahmer/yumcss/commit/d6e51a159ea2786ad968e66e998a617d9aea8e24)]:
  - yumcss@0.2.4

## 0.2.3

### Patch Changes

- Updated dependencies []:
  - yumcss@0.2.3

## 0.2.2

### Patch Changes

- Updated dependencies [[`4b83fff`](https://github.com/astahmer/yumcss/commit/4b83ffffb90b79412fe1fe364279fd7e5c72f9a7), [`dd56098`](https://github.com/astahmer/yumcss/commit/dd560986e5d59f3cb7e79e5220f5c97c260d8425)]:
  - yumcss@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [[`5f6ec75`](https://github.com/astahmer/yumcss/commit/5f6ec750eb0235fc0731ababf5d29e11ac3f8c71)]:
  - yumcss@0.2.1

## 0.2.0

### Patch Changes

- Updated dependencies [[`762afdd`](https://github.com/astahmer/yumcss/commit/762afdd397ea23743eebff4de7ff19ed549fcff5)]:
  - yumcss@0.2.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`71363e4`](https://github.com/astahmer/yumcss/commit/71363e4c81b0285679beb9084e24825c8187bdc9)]:
  - yumcss@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [[`c250346`](https://github.com/astahmer/yumcss/commit/c250346b7615648b1aa713089b78d4c2e152abb4)]:
  - yumcss@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [[`25b8a5d`](https://github.com/astahmer/yumcss/commit/25b8a5d106fe65fc55fb6f5fb0b64f9e94c2ef89)]:
  - yumcss@0.1.2

## 0.1.1

### Patch Changes

- [`8aeed9d`](https://github.com/astahmer/yumcss/commit/8aeed9de7a11852be1d34df00a8c454071ce2572) Thanks [@astahmer](https://github.com/astahmer)! - Migrations from vanilla-extract, JSS, Aphrodite, solid-styled-components and Mantine now produce modules that typecheck against the real packages: vanilla-extract `@property` registrations run after the runtime binding, JSS `applyTo` tolerates a missing element, Aphrodite keeps rules named like pseudos (`empty`, `hover`) and maps `rule._name` to the class name, solid-styled hosts use `class` and read the theme through `useTheme`, and Mantine components whose look depends on the component (`Center` with a component override, `Text inherit`) stay Mantine components with an explicit residual. Bamboo migrations no longer leave a bare `import "styled-system/css"` behind, and complete Vanilla Extract, MUI and Mantine migrations to YumCSS no longer leave a bare import of their runtime package. Vue styled components migrated to YumCSS pass their fallthrough `class` through Vue's `normalizeClass`, so the generated component typechecks.

## 0.1.0

### Minor Changes

- [`70bc179`](https://github.com/astahmer/yumcss/commit/70bc17988ce63d2f092e85e1607460512cf46dab) Thanks [@astahmer](https://github.com/astahmer)! - Release preparation: publishable package metadata (files/engines/repository/license),
  changesets wiring, provenance-enabled publish workflow, pack-smoke tests. No runtime changes.

- [`a5c9674`](https://github.com/astahmer/yumcss/commit/a5c9674996bb24f81fe9fd5dbfac1914fb58b466) Thanks [@astahmer](https://github.com/astahmer)! - Complete the CSS-in-JS pivot foundations with shared source scanning, explicit
  Panda discovery stages, target-aware semantic lowerings, validator evidence,
  and additional ecosystem migration adapters and fixtures.

### Patch Changes

- Updated dependencies [[`5dd25e9`](https://github.com/astahmer/yumcss/commit/5dd25e962eace16a83c2d0057c1334886f4f2c09), [`70bc179`](https://github.com/astahmer/yumcss/commit/70bc17988ce63d2f092e85e1607460512cf46dab), [`a5c9674`](https://github.com/astahmer/yumcss/commit/a5c9674996bb24f81fe9fd5dbfac1914fb58b466), [`c2baca5`](https://github.com/astahmer/yumcss/commit/c2baca5270778bc18aee6d9b3d67474252a2a9d4)]:
  - yumcss@0.1.0
