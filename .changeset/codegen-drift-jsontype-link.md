---
"@memberjunction/core-entities": patch
---

Regenerate the `IAIConfiguration` JSONType interface blocks in `MJCoreEntities` with CodeGen. A hand sync had copied the interface file's doc comments verbatim, so the type names they reference (`{@link RealtimeUnitPrice.Unit}` and others) lacked the entity-class prefix CodeGen adds. CodeGen re-emitted the prefixed names whenever the `__mj` schema regenerated, which failed the CodeGen drift gate on `next`. Comment-only change; no type or runtime change.
