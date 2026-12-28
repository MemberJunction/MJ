---
"@memberjunction/display-core": patch
"@memberjunction/viewing-core": patch
---

Align `ColumnLayoutEngine.GetFieldPriority` in `@memberjunction/display-core` with contact/directory semantic priorities (`OrganizationType`, `CurrentOrganizationName`, `PrimaryEmail`, `Website`, `PrimaryPhone`, `Status`) and prevent a secondary `Title` column from claiming `SemanticRole: 'title'` in `EntitySchemaAdapter` when the entity already declares an explicit `IsNameField` (such as `People.DisplayName`).
