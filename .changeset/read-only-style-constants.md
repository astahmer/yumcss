---
"yumcss": patch
---

Fold `css.class()` / `css()` calls whose style constant also has read-only uses in the module (spread into another style, nested as a condition value, read as a member, or shadowed by a same-name parameter). Only a mutation of the constant, or a value that is not statically resolvable, keeps the call at runtime and warns at `file:line`.
