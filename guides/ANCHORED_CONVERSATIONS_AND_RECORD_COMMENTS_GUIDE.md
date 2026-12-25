# Anchored Conversations, Typed Record Comments & Field Suggestions Guide

MemberJunction provides a unified **Anchored Conversations, Typed Record Comments & Field Suggestions** architecture built on top of `MJ: Conversations`, `MJ: Conversation Types`, `MJ: Comments` (IS-A `MJ: Conversations`), `MJ: Comment Types`, and `MJ: Field Suggestions` (IS-A `MJ: Comments`).

Instead of bolting separate comment or AI-suggestion tables onto individual domain entities, record discussions and structured field proposals are modeled once in MJ Core as typed, anchored conversations:
- **Multi-message threading** (`MJ: Conversation Details`) — created on demand only when someone posts a note or clicks **Discuss** on a suggestion
- **Unified L2 `@User` + `@Agent` composer & mention pills** (`<mj-comment-composer>`, `<mj-comment-mention-text>`, canonical `@{"type":"user"|"agent","id":"<uuid>","name":"<displayName>"}` wire tokens via string-aware brace matching)
- **Dedicated `Comment Mention` MJ Notifications & end-to-end anchor deep-links** (honoring In-App/Email/SMS user preferences, opening the exact record, artifact block/cell/slide, or chat message)
- **Unified fire-and-forget `@Agent` comment execution** (`InvokeAgentInCommentThread` via `CommentAgentResolver`, ephemeral PubSub progress, calm shimmer working pill, A19 `MarkServerAuthoredReply()` enforcement)
- **Shared resolution tracking** (`IsResolved`, `ResolvedByUserID`, `ResolvedAt` on `MJ: Conversations`, synchronized with `AnchorMetadata.status` for artifact threads and open to authorized collaborators)
- **Row-Level Security (RLS) and Field-Level Security (FLS)** enforced uniformly across `MJ: Conversations`, `MJ: Comments`, `MJ: Field Suggestions`, and `MJ: Conversation Details`
- **Declarative IS-A Subtype Chaining (`Entity.SubtypeSelector`)** — saving an `MJ: Field Suggestions` entity writes the `Conversation`, `Comment`, and `FieldSuggestion` rows atomically in one transaction

---

## 1. Entity Model & Two-Level IS-A Chain

```mermaid
erDiagram
    ConversationType ||--o{ Conversation : "TypeID (Type is virtual)"
    Conversation ||--o| Comment : "IS-A (PK = ID)"
    CommentType ||--o{ Comment : "CommentTypeID"
    Comment ||--o| FieldSuggestion : "IS-A (PK = ID)"

    ConversationType {
        uuid ID PK
        string Name
        string Code UK
        string ExtensionEntity
        string DriverClass
    }
    Conversation {
        uuid ID PK
        uuid TypeID FK
        string Type "Virtual from TypeID"
        uuid LinkedEntityID FK
        string LinkedRecordID
        string AnchorType
        string AnchorKey
        json AnchorMetadata
        bit IsResolved
        uuid ResolvedByUserID FK
        datetimeoffset ResolvedAt
    }
    Comment {
        uuid ID PK,FK
        uuid CommentTypeID FK
    }
    CommentType {
        uuid ID PK
        string Name
        string Code UK
        string ExtensionEntity
        string DriverClass
        string UIDriverClass
        json AllowedAnchorTypes
    }
    FieldSuggestion {
        uuid ID PK,FK
        string SuggestedValue
        decimal Confidence
        string Source
        string Outcome
        uuid AIPromptRunID FK
    }
```

### 1.1 Schema Entities (Migrations `v6.2.x` & `V202611091230__v6.3.x`)

