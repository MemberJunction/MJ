---
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/actions-base": minor
"@memberjunction/ai-mcp-server": minor
"@memberjunction/ai-vector-dupe": minor
"@memberjunction/ai-vector-sync": minor
"@memberjunction/ai-vectors-memory": minor
"@memberjunction/cli": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/communication-engine": minor
"@memberjunction/content-autotagging": minor
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/data-context": minor
"@memberjunction/entity-communications-server": minor
"@memberjunction/entity-documents": minor
"@memberjunction/excel-addin-server": minor
"@memberjunction/export-engine": minor
"@memberjunction/feature-pipelines-engine": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/inbox-server": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/messaging-adapters": minor
"@memberjunction/mobile-app": minor
"@memberjunction/ng-artifacts": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-clustering": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboard-viewer": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-data-viewer": minor
"@memberjunction/ng-entity-relationship-diagram": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-hierarchy-tree": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/ng-link-directives": minor
"@memberjunction/ng-react": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/react-runtime": minor
"@memberjunction/search-engine": minor
"@memberjunction/server": minor
"@memberjunction/sql-parser": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/task-graph": minor
"@memberjunction/testing-engine": minor
"@memberjunction/viewing-core": minor
"@memberjunction/entity-forms-core": minor
"@memberjunction/record-cloning": minor
"@memberjunction/record-set-processor": minor
---

Declared (virtual) columns: an entity's `Configuration.AdditionalSchemaInfo` (or `additionalSchemaInfo.json`) can declare columns CodeGen calculates in the base view or adds to the table, and settings for existing fields.

- Eleven junction and action entities gain a `RecordName` name field, and four entities gain an `EntityAction` name column.
- A name field someone pinned by hand stays the name, also when an upgrade adds a declared one; CodeGen warns about it.
- A declared column is hidden from users who may not read what it is built from, and from everyone when it reads a server-only field, or an encrypted field the API may not decrypt.
- CodeGen applies and retracts value lists, and materializes base views, only for entities in the schemas it manages.
- A comment that quotes a hidden declared column or is anchored to one is hidden from the same users, and a comment is refused when the server cannot read the record to check it.
- `spDeleteUnneededEntityFields` keeps the field of every declared column until CodeGen has finished removing the column.
- Only a metadata push may set `Entity.Configuration.AdditionalSchemaInfo`, and only CodeGen may set `EntityField.Configuration.DeclaredColumn`.
- `GetEntityRecordNames` makes one query per entity batch and reports a failed lookup separately from "no name".
- `baseViewExcludedFields` no longer leaves out other computed columns.
- On PostgreSQL, user search covers a declared text column that is marked searchable, although its field has no recorded length.
- On PostgreSQL, rewriting a base view keeps the grants and the comment a database administrator gave it.
- Sort, date and total pickers in views no longer offer fields hidden from the user.
