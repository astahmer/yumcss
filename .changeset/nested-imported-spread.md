---
"yumcss": patch
---

Fix imported literal style objects whose values reference same-module constants (spreads or template interpolation): their nested-rule properties now emit CSS and fold at build time instead of being silently dropped, and a spread marked static that cannot be evaluated keeps a residual instead of vanishing.