| Entity | Relationship | Key Columns | Purpose |
| :--- | :--- | :--- | :--- |
| **`MJ: Conversation Types`** | Lookup / Type Table | `Name`, `Code` (unique), `Description`, `ExtensionEntity`, `DriverClass` | Seeded with `Chat` (`CHAT`), `Skip` (`SKIP`), `Routine` (`ROUTINE`), `Meeting Room` (`MEETING_ROOM`), and `Comment` (`COMMENT`, `ExtensionEntity = 'MJ: Comments'`), plus any custom legacy `Conversation.Type` values migrated during upgrade. |
| **`MJ: Conversations`** | IS-A Root | `TypeID` (FK), virtual `Type`, `LinkedEntityID`, `LinkedRecordID`, `AnchorType`, `AnchorKey`, `AnchorMetadata`, `IsResolved`, `ResolvedByUserID`, `ResolvedAt` | Declares `SubtypeSelector` (`Path: "TypeID.ExtensionEntity"`, `AutoEnsureOnSave: true`, `Driver: { Path: "TypeID.DriverClass", BaseClass: "ConversationTypeDriver" }`). |
| **`MJ: Comments`** | IS-A `MJ: Conversations` | `ID` (PK/FK to `Conversation.ID`), `CommentTypeID` (FK) | Extension entity for the `Comment` conversation type. Declares `SubtypeSelector` (`Path: "CommentTypeID.ExtensionEntity"`, `AutoEnsureOnSave: true`, `Driver: { Path: "CommentTypeID.DriverClass", BaseClass: "CommentTypeDriver" }`, `UIDriver: { Path: "CommentTypeID.UIDriverClass" }`). |
| **`MJ: Comment Types`** | Lookup / Type Table | `Name`, `Code` (unique), `ExtensionEntity`, `DriverClass`, `UIDriverClass`, `AllowedAnchorTypes` (`JSONType = 'CommentTypeAllowedAnchorTypes'`) | Seeded with **Comment** (`COMMENT`, plain note) and **Field Suggestion** (`FIELD_SUGGESTION`, `ExtensionEntity = 'MJ: Field Suggestions'`, `DriverClass = 'FieldSuggestionCommentDriver'`, `UIDriverClass = 'FieldSuggestionCardComponent'`, `AllowedAnchorTypes = ['Field']`). |
| **`MJ: Field Suggestions`** | IS-A `MJ: Comments` | `ID` (PK/FK to `Comment.ID`), `SuggestedValue`, `Confidence`, `Source` (`LLM`, `Integration`, `Agent`, `Person`), `Outcome` (`Accepted`, `Rejected`, `Superseded`), `AIPromptRunID` | First shipped structured comment subtype. Stores proposed field values without overwriting record truth until accepted by an authorized user or superseded by authoritative data. |

### 1.2 Virtual `Conversation.Type` & Release / GraphQL Migration Note

In MJ 6.3 (`V202611091230__v6.3.x__Conversation_Types_Comments_And_Field_Suggestions.sql`), the physical `Conversation.Type` column was replaced by `Conversation.TypeID` (`NOT NULL`, referencing `MJ: Conversation Types`):
- **Reads & Filters Stay Unchanged**: Because the foreign key is named `TypeID`, CodeGen exposes `Type` on `vwConversations` (and inherited IS-A views `vwComments` and `vwFieldSuggestions`) as a read-only virtual column. Existing `RunView` filters such as `Type = 'Skip'` or `Type = 'Comment'` and property reads (`conversation.Type`) continue to work identically.
- **TypeScript Writers Use `TypeID` + `CONVERSATION_TYPE_CODES`**: `ConversationEngine.Instance.TypeByCode(CONVERSATION_TYPE_CODES.ROUTINE)` resolves the cached `MJConversationTypeEntity` row without magic strings. When `TypeID` is omitted on a new conversation, `MJConversationEntityServer` defaults `TypeID` to `Comment` when `AnchorType IS NOT NULL` and to `Chat` otherwise.
- **⚠️ Breaking Change for External GraphQL Mutation Callers**: Because `Conversation.Type` is now a virtual view column (`IncludeInGeneratedForm = 0`, no stored-procedure parameter), `CreateMJConversationInput` and `UpdateMJConversationInput` no longer include `Type`. External GraphQL clients that previously sent `Type` in `CreateMJConversation` or `UpdateMJConversation` mutations must either omit `Type` (to accept the server default) or pass `TypeID`.

### 1.3 Constraints & Indexes
- **`CK_Conversation_AnchorType`**: Enforces valid `AnchorType` values (`NULL`, `'Contribution'`, `'DocBlock'`, `'Field'`, `'Group'`, `'Record'`, `'Section'`, `'SheetRange'`, `'SlideRegion'`).
- **`CK_Conversation_AnchorLinkBinding`**: Enforces `AnchorType IS NULL OR (LinkedEntityID IS NOT NULL AND LinkedRecordID IS NOT NULL)`.
- **`IDX_Conversation_LinkedRecord_Anchor_Type`**: Composite index on `(LinkedEntityID, LinkedRecordID, AnchorType, TypeID)` (plus `AnchorKey`, `IsResolved`) for sub-millisecond anchored note/suggestion loading while keeping anchored threads isolated from main AI chat lists (`AnchorType IS NULL AND LinkedEntityID IS NULL`).

