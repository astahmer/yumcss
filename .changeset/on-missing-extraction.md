---
"yumcss": patch
---

`yumcssExtractVite` takes `onMissingExtraction: "warn" | "error" | "off"` (default `"warn"`, the current behaviour). `"error"` fails the build after listing every `css.class(...)` call site in the file whose arguments cannot be extracted, instead of printing one warning line per site that is easy to lose in a build log. A non-extractable call site produces a class name with no CSS rule, so a monorepo that shares style objects across packages wants `"error"`.
