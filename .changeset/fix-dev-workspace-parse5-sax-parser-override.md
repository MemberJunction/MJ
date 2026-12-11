---
"@memberjunction/cli": patch
---

Pin `parse5-sax-parser` to `8.0.0` in `mj dev workspace` overrides whenever `parse5` is pinned to `8.0.x` (such as `'parse5@^8': '8.0.0'`), preventing `parse5-sax-parser@8.0.1` from floating ahead of `parse5@8.0.0` and crashing Angular 21 `ng serve` with `this.tokenizer.flushCurrentCharacterToken is not a function`.
