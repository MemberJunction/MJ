---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ai-vector-sync": minor
"@memberjunction/ai-vector-dupe": minor
"@memberjunction/clustering-engine": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ng-clustering": minor
"@memberjunction/ng-dashboards": minor
---

Stop `Entity Vector Sync - Daily` from failing on Canon's Entity Documents (#7923). Canon vectorizes those documents itself and they have no vector index, but they shipped as `Search` documents, so the daily job tried to sync them, reported `Failed`, and skipped the real `Search` document of any entity that had both. They now have their own `Canon` Entity Document Type.

`EntityVectorSyncer.GetActiveEntityDocuments` returns every Active document of the requested type instead of silently keeping one per entity. Where one document must be chosen for an entity (`SearchEntity`, the check for duplicates at record entry, duplicate runs, and clustering), the choice now prefers a document that has a vector index, through the new `PickPreferredEntityDocument` in `@memberjunction/core`.

Documents that name no vector store are no longer offered where their vectors would be read: the Duplicates, Visualize and Cluster pickers and the Knowledge Hub threshold settings leave them out (`HasVectorStore`, `KnowledgeHubMetadataEngine.GetVectorBackedEntityDocuments`), and the Vectors page disables Sync for them. `DuplicateRecordDetector.FindCandidatesForValues` uses an entity's `Record Duplicate` document when it has one, and returns no candidates instead of throwing when the entity has only such documents.
