---
"yumcss": patch
---

Reload CSS compositions correctly when the YumCSS scan root differs from the Vite project root, such as in a monorepo. Vite resolves both the initial composition dependency graph and subsequent preset reloads relative to its own root.
