---
"yumcss": patch
---

`yumcssExtractVite` and `yumcssUnpluginCss.vite` now scan Vite's resolved `root` instead of `process.cwd()` when `root` is not set. Builds started from another folder (for example a monorepo root) no longer pick up unrelated projects' `css()` calls and fail with `Unknown condition`.
