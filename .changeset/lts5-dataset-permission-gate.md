---
'@memberjunction/core': patch
'@memberjunction/core-entities': patch
'@memberjunction/graphql-dataprovider': patch
'@memberjunction/templates-base-types': patch
---

Security fix for engine dataset loading and the dataset cache: dataset configs can declare their constituent entities, which then go through the engine's read-permission check; the template and resource-type engines declare theirs; only a successful, dated dataset result is cached or counts as current.
