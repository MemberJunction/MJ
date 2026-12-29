---
"@memberjunction/integration-engine": patch
"@memberjunction/global": patch
---

A mapped custom property is now requested from the vendor. `FetchContext.RequestedSourceFields` was part of the connector contract but the engine never set it, so connectors for APIs that return only the properties they are asked for (HubSpot, Elevate, SFMC) requested their built-in list and a mapped property outside it never arrived (#6171). The engine now sends the distinct source fields of the active pull field maps with every page of a pull, plus the fields read by `combine` and `custom` transforms, the record filter and the source delete flag. The list is `undefined` when there is nothing to ask for, and discovery reads never carry it.

Fields that now arrive could have been written or matched on wrongly, so a sync is stricter:

- **Push-only field maps (`DestToSource`) no longer write on a pull.** Their source field still stays out of the overflow column. A pull of a map with only push-only field maps is skipped with an `ENTITY_MAP_HAS_NO_PULL_FIELD_MAPS` warning, in MemberJunction peer sync too.
- **A push sends a push-only field's local value whenever the vendor's differs**, whatever the conflict policy, because MJ owns it. A blank (null or `''`) is sent only when the last synced snapshot shows there was a value to clear, also when the vendor's record cannot be read first.
- **Clearing the last filled field of a record the vendor already has is now sent.** It used to be skipped as an empty update and never tried again.
- **A push matches MJ field names in any upper/lower case spelling**, so a pull map to `tier` and a push map from `Tier` are one two-way field and follow the conflict policy.
- **A key made of several fields matches existing rows only when every part has a value.** With a part missing, empty (`''`) or push-only, the record map decides, and a record with no record map is created.
- **A field excluded from sync is excluded in any upper/lower case spelling, and when it arrives inside a nested object**, so it is not written or kept in overflow. Its field map does not run at all, so a default value cannot stand in for it, in a key or anywhere else.
- **`partitionReconcile` now applies a source delete flag that is set or cleared** when no mapped field changed. The first sync after upgrading applies every partition of a map with a source delete flag once, because older partition snapshots do not record deletions.

`FieldTransformEngine.GetReferencedFields(expression)` in `@memberjunction/global` returns the record fields a custom expression reads, from the same parsed expression the engine evaluates.

Connector authors: add these names to the fields you already request, do not replace them, because the primary key, the watermark field and unmapped columns are not guaranteed to be in the list.
