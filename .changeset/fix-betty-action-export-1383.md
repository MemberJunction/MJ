---
"@memberjunction/core-actions": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Restore the `BettyAction` barrel export in `@memberjunction/core-actions` (omitted in `60d92ca53a`) and regenerate the `@memberjunction/server-bootstrap` and `@memberjunction/server-bootstrap-lite` class-registration manifests so `ClassFactory` resolves `DriverClass = "BettyAction"`.
