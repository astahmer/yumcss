---
"yumcss": patch
---

Builds no longer parse files that merely contain the text `css` or a backslash. Only files whose imports can reach a CSS source are parsed.
