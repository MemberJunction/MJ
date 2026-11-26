---
"@memberjunction/cli": patch
---

`mj codegen manifest` skips an app shell that the enclosing `mj dev workspace` dropped (`--drop MJ=packages/MJAPI,packages/MJExplorer`), instead of failing MJ's root `postbuild` and with it the whole workspace build. The dropped shell is never installed, so there is no dependency tree to scan; the host shell that replaces it generates its own manifest.
