---
"@memberjunction/ng-dashboards": patch
"@memberjunction/core-entities": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/ai-agents": patch
---

Fix remaining `next` CI failures:

- Isolate `UserInfoEngine.Instance` settings in `home-default-widgets.dom.test.ts` so collapse-state writes in earlier tests do not leak into subsequent pinned-widget DOM tests.
- Treat dual-module-load re-registration of built-in core Canon member adapters in `CanonMemberAdapterRegistry` as an idempotent no-op while preserving locked-adapter security invariants against external/spoofed overrides.
- Reconcile live native artifact RLS policies around temporary restricted role creation in `IT211` (`canon-wave3-access-control` `W3A1` and `W3A2`).
- Preload existing database index names in `SQLCodeGenBase` so missing auto-generated FK/soft-PK indexes (e.g., introduced via `mj sync push`) are force-logged and executed on the first CodeGen pass for warm-twice idempotency, and emit a bounded SQL preview in `codegen-idempotency-check.mjs` if Run 2 leaves behind a SQL log.
- Extract `loop-native-tool-step-builders.ts` from `loop-native-tool-router.ts` to keep the file under the 1,000-line `file-line-limit` standard.
