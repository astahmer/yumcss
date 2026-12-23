---
"yumcss": patch
---

Production builds spend much less time in the Vite plugin: a file's styles are extracted right after its transform, while its parse is still cached, and work only hot updates need is skipped. The emitted CSS and JavaScript are unchanged.
