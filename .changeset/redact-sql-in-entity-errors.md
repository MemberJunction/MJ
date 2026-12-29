---
"@memberjunction/core": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/core-entities": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/messaging-adapters": patch
"@memberjunction/metadata-sync": patch
"@memberjunction/integration-engine": patch
"@memberjunction/core-actions": patch
"@memberjunction/scheduling-actions": patch
"@memberjunction/ng-credentials": patch
"@memberjunction/ng-dashboards": patch
---

Failed entity saves and deletes no longer hand the executed SQL to the caller. Before, a caller not restricted by field-level security received the provider's full error, including the generated statement, its literal values and the audit-trail JSON; the SQL is now removed for every caller (the server log keeps the original). Unique-key and foreign-key violations become plain messages built from metadata, for example "A User with this Email already exists." (with the key fields in `LatestResult.Errors`, so a form can highlight them) and "This Role can't be deleted because other records still reference it (User Roles via Role).", on the direct, delete and transaction-group paths. In a failed transaction group only the item a violation concerns is told about it; the others read that their change was rolled back. MJServer's Apollo server also removes provider SQL from any GraphQL error message as a last line of defence.

Code that reacts to a violation now reads a typed field instead of the message: `BaseEntityResult.ConstraintViolation` (`{ Kind: 'unique' | 'referenced' | 'missing-reference', EntityName, FieldNames, RelatedEntityName }`, no constraint name, value or SQL), checked with `IsUniqueViolation()` / `IsConstraintViolation()`. It reaches browser code through the GraphQL error's `extensions.constraintViolation`, a transaction group's serialized result and a remote graph save. The unique-key race recoveries (OAuth connected accounts and tokens, note promotion links, artifact version restore, inbound mailbox de-duplication), the integration engine's `DUPLICATE_KEY` / `FK_CONSTRAINT_VIOLATION` classification, the CRUD and scheduled-job delete actions, metadata-sync's troubleshooting tips and the credential and Theme Studio duplicate-name checks all use it.