---

## 2. Strongly-Typed JSON Metadata (`IConversationAnchorMetadata`)

Defined in `metadata/entities/JSONType-interfaces/IConversationAnchorMetadata.ts` and generated onto `MJConversationEntity.AnchorMetadataObject` (inherited by `MJCommentEntity` and `MJFieldSuggestionEntity`):

```typescript
export interface IConversationAnchorMetadata {
    /** Friendly display label of the anchor target at the time the comment was created */
    anchorDisplayName?: string;
    /** Target field code name when AnchorType is 'Field' */
    fieldName?: string;
    /** Collapsible panel SectionKey containing the target field or section */
    sectionKey?: string;
    /** Friendly display name of the section */
    sectionDisplayName?: string;
    /** Left-nav rail group key containing the target section */
    groupKey?: string;
    /** Friendly display name of the rail group */
    groupDisplayName?: string;
    /** Formatted snapshot of the field's value at the moment the thread was started */
    quotedValue?: string;
    /** Field names on the linked entity whose FLS read permission is required to view this thread */
    restrictedFields?: string[];
    /** Optional character/block range for rich-text or document blocks */
    selectionRange?: {
        startOffset?: number;
        endOffset?: number;
        blockId?: string;
    };
}
```

> **Type Derivation Rule**: Always derive value-list unions from generated entity types (`MJConversationEntity['AnchorType']`, `MJFieldSuggestionEntity['Source']`, `MJFieldSuggestionEntity['Outcome']`) rather than hand-copying string unions.

---

## 3. Comment Type Drivers & Field Suggestion Lifecycle

Each `MJ: Comment Types` row can name a server/shared behavior driver (`DriverClass`, extending `CommentTypeDriver` -> `EntitySubtypeDriverBase`) and an Angular card renderer (`UIDriverClass`, extending `EntitySubtypeUIDriverBase`).

### 3.1 `CommentTypeDriver` & `FieldSuggestionCommentDriver`

`FieldSuggestionCommentDriver` (`@RegisterClass(CommentTypeDriver, 'FieldSuggestionCommentDriver')` in `@memberjunction/core-entities`) implements the full lifecycle for `MJ: Field Suggestions`:

1. **Anchor & Entity Opt-In Validation (`Validate` & `MJFieldSuggestionEntityServer`)**:
   - Verifies `AnchorType === 'Field'` (matching `CommentType.AllowedAnchorTypes = ['Field']`), a valid `AnchorKey` naming an existing `EntityField` on the linked entity, and that the linked entity allows `'FIELD_SUGGESTION'` in `EntityInfo.AllowedCommentTypeCodes`.
2. **Accept & Undo (`ConversationEngine.AcceptFieldSuggestion` -> `FieldSuggestionCommentDriver.OnAccept` / `OnUndo`)**:
   - Permitted for **any human user with `Update` permission on the target record and target field** (subject to `entityInfo.AllowUpdateAPI`, entity `CanUpdate` permission, target-record RLS, and FLS `IsFieldUpdatableByUser(field, user)` — not restricted exclusively to the record owner). Executing agents are refused from directly accepting suggestions (`Accepted` requires explicit human action; autonomous writes must satisfy auto-apply policy as `Auto Applied`).
   - Coerces `SuggestedValue` to the field's MJ scalar/boolean/numeric/date type and saves the target record normally as `acceptingUser` — so **`MJ: Record Changes` auditing, server-side entity hooks, and FLS apply identically to a manual user edit**.
   - Marks the suggestion `Outcome = 'Accepted'`, snapshots `PreviousValue`, and stamps `AppliedAt`, `AppliedByUserID`, `IsResolved = true`, `ResolvedByUserID`, `ResolvedAt`. `OnUndo` restores `PreviousValue` transactionally under the same `Update` permission gate when the target field still matches the applied value (checked via read-then-save inside `BeginEntityTransaction()` under default `READ COMMITTED` isolation without a row lock or conditional `WHERE` predicate).
