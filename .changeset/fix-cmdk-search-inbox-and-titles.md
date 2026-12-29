---
"@memberjunction/ai-vectors-memory": patch
"@memberjunction/ai-vector-sync": patch
"@memberjunction/search-engine": patch
"@memberjunction/ng-search": patch
"@memberjunction/ng-explorer-core": patch
---

Fix Universal Search (`Cmd+K`) multi-word Inbox recall, empty-document vector pollution, nameless-entity title/snippet enrichment, and Unified Inbox thread navigation:

- **`@memberjunction/search-engine`**: Update `EntitySearchProvider` to query unquoted multi-word searches using the most selective token with all-token in-memory verification (plus a single saturation fallback) through RLS/FLS-enforced `RunView`, extract crisp titles and sender/body snippets for nameless entities such as `MJ: Inbox Messages` and `MJ: Inbox Threads`, and attach opaque `ThreadID` routing metadata for Inbox messages. Update `SearchEnricher` to normalize both `Title` and `RecordName` when `GetEntityRecordNames` returns empty and batch-hydrate fallback titles/snippets via RLS-enforced `RunView`.
- **`@memberjunction/ai-vectors-memory` & `@memberjunction/ai-vector-sync`**: Prevent empty/whitespace-only rendered `EntityRecordDocument` templates from being embedded or loaded into `SimpleVectorServiceProvider` similarity pools (while preserving `DocumentText IS NULL` legacy rows and honoring FLS on `DocumentText`).
- **`@memberjunction/ng-search` & `@memberjunction/ng-explorer-core`**: Render clean titles and non-placeholder snippets in the search suggest dropdown and omnibar, and route `MJ: Inbox Threads` / `MJ: Inbox Messages` search selections directly to the thread inside Unified Inbox.
