---
"@memberjunction/conversations-runtime": patch
"@memberjunction/core-entities": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/server": patch
---

Resolve concurrency, lifecycle, and state synchronization bugs across conversation runtime streaming, liveness coalescing, bridge tracking, and mentions; `ConversationEngine` entity-event and cache-epoch handling; Angular conversation services and components (`ActiveTasksService`, `AgentStateService`, `ArtifactStateService`, `ComposerDraftStore`, `ConversationDetailWindowStore`, `DataCacheService`, `CollectionsFullViewComponent`, `ConversationChatAreaComponent`, `LibraryWorkspaceComponent`); and server collaboration, session janitor, orphan detail reconciliation, run event lookup, and integration pause/resume flows. Also:

- `ConversationBridge`: the workspace is reported inactive only when the last mounted workspace surface is destroyed; `NotifyWorkspaceActive` takes the surface as an optional second argument.
- `ConversationEngine`: a newer run of the same message replaces the cached run, with its own ID, on a remote save and on a refresh; a detail load is not cached when a message changed while it ran.
- `ArtifactCollaborationServer`: shutdown saves edits that arrive while it saves a room, and a server-side change to a room that was closed in the meantime fails instead of being lost.
- `IntegrationReactivateConnection`: a schedule that could not be resumed stays in the record and is named in the reply.