3. **Reject (`ConversationEngine.RejectFieldSuggestion` -> `FieldSuggestionCommentDriver.OnReject`)**:
   - Requires the exact same entity and field update permissions on the target field as `Accept`.
   - Marks the suggestion `Outcome = 'Rejected'`, `IsResolved = true`, `ResolvedByUserID = rejectingUser.ID`, `ResolvedAt = new Date()` without modifying the target record.
4. **Automatic Superseding (`AfterSave` & `FieldSuggestionPostSaveHook`)**:
   - **Newer Suggestion Supersedes Older**: When a new open `MJ: Field Suggestions` row is saved for `(LinkedEntityID, LinkedRecordID, AnchorKey)`, `FieldSuggestionCommentDriver.AfterSave()` automatically marks any older unresolved suggestion on that same field as `Outcome = 'Superseded'` and `IsResolved = true`.
   - **Direct Field Edit Supersedes Pending Suggestions (`PostSaveHook`)**: `@memberjunction/core` provides a generic `'PostSave'` provider hook (`PostSaveHook`, fired after `BaseEntity` commits a create or update with `ChangedFieldNames`). `FieldSuggestionPostSaveHook` (`@memberjunction/core-entities-server`) listens for saves on entities that opt into `FIELD_SUGGESTION`, resolves each open comment's `CommentTypeDriver`, and invokes `OnRecordChanged()`, automatically marking pending suggestions for modified fields as `Outcome = 'Superseded'` and `IsResolved = true` (skipping the suggestion currently being accepted via `AcceptFieldSuggestion`).
5. **Zero-Noise Discussion (`Discuss`)**:
   - Creating a `Field Suggestion` does **not** require creating an `MJ: Conversation Details` message row. Message rows exist only if a user or agent clicks **Discuss** on the suggestion card to start a thread inside that suggestion's conversation.

### 3.2 Entity-Level Opt-In (`MJ: Entities.Configuration.Comments`)

Administrators and Open Apps configure commenting and allowed comment types per entity in `MJ: Entities.Configuration`:

```json
{
  "Comments": {
    "Enabled": true,
    "RequiredPermission": "Read",
    "AllowedRoles": ["Developer", "Reviewer"],
    "AllowedCommentTypes": ["COMMENT", "FIELD_SUGGESTION"]
  }
}
```

- **`Enabled`** (`boolean`, default `true`): Set to `false` to disable all record commenting on the entity (`EntityInfo.AllowRecordComments === false`).
- **`RequiredPermission`** (`'Read' | 'Update'`, default `'Read'`): Controls whether starting/replying to plain comments requires `CanRead` or `CanUpdate` (`EntityInfo.CanUserComment(user)`). Accepting or rejecting a `Field Suggestion` **always** requires update permission on both the entity and the target field regardless of `RequiredPermission`.
- **`AllowedRoles`** (`string[]`, optional): Restricts commenting to users holding at least one listed role name or ID.
- **`AllowedCommentTypes`** (`string[]`, default `['COMMENT']`): Lists the `MJ: Comment Types.Code` values permitted on this entity (`EntityInfo.AllowedCommentTypeCodes`, `EntityInfo.IsCommentTypeAllowed(code)`). Plain notes (`'COMMENT'`) are enabled by default; structured types such as `'FIELD_SUGGESTION'` are opt-in per entity (e.g., `MJ_BizApps_Tasks: Tasks`, `GitHubIssueTask`, `GitHubPullRequestTask`).

---

## 4. Security Architecture: RLS & Two-Stage FLS Protection Across All IS-A Views

Anchored conversations, comments, and field suggestions share one defense-in-depth security pipeline across `@memberjunction/core-entities` and `@memberjunction/core-entities-server`:

### 4.1 Server-Side `PostRunView` Enforcement (`AnchoredConversationPostRunViewHook`)
Registered via `RegisterProviderHook('PostRunView', AnchoredConversationPostRunViewHook)` in `@memberjunction/core-entities-server` and `MJServer`, every server-side `RunView` against **`MJ: Conversations`**, **`MJ: Comments`**, **`MJ: Field Suggestions`**, or **`MJ: Conversation Details`** automatically filters out any row whose linked record fails `UserCanReadLinkedRecord` (RLS) or whose target/stamped fields fail `IsConversationHiddenByFieldSecurity` (FLS) for `contextUser` — even when callers request narrow `Fields` projections that omit `AnchorType`, `AnchorKey`, or `LinkedEntityID`.

