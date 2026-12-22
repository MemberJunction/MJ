---
"@memberjunction/conversations-runtime": patch
"@memberjunction/core-entities": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/server": patch
---

Resolve concurrency, lifecycle, and state synchronization bugs across conversation runtime streaming, liveness coalescing, bridge tracking, and mentions; `ConversationEngine` entity-event and cache-epoch handling; Angular conversation services and components (`ActiveTasksService`, `AgentStateService`, `ArtifactStateService`, `ComposerDraftStore`, `ConversationDetailWindowStore`, `DataCacheService`, `CollectionsFullViewComponent`, `ConversationChatAreaComponent`, `LibraryWorkspaceComponent`); and server collaboration, session janitor, orphan detail reconciliation, run event lookup, and integration pause/resume flows.
