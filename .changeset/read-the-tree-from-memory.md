---
"yumcss": patch
---

Builds read the parser's syntax tree straight from its memory instead of through JSON, on 64-bit machines with Node 22 or later. This reserves 6 GiB of address space, not memory; where that is refused, the build falls back to JSON with the same output. Checked on Linux and macOS. Windows keeps the JSON path.
