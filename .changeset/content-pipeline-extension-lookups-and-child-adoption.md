---
"@memberjunction/content-pipeline": minor
---

An IS-A extension of Content Items gets its file type and content type at hydration, and a producer adopts the rows it lists that have no parent yet.

**Lookups on an extension's items.** A `Lookup` field (`FileType`, `ContentType`) hydrates from the view's joined name column. An extension's base view carries the inherited `ContentFileTypeID` / `ContentTypeID` but not those names, so its items reached every stage with no file type or content type: Segment's `Cleaners` map could never match and Extract lost the stored file type. `WorkingRecordHydrator.Hydrate` now fills such a field from its foreign key. The name ↔ ID resolution the committer did privately is `LookupNames` (exported), shared by both: it reads `KnowledgeHubMetadataEngine`'s cached rows, refreshes once on a miss, and a new lookup entity is one entry in its table.

**Adopting an existing child.** A produced child that matches a row already in the database by `(ContentSourceID, URL)` reuses that row. When the row has no `ParentID` yet (it was first written top-level, for example by an import or an older manifest expansion), the committer now links it to the producer, so re-expanding a manifest or archive makes its old rows its children: Sync then leaves them alone and deleting the producer cascades to them. A row that already has a parent is never moved, and a row is never made its own child. The adoption is a structural write, like an extension-row attachment: it is saved (and listed in `ColumnsWritten`) even when nothing else changed, but it resets no stage and refreshes no vector.
