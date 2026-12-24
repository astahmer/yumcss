---
"yumcss": patch
---

Production builds are faster on large projects, with the same generated styles. One large app's Vite build went from 8.6 s on 0.2.5 to 6.1 s (medians of six alternating builds on a 12-core Linux machine).

- Files that merely contain the text `css` or a backslash are no longer parsed. Only files whose imports can reach a CSS source are.
- The parser's syntax tree is read straight from its memory instead of through JSON, on 64-bit Linux and macOS with Node 22 or later. This reserves 6 GiB of address space, not memory; where that is refused, the build falls back to JSON with the same output. Windows keeps the JSON path.
- Each pass over a file visits only the kinds of syntax it needs instead of the whole file.
- Recording where each style was written no longer recounts the lines of the whole file for every style.
