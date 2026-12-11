---
"@yumcss/codemod": patch
---

Migrations from vanilla-extract, JSS, Aphrodite, solid-styled-components and Mantine now produce modules that typecheck against the real packages: vanilla-extract `@property` registrations run after the runtime binding, JSS `applyTo` tolerates a missing element, Aphrodite keeps rules named like pseudos (`empty`, `hover`) and maps `rule._name` to the class name, solid-styled hosts use `class` and read the theme through `useTheme`, and Mantine components whose look depends on the component (`Center` with a component override, `Text inherit`) stay Mantine components with an explicit residual. Bamboo migrations no longer leave a bare `import "styled-system/css"` behind, and complete Vanilla Extract, MUI and Mantine migrations to YumCSS no longer leave a bare import of their runtime package. Vue styled components migrated to YumCSS pass their fallthrough `class` through Vue's `normalizeClass`, so the generated component typechecks.