### 4.2 Field-Level Security (FLS) — Read Gate & `quotedValue` Redaction
When `entityInfo.EffectiveReadFieldSecurityApplies === true` (field security, or a declared column), `IsConversationHiddenByFieldSecurity(entityInfo, user, anchorType, anchorKey, anchorMetadata)` computes `denied = entityInfo.GetEffectiveDeniedReadFields(user)` and hides the note or suggestion in 0ms when:
1. `AnchorType === 'Field'` and `denied.has(anchorKey.toLowerCase())` — **a `Field Suggestion` on a field the user cannot read is completely invisible**, OR
2. `AnchorMetadataObject.fieldName` is in `denied`, OR
3. Any field listed in `AnchorMetadataObject.restrictedFields` is in `denied`.

The server (`MJConversationEntityServer.Save()`) strips `AnchorMetadataObject.quotedValue` whenever reading the target field can be restricted (`entityInfo.IsReadRestrictable(field)`: it has field permissions, or it is a declared column or a copy of one) or `Encrypt === true`. The client (`<mj-form-field>` and `<mj-record-comments>`) already leaves it out for fields with field permissions or `Encrypt`.

### 4.3 Write-Time Unanchored Comment Classifier (`InspectAndStampRestrictedFieldsForComment`)
On every `MJConversationDetailEntityServer.Save()` belonging to an anchored thread (`AnchorType != null`) on an entity with field security or a declared column (`EffectiveReadFieldSecurityApplies`), `InspectAndStampRestrictedFieldsForComment()` runs the two-stage lexical/author-readable-value + governed `AIPromptRunner` classifier (`'Anchored Comment Restricted Field Classifier'`), rejecting unauthorized restricted-field references with a generic non-oracle error and stamping authorized references into `AnchorMetadataObject.restrictedFields`. The values are read as the author; if that read fails, the comment is refused. Naming a field with field permissions counts as a reference. Naming a declared column does not, because its name is often an everyday word such as `Account`: only its value, a field anchor on it, or the AI classifier restricts the comment.

### 4.4 Dedicated `Comment Mention` Notifications & End-to-End Anchor Deep-Links

`@mention` delivery uses a dedicated **`Comment Mention`** notification type instead of piggybacking on `Resource Shared`:

- **Metadata & Email Template**:
  - `metadata/notifications/.comment-mention-type.json` seeds **`Comment Mention`** (`ID: B1E7DFDC-5D2E-4F61-9120-3D0C4633AA00`, `DefaultInApp: true`, `DefaultEmail: true`, `DefaultSMS: false`, `AllowUserPreference: true`, `Icon: "fa-solid fa-at"`, `AutoExpireDays: 30`, `Priority: 10`).
  - `metadata/templates/.comment-mention-email-template.json` seeds **`Comment Mention - Email`** backed by `metadata/templates/templates/comment-mention-email.html`.
- **Handler Registration & Fallback (`packages/Communication/notifications/src/mentionNotificationHandler.ts`)**:
  - `CreateCommentMentionHandler()` routes `MentionNotificationInput` payloads through `NotificationEngine.Instance.SendNotification` using `typeNameOrId: 'Comment Mention'`, honoring per-user channel preferences and supplying `authorName`, `resourceName`, `anchorLabel`, `commentPreview`, `resourceUrl` (via `BuildMentionResourceUrl`), and `isAnchored` template data.
  - `RegisterCommentMentionNotificationHandler()` auto-registers on package import; `CreateMentionNotification` (`packages/MJCoreEntities/src/custom/Permissions/mentionNotification.ts`) falls back to `CreateShareNotification` only when no handler is registered or the handler throws.
