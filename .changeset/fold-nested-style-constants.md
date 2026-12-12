---
"yumcss": patch
---

Fold `css.class()` / `css()` calls whose style constant is nested inside another constant written with `as const` or `satisfies`. A shape such as `const press = { phone: touchTarget, touch: touchTarget } as const` used in a multi-argument `css.class(base, press, sizeMd, …)` keeps its classes at build time again, instead of shipping the `css()` runtime and warning `Cannot statically extract css.class argument` at every call site.
