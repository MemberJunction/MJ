---
"@memberjunction/codegen-lib": patch
---

The class-registration manifest treats `export { X } from './m'` as making only `X` public. It collected every class `m` exports, so a registered class a package keeps private was written into the host manifest as a named import from the package root and the host failed to compile (TS2305).