- **Security Gating & Canonical Resource Shapes (`mentionNotification.ts`)**:
  - `DispatchConversationMentionNotifications()` extracts only newly added `@User` mentions, skips self-mentions, and verifies both `IsConversationHiddenByFieldSecurity` (FLS) and `UserCanReadLinkedRecord` (RLS) — or `canRecipientAccessUnlinkedConversation` for unanchored chats — before sending.
  - **Artifact mentions** (`MJ: Artifacts` / `MJ: Conversation Artifacts`): `ResourceTypeName: 'Artifacts'`, `ResourceTypeLabel: 'Artifact Comment'`, `ExtraConfiguration` carrying `ConversationID`, `ConversationDetailID`, `AnchorType`, `AnchorKey`, and `Entity`. `BuildMentionResourceUrl` emits `<baseUrl>/resource/artifact/<id>?conversationId=...&conversationDetailId=...&anchorType=...&anchorKey=...`.
  - **Record mentions**: `ResourceTypeName: 'Records'`, `ResourceTypeLabel: 'Record Comment'`, `ExtraConfiguration.Entity` set to the linked entity name, plus anchor/conversation fields. `BuildMentionResourceUrl` emits `<baseUrl>/resource/record/<Entity>/<id>?conversationId=...&conversationDetailId=...&anchorType=...&anchorKey=...`.
  - **Unanchored chat mentions**: `ResourceTypeName: 'Conversations'`, `ExtraConfiguration: { type: 'conversation', conversationId, messageId, ... }`. `BuildMentionResourceUrl` emits `<baseUrl>/app/chat/conversations?conversationId=...&messageId=...`.
- **Explorer Navigation & Query-Param Round-Trip**:
  - `notification-action.helpers.ts` (`ExtractCommentAnchorQueryParams`, `BuildNotificationUrl`, `NavigateToOSNotificationDeepLink`) extracts `conversationId`, `conversationDetailId`, `anchorType`, `anchorKey`, and `suggestionId` and passes them as `{ queryParams }` into `NavigationService.OpenEntityRecord` / `OpenArtifact` (both apply `queryParams` synchronously on new **and** deduplicated open tabs).
  - `RecordResource` parses params via `BuildRecordCommentDeepLink` (`record-comment-deep-link.ts`) and forwards them into `<mj-single-record>` / `<mj-entity-form-host>` on initial load and `OnQueryParamsChanged`.
  - `ArtifactResource` parses params via `BuildArtifactNavigationAnchor` (`artifact-navigation-anchor.ts`, setting `OpenComments: true`) and forwards `[NavigationAnchor]` into `<mj-artifact-viewer-panel>` across `OnQueryParamsChanged` and same-tab `RebindTabId`.

![MJ Notifications popover showing a dedicated Comment Mention notification with wrapped anchor context](./images/docs-comments/notification-comment-mention.png)

### 4.5 Collaborator Resolve/Reopen Authorization

In `packages/MJCoreEntitiesServer/src/custom/MJConversationEntityServer.server.ts`, `userCanResolveAnchoredComment` allows authorized non-owner collaborators to resolve or reopen plain anchored comment threads without granting broader conversation write access:
- **Linked Artifact Threads (`MJ: Artifacts` / `MJ: Conversation Artifacts`)**: Requires `ArtifactPermissionEngine.Instance.ResolvePermissions(...).CanEdit`.
- **Linked Entity Record Threads**: Requires `UserCanReadLinkedRecord` (RLS) **and** entity `CanUpdate`.
- **Strict Dirty-Field Guard (`isOnlyAnchorResolutionUpdate`)**: Permits dirtying **only** `IsResolved`, `ResolvedByUserID`, `ResolvedAt`, and `AnchorMetadata.status` (verified via `isAnchorMetadataStatusOnlyChange`). Changes to anchor bindings, `restrictedFields`, or any other metadata key are rejected.

### 4.6 Unified Fire-and-Forget `@Agent` Execution (`InvokeAgentInCommentThread`)

Both record forms and Docs/Sheets/Slides invoke `@Agent` mentions through **`CommentAgentResolver.InvokeAgentInCommentThread`** (`packages/MJServer/src/resolvers/CommentAgentResolver.ts`):
- **Synchronous Pre-Flight Authorization**: Decorated with `@RefuseScopeLimitedPrincipals()`, rejects Magic Link anonymous/scoped sessions, validates artifact (`ArtifactPermissionEngine`, `artifact:edit`/`artifact:comment`) or record target (`CanRead` / `CanUpdate` + RLS + **`ProjectEntityValuesForUser`** FLS projection), checks `agent:execute` scope, and enforces `aiEngine.CanUserRunAgent(agentId, user)` on `Active` agents before returning `{ Success: true, SessionID, Status: 'Started' }`.
- **Clean Background Streaming**: Streams progress solely over PubSub via **`StartLivenessPulse`** + **`AgentRunStatusPublisher`** (and collaboration presence hooks for artifacts). For conversation-scoped runs, `AgentRunner.RunAgentInConversation` supports **`persistProgressToDetail: false`** so intermediate step status text never pollutes `MJ: Conversation Details.Message`.
- **Client Pill & Single Final Reply**: Clients subscribe via **`SubscribeCommentAgentCompletion`** to drive the calm shimmer working pill until completion refreshes the thread. Exactly one concise `Role = 'AI'` reply row is saved and marked with A19 **`MarkServerAuthoredReply()`**.

