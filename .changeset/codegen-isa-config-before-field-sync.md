---
"@memberjunction/codegen-lib": patch
---

CodeGen: the run that first declares an IS-A relationship through additionalSchemaInfo `ISARelationships` now generates the child's views and procedures correctly. ManageMetadata set `Entity.ParentID` from config only after the first field sync, so the child's inherited fields were not synced before the SQL pass, and its spCreate/spUpdate and the views joining it were generated from columns a migration had just dropped. Those statements failed until a second run. The IS-A config now applies before the field sync. The IS-A field sync also no longer reports a collision for the stale, still non-virtual EntityField row of a child column that is gone from the base table; it converts that row into the inherited field.
