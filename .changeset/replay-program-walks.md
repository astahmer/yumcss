---
"yumcss": patch
---

Walk each parsed file once: the Vite plugin's passes over one file now replay the first walk instead of traversing the same program again.