---

## 5. Angular Form UX (`@memberjunction/ng-base-forms`)

Generated and custom forms inherit the unified **Notes & suggestions** UX automatically through `<mj-record-form-container>`, `<mj-form-toolbar>`, `<mj-collapsible-panel>`, and `<mj-form-field>`:

1. **Inline `MJ: Field Suggestions` Preview & Badges (`<mj-form-field>`)**:
   - Fields with open plain notes show the note badge (`fa-solid fa-comment`, `.mj-forms-field__comment-pill`).
   - Fields with pending `MJ: Field Suggestions` show a distinct suggestion badge (`fa-solid fa-wand-magic-sparkles`, `.mj-forms-field__comment-pill--suggestion`) **plus an inline WYSIWYG diff preview chip** (`#inlineFieldSuggestionTpl`, `.mj-forms-field__inline-suggestion`) rendered from `GetCoalescedPendingSuggestionsForField`.
   - The inline chip displays `current -> proposed`, confidence percentage pill, `+N more` count for coalesced/competing suggestions, quick **Accept** / **Reject** icon buttons (gated by `CanQuickActOnInlineSuggestion`), and a **Review** button opening the anchored popover pre-filtered to `'FIELD_SUGGESTION'`. For fields with `HasFieldPermissions || Encrypt`, `InlineSuggestionCurrentDisplay` renders `(protected)` rather than exposing sensitive values.
   - Fields with open notes or suggestions are never collapsed away as empty in read mode.

![Data entity record with vivid inline MJ: Field Suggestions preview beside the non-dimmed Notes & suggestions drawer](./images/docs-comments/record-inline-suggestion.png)

2. **"Notes & suggestions" Drawer & Popover (`<mj-record-comments>`)**:
   - Toolbar action (`RecordCommentsToolbarAction`, key `'comments'`) uses **`Mode: 'both'`** so users can open and work with notes and suggestions in **both read and edit modes**, displaying the combined open thread + pending suggestion count.
   - When the entity allows multiple comment types (`AvailableTypeFilterCodes.length > 1`), an accessible type filter pill bar (`role="group"` + `aria-pressed`) lets users filter between **All**, **Notes**, **Suggestions**, and any additional custom `MJ: Comment Types`, alongside **Open** / **Resolved** / **All** status filters.
   - **FLS Shield Chip**: Threads with stamped `RestrictedFields` display an accessible `.mj-record-comments__fls-chip` (`fa-solid fa-shield-halved`) badge in both the drawer and anchored popover.
   - **Calm Working Shimmer Pill**: When an `@Agent` is running via `InvokeAgentInCommentThread`, threads show `.mj-record-comments__working-pill` (`role="status"`, `aria-live="polite"`) displaying `<AgentName> is working…` until completion arrives.
3. **Dynamic Card Rendering via `UIDriverClass` (`<mj-comment-card-driver-host>` & `FieldSuggestionCardComponent`)**:
   - Plain comments (`UIDriverClass == null`) render with the standard threaded note card using `<mj-comment-mention-text>` and `<mj-comment-composer>`.
   - When a comment's `MJ: Comment Types` row declares a `UIDriverClass` (such as `FieldSuggestionCardComponent`, registered via `@RegisterClass(EntitySubtypeUIDriverBase, 'FieldSuggestionCardComponent')`), `<mj-comment-card-driver-host>` instantiates that component dynamically via `MJGlobal.Instance.ClassFactory`.
   - **`FieldSuggestionCardComponent`** displays:
     - Source badge (`LLM`, `Integration`, `Agent`, `Person`) and confidence percentage pill
     - Current field value vs. ghost **Suggested value** diff block (or outcome pill `Accepted` / `Rejected` / `Superseded` once closed)
     - **Clickable Evidence Chip (`OnEvidenceClick`)**: When evidence is readable and carries `EvidenceEntityID` + `EvidenceRecordID`, clicking the chip emits `{ Kind: 'record', EntityName, PrimaryKey }` to open the cited record
     - **Accept**, **Reject** (enabled only when `CanUserUpdateTargetField` is true), **Undo** (guarded by `IsUndoBlockedByNonNullablePreviousValue` with an explanatory `UndoDisabledReason` tooltip when `PreviousValue === null` on a non-nullable field), and **Discuss** (revealing and focusing `<mj-comment-composer>` on demand; generic `Resolve` is suppressed on suggestion cards so resolution always flows through Accept/Reject/Supersede)
   - Accepting a suggestion through `FormRecordCommentsCoordinatorService.AcceptFieldSuggestion` reloads the clean server record into the open form (`InnerLoad` + `FormRecordRefreshCoordinator.NotifyRemoteUpdate`), and saving the form directly reloads open suggestions so auto-superseded items update immediately on screen.

