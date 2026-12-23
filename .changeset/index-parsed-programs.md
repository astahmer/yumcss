---
"yumcss": patch
---

The Vite plugin walks a parsed file faster and asks which constants are safe to fold once per file instead of once per pass. The emitted CSS and JavaScript are unchanged.
