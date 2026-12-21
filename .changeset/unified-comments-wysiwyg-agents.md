---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/notifications": minor
"@memberjunction/ai-agents": minor
"@memberjunction/server": minor
"@memberjunction/ng-shared": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-base-forms": minor
"@memberjunction/ng-artifacts": minor
---

Unified commenting, in-place WYSIWYG suggestions, dedicated `Comment Mention` notifications with end-to-end anchor deep-links, and calm fire-and-forget `@Agent` comment execution across MJ Docs, MJ Sheets, MJ Slides, and Data Entity Records.

- Added the dedicated `Comment Mention` notification type and `Comment Mention - Email` template in `metadata/notifications/` and `metadata/templates/`, decoupled from `Resource Shared`.
- Fixed mention notification routing (`Entity` name on record comments, `Artifacts` resource type for `MJ: Artifacts` / `MJ: Conversation Artifacts`, `{ type: 'conversation', conversationId, messageId }` for unanchored chat mentions), `NavigationService.OpenEntityRecord` / `OpenArtifact` query-param forwarding, and `RecordResource` / `ArtifactResource` anchor deep-link round-tripping.
- Added the unified fire-and-forget `InvokeAgentInCommentThread` GraphQL mutation with `AgentRunStatusPublisher` + `StartLivenessPulse` calm working state, `AgentRunner.persistProgressToDetail` option (preventing noisy step-by-step progress overwrites in comment threads), A19 `MarkServerAuthoredReply()` fixes across `DocumentCollaborationResolver` and `artifact-comment-suggestion-helper`, and resolve/reopen authorization for collaborators on plain anchored comments.
- Added reusable L2 `<mj-comment-composer>` and `<mj-comment-mention-text>` components (shared across Docs, Sheets, Slides, and Record Comments), upgraded inline `MJ: Field Suggestions` previews on form fields, and upgraded MJ Docs, MJ Sheets, and MJ Slides with in-place WYSIWYG track-changes/redlines, Suggesting/Clean Preview toggles, and anchored margin comment cards.