### 5.1 Unified L2 `@User` + `@Agent` Comment Composer & Mention-Pill Renderer

Located in `packages/Angular/Generic/base-forms/src/lib/comments/unified-comment-composer/` and shared across Record forms, Docs, Sheets, and Slides:

- **`<mj-comment-composer>` (`CommentComposerComponent`)**:
  - Simultaneous `@User` (`MJ: Users`) and `@Agent` (`MJ: AI Agents`) grouped autocomplete with debounced `RunViews` search (`180ms`), draft mention chips, Safari-safe IME Enter handling (`50ms` post-`compositionend` guard), and an optional compact agent execution mode selector (`Suggest` / `Edit` / `Comment`).
  - Emits `CommentComposerSubmitEvent` containing `WireText`, `PlainText`, deduplicated `UserMentions`, deduplicated `AgentMentions`, and `AgentMode` — strictly separating **`@User` notifications** from **`@Agent` invocations** so tagging a teammate never accidentally launches an agent and vice versa.
- **`<mj-comment-mention-text>` (`CommentMentionTextComponent`)**:
  - Renders canonical wire tokens as distinct interactive `@User` and `@Agent` semantic-token pills (`.mj-comment-mention-pill--user` / `.mj-comment-mention-pill--agent`), emitting clicks so hosts can open the referenced `MJ: Users` or `MJ: AI Agents` record.
- **String-Aware Brace-Matching Wire Format (`comment-mention-tokens.ts`)**:
  - Canonical wire token: `@{"type":"user"|"agent","id":"<uuid>","name":"<displayName>"}`.
  - `ParseCommentMentionTokens` uses a string-aware brace-matching scanner (`findMatchingClosingBrace`) that respects JSON string literals, escaped quotes (`\"`), backslashes (`\\`), and literal `{`/`}` inside display names — falling back safely to plain text on malformed sequences.
  - Companion helpers: `FormatCommentMentionWireToken`, `SerializeCommentMentionsToWire` (longest-name-first replacement), `ExtractCommentMentionsByType`, and `FormatCommentMentionsPlainText`.

---

## Related Guides & Package References

- [MJ Docs, Comments, and Notes Guide](MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md) — Shared comment/note primitives, WYSIWYG editing, and delegation rules
- [Docs, Slides, and Sheets Architecture](DOCS_SLIDES_SHEETS_ARCHITECTURE.md) — How anchored comments attach to collaborative artifacts
- [Forms Architecture Guide](FORMS_ARCHITECTURE_GUIDE.md) — Where record comment sidebars and mention inputs mount on entity forms
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — Ensuring comment payloads and mention previews respect caller permissions
- [Communications Guide](COMMUNICATIONS_GUIDE.md) — Downstream notification delivery for `@User` mentions and replies
- [Conversations UX Stack Guide](CONVERSATIONS_UX_STACK_GUIDE.md) — The L0–L3 conversation runtime shared with anchored threads
- [`packages/Angular/Generic/conversations/README.md`](../packages/Angular/Generic/conversations/README.md) — Conversation & comment thread widgets
- [`packages/Angular/Generic/composer/README.md`](../packages/Angular/Generic/composer/README.md) — Mention token editor used for `@User` / `@Agent` authoring
- [`packages/Angular/Generic/base-forms/README.md`](../packages/Angular/Generic/base-forms/README.md) — Record form shell hosting comment panels
