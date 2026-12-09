---
"@memberjunction/core-entities-server": patch
---

Add `./dist/custom/query-extraction/index.js` to the package exports. Published Open App packages, for example `@askskip/server`, import `EnrichFieldTypesFromEntityMetadata` from this path. Without the entry, Node refuses the import (`ERR_PACKAGE_PATH_NOT_EXPORTED`) and MJAPI stops at start when such an app is installed.
