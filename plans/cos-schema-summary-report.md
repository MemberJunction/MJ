# Chief of Staff Home Thread, Meeting Notes & Work Surfaces — End-of-Project Schema Summary Report (Waves 1–11)

**Date:** 2026-12-05  
**Sponsor:** Alex Morgan (`@mj-maintainer`)  
**Master Plan:** [`plans/complete/chief-of-staff-home-thread/README.md`](complete/chief-of-staff-home-thread/README.md) (`MemberJunction/MJ#7139`, `MemberJunction/bizapps-tasks#263`)  
**Status:** Complete across Waves 1–11 (all `MJ` Waves 1–10 merged onto `next` with 100% green dual-DB CI, `bizapps-tasks` Wave 6 `#264`/`#265` and Final Docs `#268` merged, and downstream Open App PRs `bizapps-tasks#266`, `bizapps-tasks#267`, and `bizapps-collaboration#76` Local Fable 5.2 CLEAN and open awaiting `6.3.0-edge.4` publish).

---

## Executive Summary

| Metric | Total | Notes |
|---|---|---|
| **Dual-DB Migrations Shipped** | **11** | **8** in `MJ` (`migrations/v6/` + `migrations-pg/v6/*.pg.sql`), **2** in `bizapps-tasks` (`migrations/` + `migrations-pg/*.pg.sql`), **1** in `bizapps-collaboration` (`migrations/` + `migrations-pg/*.pg.sql`). **100% SQL Server + PostgreSQL 16 parity.** |
| **New Tables Added** | **20** | **18** new core tables in `__mj` + **2** new tables in `bizapps-tasks` (`MeetingDecision`, `MeetingTranscript`). All registered as MJ Entities with generated TypeScript classes, Zod schemas, CRUD routines, and GraphQL resolvers. |
| **Existing Tables Altered** | **13** | **8** additive in `MJ` (`RowLevelSecurityFilter`, `AIAgentUserPolicy`, `ConversationDetail`, `FieldSuggestion`, `CommunicationLog`, `CommunicationEndpointPrincipal`, `Transcript`, `MeetingProvider`), **4** in `bizapps-tasks` (`Meeting`, `MeetingNote`, `MeetingSeries`, `MeetingType`), **1** in `bizapps-collaboration` (`SpaceItem`). |
| **Legacy App Table Retired** | **1** | `bizapps-tasks`: `VideoProvider` (plus `Meeting.TranscriptFileID` and `VideoProviderID` FKs) replaced by MJ Core `MeetingProvider` & `Transcript` (`v1.18.x` clean consolidation prior to publish). **0 drops in `MJ` core** (100% additive). |
| **Immutable Ownership Triggers** | **22** | SQL Server + PostgreSQL update triggers blocking mutation of ownership/parent columns on sensitive user-scoped tables outside `mj_rls_bypass`. |
| **Explicit RLS / Performance / Uniqueness Indexes** | **39** | Covering RLS indexes across conversation/AI/permission/notetaker/work-activity tables, filtered uniqueness indexes, and `SpaceItem` lookup index. |
| **Core Sensitive Entities Enrolled in Native DB RLS** | **26** | Full `SENSITIVE_RLS_ENTITY_NAMES` coverage across Conversations, Field Suggestions, AI Runs/Prompts, Transcripts, Notetaker, Connected Accounts/Tokens, Work Surface Preferences, and Work Activities. |

---

## 1. Complete PR & Migration Ledger (Waves 1–11)

### 1.1 `MemberJunction/MJ`

| Wave / Slice | PR | State / Date | Merge Commit | Dual-DB Migration(s) |
|---|---|---|---|---|
| **Wave 1 (Phase 1a)** — Conversation read hardening, D4 feedback scoping, D5 grant cleanup | [#7149](https://github.com/MemberJunction/MJ/pull/7149), [#7186](https://github.com/MemberJunction/MJ/pull/7186) | Merged (2026-12-02 / 12-03) | `dc662a1f66`, `e51f46bb29` | *(none)* |
| **Wave 2a** — Native RLS session stamping substrate & `IT217` dual-DB proof slice | [#7170](https://github.com/MemberJunction/MJ/pull/7170) | Merged (2026-12-03) | `eecd4cd398` | *(none)* |
| **Wave 2b** — Database-level RLS enforcement layer (classifier, drivers, UI badges, default off) | [#7180](https://github.com/MemberJunction/MJ/pull/7180) | Merged (2026-12-03) | `0646a8c259` | `V202612022136__v6.3.x__RowLevelSecurityFilter_Enforcement_Columns.{sql,pg.sql}` |
| **Wave 3a (Phase 1b)** — Sensitive native RLS enforcement & RLS covering indexes | [#7190](https://github.com/MemberJunction/MJ/pull/7190) | Merged (2026-12-04) | `0b5562bc52` | `V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.{sql,pg.sql}` |
| **Wave 3b** — Second-read RLS hardening & 18 immutable ownership triggers | [#7210](https://github.com/MemberJunction/MJ/pull/7210) | Merged (2026-12-04) | `a6109eb16a` | `V202612040900__v6.3.x__RLS_Immutable_Ownership_Triggers.{sql,pg.sql}` |
| **Waves 4–5 Unified Schema + CodeGen** — Home thread, inbound channels, field suggestions | [#7192](https://github.com/MemberJunction/MJ/pull/7192) | Merged (2026-12-04) | `d2d63e124d` | `V202612031500__v6.3.x__ChiefOfStaff_HomeThread_InboundComms_Suggestions.{sql,pg.sql}` |
| **Wave 4a** — Durable per-(user, agent) home threads, turn provenance & O(tail) compaction | [#7232](https://github.com/MemberJunction/MJ/pull/7232) | Merged (2026-12-05) | `478a3bca02` | *(covered by `#7192`)* |
| **Wave 4b** — Governed Field Suggestion actions, grouping, provenance, auto-apply & undo | [#7235](https://github.com/MemberJunction/MJ/pull/7235) | Merged (2026-12-05) | `02444cdba4` | *(covered by `#7192`)* |
| **Wave 5** — Inbound communication channels (`InboundCommsSenderResolver`, `RouteInboundCommsMessageWakeImpl`, `Reply To Inbound Message`) | [#7237](https://github.com/MemberJunction/MJ/pull/7237) | Merged (2026-12-05) | `93ae8cd3be` | *(covered by `#7192`)* |
| **Wave 6-pre / 7 Schema + CodeGen** — Core Transcript & Notetaker substrate (9 tables) + PG `security_invoker` views | [#7206](https://github.com/MemberJunction/MJ/pull/7206) | Merged (2026-12-04) | `7ec5ef19c6` | `V202612040600__v6.3.x__Transcript_And_Notetaker_Substrate.{sql,pg.sql}` |
| **Wave 6-pre-sources Schema + CodeGen** — `MeetingProvider`, `UserConnectedAccount`, `UserConnectedAccountToken`, `Transcript` platform keys | [#7221](https://github.com/MemberJunction/MJ/pull/7221) | Merged (2026-12-05) | `d6f73d657b` | `V202612041000__v6.3.x__Meeting_Providers_And_Connected_Accounts.{sql,pg.sql}` |
| **Wave 6-pre-sources Framework** — `BaseTranscriptSource`, Zoom/Teams/Meet/AttachedFile drivers, `Get Meeting Transcript` | [#7224](https://github.com/MemberJunction/MJ/pull/7224) | Merged (2026-12-05) | `26604b52bd` | *(covered by `#7221`)* |
| **Wave 7A** — Diarized STT (`LocalWhisperSpeechToText`), `BaseNotetaker`, `StandardNotetaker`, `NotetakerAudioRetentionService` | [#7240](https://github.com/MemberJunction/MJ/pull/7240) | Merged (2026-12-05) | `339a4a2455` | *(covered by `#7206`)* |
| **Wave 8A** — `MeetingProvider.MeetingDriverClass`, `BaseMeetingProvider`, `ZoomMeetingProvider`, `Create Platform Meeting` | [#7241](https://github.com/MemberJunction/MJ/pull/7241) | Merged (2026-12-05) | `d89ee59ea5` | `V202612050600__v6.3.x__MeetingProvider_MeetingDriverClass.{sql,pg.sql}` |
| **Wave 9** — `WorkSurfaceType`, `UserWorkSurfacePreference`, `WorkActivity`, mail/calendar drivers, attention pass | [#7242](https://github.com/MemberJunction/MJ/pull/7242) | Merged (2026-12-05) | `bd7cc07022` | `V202612050900__v6.3.x__WorkSurfaces_And_WorkActivity.{sql,pg.sql}` |
| **Wave 10** — `SlackSurface` & `TeamsChatSurface` chat work-surface drivers | [#7245](https://github.com/MemberJunction/MJ/pull/7245) | Merged (2026-12-05) | `f8c2577371` | *(none — uses Wave 9 schema)* |

### 1.2 `MemberJunction/bizapps-tasks`

| Wave / Slice | PR | State / Date | Merge Commit | Dual-DB Migration(s) |
|---|---|---|---|---|
| **Wave 6 Schema + CodeGen** — `MeetingDecision`, `MeetingTranscript` → core `Transcript`, `MeetingNote.Scope` | [#264](https://github.com/MemberJunction/bizapps-tasks/pull/264) | Merged (2026-12-05) | `1843129cff` | `V202612031600__v1.17.x__ChiefOfStaff_Meetings_Transcripts_Decisions.{sql,pg.sql}` |
| **Wave 6 T1–T3** — Meeting visibility/RLS, transcript polling, task update suggestions | [#265](https://github.com/MemberJunction/bizapps-tasks/pull/265) | Merged (2026-12-05) | `e793ba3f7f` | *(covered by `#264`)* |
| **Wave 7B** — `TaskMeetingNotetaker`, `MJNotetakerTranscriptSource`, `TaskMeeting` metadata | [#266](https://github.com/MemberJunction/bizapps-tasks/pull/266) | Open (Fable R3 CLEAN; awaits `6.3.0-edge.4`) | — | *(none)* |
| **Wave 8B** — Replace local `VideoProvider` with core `MeetingProvider` & `BaseMeetingProvider` | [#267](https://github.com/MemberJunction/bizapps-tasks/pull/267) | Open (Fable R3 CLEAN; awaits `6.3.0-edge.4`) | — | `V202612051000__v1.18.x__Replace_VideoProvider_With_Core_MeetingProvider.{sql,pg.sql}` |
| **Final Docs & Plan Archive** — Evergreen `guides/MEETINGS_NOTETAKER_AND_PROVIDERS_GUIDE.md` & `plans/completed/chief-of-staff-home-thread.md` | [#268](https://github.com/MemberJunction/bizapps-tasks/pull/268) | Merged (2026-12-05) | `292357044e` | *(none — documentation only)* |

### 1.3 `MemberJunction/bizapps-collaboration`

| Wave / Slice | PR | State / Date | Merge Commit | Dual-DB Migration(s) |
|---|---|---|---|---|
| **Wave 11** — Multi-space owner-gated transcript/note sharing, `ResourcePermission` sync, core `MJ: Transcripts` on space meetings, Slack/Teams D6/U3 channel bindings, home-thread space feed & private `WorkActivity` isolation | [#76](https://github.com/MemberJunction/bizapps-collaboration/pull/76) | Open (Fable R3 CLEAN; awaits `6.3.0-edge.4`) | — | `V202612051200__v0.2.x__Relax_SpaceItem_Unique_To_Include_SpaceID.{sql,pg.sql}` |

---

## 2. New Tables Added (20 Tables Total)

### 2.1 `MJ` Core — Waves 4–5 (`V202612031500` — 3 Tables)

1. **`AIAgentUserPolicyCommunicationChannel`** (`MJ: AI Agent User Policy Communication Channels` — 6 cols)
   - Columns: `ID`, `AgentUserPolicyID`, `CommunicationBaseMessageTypeID`, `CommunicationProviderID`, `Mode`, `SettingsJSON`.
   - Constraints & Indexes: `CK_AIAgentUserPolicyCommChannel_Mode`, filtered unique indexes `UX_AIAgentUserPolicyCommChannel_Policy_Type_Default` and `UX_AIAgentUserPolicyCommChannel_Policy_Type_Provider`.
2. **`ConversationDetailSourceType`** (`MJ: Conversation Detail Source Types` — 5 cols)
   - Columns: `ID`, `Name`, `Description`, `IconClass`, `CommunicationBaseMessageTypeID`.
   - Constraints: `UQ_ConversationDetailSourceType_Name`.
3. **`CommunicationSubscription`** (`MJ: Communication Subscriptions` — 14 cols)
   - Columns: `ID`, `CommunicationProviderID`, `CredentialID`, `BaseMessageTypeID`, `AddressOrMailbox`, `ProviderSubscriptionID`, `WebhookCallbackURL`, `ClientStateHash`, `ExpiresAt`, `LastRenewedAt`, `LastNotificationAt`, `Status`, `LastError`, `Configuration`.
   - Constraints & Indexes: `CK_CommunicationSubscription_Status`, `IDX_CommunicationSubscription_Status_ExpiresAt`, `UX_CommunicationSubscription_Active_Mailbox`.

### 2.2 `MJ` Core — Wave 6-pre / 7 Transcript & Notetaker Substrate (`V202612040600` — 9 Tables)

4. **`Transcript`** (`MJ: Transcripts` — 14 base cols + 2 Wave 6-pre-sources cols = **16 cols**)
   - Columns: `ID`, `Title`, `SourceKind`, `OwnerUserID`, `VisibilityScope`, `HostEntityID`, `HostRecordID`, `LanguageCode`, `DurationMs`, `SegmentCount`, `WordCount`, `Status`, `ActiveTranscriptionRunID`, `MetadataJSON`, plus `MeetingProviderID`, `ExternalTranscriptKey` (`V202612041000`).
   - Constraints & Indexes: `CK_Transcript_SourceKind`, `CK_Transcript_VisibilityScope`, `CK_Transcript_Status`, `CK_Transcript_DurationMs`, `CK_Transcript_Counts`, `CK_Transcript_HostPair`, `UX_Transcript_MeetingProvider_ExternalKey`.
5. **`TranscriptionRun`** (`MJ: Transcription Runs` — 15 cols)
   - Columns: `ID`, `TranscriptID`, `RunNumber`, `RunKind`, `ExecutionLocation`, `ProviderName`, `AIModelID`, `AIPromptRunID`, `DiarizationMethod`, `Status`, `StartedAt`, `CompletedAt`, `SegmentCount`, `ErrorMessage`, `ConfigurationJSON`.
   - Constraints: `UQ_TranscriptionRun_Transcript_RunNumber`, `UQ_TranscriptionRun_ID_TranscriptID`, `CK_TranscriptionRun_RunKind`, `CK_TranscriptionRun_ExecutionLocation`, `CK_TranscriptionRun_DiarizationMethod`, `CK_TranscriptionRun_Status`.
6. **`TranscriptSegment`** (`MJ: Transcript Segments` — 16 cols)
   - Columns: `ID`, `TranscriptID`, `TranscriptionRunID`, `Sequence`, `StartMs`, `EndMs`, `AudioChannel`, `SpeakerKey`, `SpeakerLabel`, `SpeakerUserID`, `SpeakerEntityID`, `SpeakerRecordID`, `Text`, `Confidence`, `WordsJSON`, `IsFinal`.
   - Constraints: `UQ_TranscriptSegment_Run_Sequence`, `CK_TranscriptSegment_TimeRange`, `CK_TranscriptSegment_AudioChannel`, `CK_TranscriptSegment_Confidence`, `CK_TranscriptSegment_SpeakerPair`.
7. **`NotetakerType`** (`MJ: Notetaker Types` — 11 cols)
   - Columns: `ID`, `Code`, `Name`, `Description`, `DriverClass`, `TargetEntityID`, `EnhancementPromptID`, `LiveAssistPromptID`, `ConfigSchema`, `DefaultConfiguration`, `IsActive`.
   - Constraints: `UQ_NotetakerType_Code`, `UQ_NotetakerType_Name`.
8. **`NotetakerTemplate`** (`MJ: Notetaker Templates` — 11 cols)
   - Columns: `ID`, `Name`, `Description`, `Scope`, `OwnerUserID`, `NotetakerTypeID`, `SectionsJSON`, `ScratchpadPlaceholderMarkdown`, `PromptInstructions`, `IsDefault`, `IsActive`.
   - Constraints: `CK_NotetakerTemplate_Scope`, `CK_NotetakerTemplate_PersonalOwner`.
9. **`NotetakerSession`** (`MJ: Notetaker Sessions` — 27 cols)
   - Columns: `ID`, `Title`, `OwnerUserID`, `NotetakerTypeID`, `TemplateID`, `CaptureSurface`, `Status`, `HostEntityID`, `HostRecordID`, `CalendarEventLinkID`, `TranscriptID`, `ScratchpadMarkdown`, `ScratchpadAnchorsJSON`, `DisclosureMethod`, `DisclosureNoticeText`, `DisclosurePostedAt`, `AudioRetentionPolicy`, `AudioFileID`, `AudioDeleteAfterAt`, `ShardsPurgedAt`, `FailedShardRetentionUntil`, `VisibilityScope`, `StartedAt`, `EndedAt`, `DurationMs`, `ConfigurationJSON`, `ErrorMessage`.
   - Constraints: `CK_NotetakerSession_CaptureSurface`, `CK_NotetakerSession_Status`, `CK_NotetakerSession_DisclosureMethod`, `CK_NotetakerSession_MandatoryDisclosure`, `CK_NotetakerSession_AudioRetentionPolicy`, `CK_NotetakerSession_VisibilityScope`, `CK_NotetakerSession_DurationMs`, `CK_NotetakerSession_HostPair`.
10. **`NotetakerSessionParticipant`** (`MJ: Notetaker Session Participants` — 10 cols)
    - Columns: `ID`, `NotetakerSessionID`, `UserID`, `ParticipantEntityID`, `ParticipantRecordID`, `DisplayName`, `Email`, `Role`, `MappedSpeakerKey`, `CanRead`.
    - Constraints: `CK_NotetakerSessionParticipant_Role`, `CK_NotetakerSessionParticipant_EntityPair`.
11. **`NotetakerRecordingShard`** (`MJ: Notetaker Recording Shards` — 11 cols)
    - Columns: `ID`, `NotetakerSessionID`, `AudioChannel`, `ShardIndex`, `StartSample`, `SampleCount`, `Bytes`, `Sha256`, `Data`, `RecordedAt`, `ReceivedAt`.
    - Constraints: `UQ_NotetakerRecordingShard_Session_Channel_Index`.
12. **`NotetakerNote`** (`MJ: Notetaker Notes` — 11 cols)
    - Columns: `ID`, `NotetakerSessionID`, `TemplateID`, `Kind`, `Title`, `MarkdownBody`, `CitationsJSON`, `AIPromptRunID`, `ArtifactID`, `VersionNumber`, `IsCurrent`.
    - Constraints: `CK_NotetakerNote_Kind`, `CK_NotetakerNote_VersionNumber`.

### 2.3 `MJ` Core — Wave 6-pre-sources Meeting Providers & Connected Accounts (`V202612041000` — 3 Tables)

13. **`MeetingProvider`** (`MJ: Meeting Providers` — 14 base cols + 1 Wave 8A col = **15 cols**)
    - Columns: `ID`, `Code`, `Name`, `Description`, `IconClass`, `ConnectedAccountProvider`, `UserCredentialTypeID`, `OrgCredentialTypeID`, `OrgCredentialID`, `ConfigSchema`, `DefaultConfiguration`, `TranscriptDriverClass`, `SupportsTranscriptReadyNotification`, `IsActive`, plus `MeetingDriverClass` (`V202612050600`).
    - Constraints: `UQ_MeetingProvider_Code`, `UQ_MeetingProvider_Name`, `CK_MeetingProvider_ConnectedAccountProvider`.
14. **`UserConnectedAccount`** (`MJ: User Connected Accounts` — 14 cols)
    - Columns: `ID`, `UserID`, `Provider`, `ExternalAccountID`, `ExternalEmail`, `DisplayName`, `TenantID`, `GrantedScopes`, `Status`, `ConnectedAt`, `LastRefreshedAt`, `ExpiresAt`, `LastError`, `DisconnectedAt`.
    - Constraints: `UQ_UserConnectedAccount_User_Provider`, `CK_UserConnectedAccount_Provider`, `CK_UserConnectedAccount_Status`.
15. **`UserConnectedAccountToken`** (`MJ: User Connected Account Tokens` — 6 cols)
    - Columns: `ID`, `UserConnectedAccountID`, `EncryptedTokenJSON`, `TokenType`, `RefreshCount`, `LastRefreshedAt`.
    - Constraints: `UQ_UserConnectedAccountToken_Account`, `CK_UserConnectedAccountToken_RefreshCount`.
    - Security: Strictly owner-only native DB RLS, zero unfiltered `cdp_Developer`/`cdp_Integration` grants.

### 2.4 `MJ` Core — Wave 9 Work Surfaces & Work Activity (`V202612050900` — 3 Tables)

16. **`WorkSurfaceType`** (`MJ: Work Surface Types` — 14 cols)
    - Columns: `ID`, `Code`, `Name`, `Category`, `ConnectedAccountProvider`, `DriverClass`, `SupportsChannelSelection`, `SupportsDirectMessages`, `SupportsPushNotifications`, `IsEnabledForOrg` (`DEFAULT 0`), `DefaultDailyCostCapUSD`, `IconClass`, `Description`, `IsActive`.
17. **`UserWorkSurfacePreference`** (`MJ: User Work Surface Preferences` — 15 cols)
    - Columns: `ID`, `UserID`, `WorkSurfaceTypeID`, `UserConnectedAccountID`, `IsEnabled` (`DEFAULT 0`), `IncludeDirectMessages` (`DEFAULT 0`), `SelectedChannelsJSON`, `ExclusionsJSON`, `DailyCostCapUSD`, `DailySpendUSD`, `DailySpendDate`, `SyncCursor` (`NVARCHAR(1000)`), `SubscriptionID`, `LastSyncedAt`, `LastError`.
    - Indexes & Security: `IDX_UserWorkSurfacePreference_User_Enabled`, `IDX_UserWorkSurfacePreference_ConnectedAccount`; owner-only native DB RLS + zero unfiltered developer/integration grants.
18. **`WorkActivity`** (`MJ: Work Activities` — 20 cols)
    - Columns: `ID`, `OwnerUserID`, `WorkSurfaceTypeID`, `UserConnectedAccountID`, `ActivityKind`, `ExternalItemKey`, `ExternalThreadKey`, `ChannelOrFolderKey`, `SubjectOrTitle`, `Summary`, `ParticipantsJSON`, `OccurredAt`, `DeepLinkURL`, `SourceEntityID`, `SourceRecordID`, `SensitivityLabel`, `IsObservedContent` (`CHECK = 1`), `AttentionStatus`, `SurfacedAt`, `ConversationDetailID`.
    - Constraints, Indexes & Security: `CK_WorkActivity_IsObservedContent`, `CK_WorkActivity_AttentionStatus`, `CK_WorkActivity_SourcePair`, `IDX_WorkActivity_Owner_Status_OccurredAt`, `IDX_WorkActivity_Owner_Surface_OccurredAt`, `IDX_WorkActivity_ConnectedAccount`; owner-only native DB RLS with zero administrator read path; `WorkActivity.SourceEntityID` registered in `entity-delete-fk-policy.json` & `spDeleteEntityWithCoreDependencies`.

### 2.5 `bizapps-tasks` — Wave 6 (`V202612031600` — 2 Tables)

19. **`MeetingDecision`** (`MJ_BizApps_Tasks: Meeting Decisions` — 14 cols)
    - Columns: `ID`, `MeetingID`, `MeetingNoteID`, `AgendaItemID`, `TranscriptSegmentID`, `Title`, `DecisionText`, `Rationale`, `OwnerPersonID`, `OwnerUserID`, `Scope`, `Status`, `DecidedAt`, `PassageRef`.
    - Indexes: `IDX_MeetingDecision_MeetingID_Scope`.
20. **`MeetingTranscript`** (`MJ_BizApps_Tasks: Meeting Transcripts` — 7 cols)
    - Columns: `ID`, `MeetingID`, `TranscriptID` (FK `__mj.Transcript`), `NotetakerSessionID` (FK `__mj.NotetakerSession`), `IsPrimary`, `LinkedByUserID`, `LinkedAt`.
    - Constraints: `UQ_MeetingTranscript_Meeting_Primary`.

---

## 3. Existing Tables Altered & Retired

| Repo | Table | Migration | Changes |
|---|---|---|---|
| `MJ` | `RowLevelSecurityFilter` | `V202612022136` | Added `EnforcementAnalysis`, `EnforcementLayer` (`CHECK ('Native', 'View', 'Application')`), `EnforcementAnalyzedAt`. |
| `MJ` | `AIAgentUserPolicy` | `V202612031500` | Added `HomeConversationID` (FK `Conversation`), `AutoApplyOwnTaskSuggestions` (`DEFAULT 0`), `AutoApplyConfidenceThreshold` (`CK_AIAgentUserPolicy_AutoApplyConfidenceThreshold`), `AutoApplyAllowedChangeTypes`, `MonitorOwnMailbox` (`DEFAULT 0`), `MonitorAgentMailbox` (`DEFAULT 0`). |
| `MJ` | `ConversationDetail` | `V202612031500` | Added `SourceTypeID` (FK `ConversationDetailSourceType`), `SourceEntityID`, `SourceRecordID` (`CK_ConversationDetail_SourcePair`). |
| `MJ` | `FieldSuggestion` | `V202612031500` | Added `SuggestionGroupID`, `EvidenceEntityID`, `EvidenceRecordID`, `EvidencePassageRef` (`CK_FieldSuggestion_EvidencePair`), `PreviousValue`, `AppliedAt`, `AppliedByUserID`, `UndoneAt`, `UndoneByUserID`, `IDX_FieldSuggestion_SuggestionGroupID`; widened `CK_FieldSuggestion_Source` & `CK_FieldSuggestion_Outcome`. |
| `MJ` | `CommunicationLog` | `V202612031500` | Added `SenderAddress`, `ExternalThreadKey`. |
| `MJ` | `CommunicationEndpointPrincipal` | `V202612031500` | Added `IsVerified` (`DEFAULT 0`), `VerifiedAt`, `VerificationCodeHash`, `VerificationCodeExpiresAt`, `VerificationMethod` (`CHECK`). |
| `MJ` | `Transcript` | `V202612041000` | Added `MeetingProviderID` (FK `MeetingProvider`), `ExternalTranscriptKey`, filtered unique index `UX_Transcript_MeetingProvider_ExternalKey`. |
| `MJ` | `MeetingProvider` | `V202612050600` | Added `MeetingDriverClass` (`NVARCHAR(255) NULL`). |
| `bizapps-tasks` | `Meeting` | `V202612031600`, `V202612051000` | Dropped legacy `TranscriptFileID`; added `TranscriptFetchStatus`, `TranscriptFetchAttempts`, `TranscriptNextRetryAt`, `NotetakerSessionID` (`IDX_Meeting_TranscriptRetry`); replaced `VideoProviderID` with `MeetingProviderID` (FK `__mj.MeetingProvider`). |
| `bizapps-tasks` | `MeetingNote` | `V202612031600` | Added `Scope` (`DEFAULT 'Private'`), `OwnerUserID`, `TranscriptID`. |
| `bizapps-tasks` | `MeetingSeries`, `MeetingType` | `V202612051000` | Replaced `VideoProviderID` / `DefaultVideoProviderID` with `MeetingProviderID` / `DefaultMeetingProviderID` (FK `__mj.MeetingProvider`). |
| `bizapps-tasks` | `VideoProvider` *(retired)* | `V202612051000` | Dropped legacy local `VideoProvider` table, view `vwVideoProviders`, CRUD procs, and Entity metadata rows after migrating all FKs to `__mj.MeetingProvider`. |
| `bizapps-collaboration` | `SpaceItem` | `V202612051200` | Replaced `UQ_SpaceItem_Entity_Record` with `UQ_SpaceItem_Space_Entity_Record (SpaceID, EntityID, RecordID)` and added covering index `IX_SpaceItem_Entity_Record (EntityID, RecordID) INCLUDE (SpaceID, Band)`. Single-space exclusivity for non-transcript/note entities enforced fail-closed in `SpaceItemEntityServer.ValidateAsync`. |

---

## 4. Security Triggers, RLS Indexes & Entity-Delete FK Coverage

- **Phase 1b Covering RLS Indexes (`V202612031300` — 13 indexes):** Indexed `AIAgentRun`, `AIAgentRunStep`, `Conversation`, `ConversationBranch`, `ConversationDetail`, `EntityPermission`, `ResourcePermission`, and `UserRole` for zero-scan native RLS evaluation on both SQL Server and PostgreSQL.
- **Immutable Ownership Triggers (`V202612040900` — 18 triggers; `V202612041000` — 2 new + 1 updated; `V202612050900` — 2 triggers = 22 total):** Prevent mutation of ownership and parent-binding columns across all sensitive conversation, AI run, transcript, notetaker, connected account, and work-surface tables outside `mj_rls_bypass`.
- **`spDeleteEntityWithCoreDependencies` Parity (`V202612040600` & `V202612050900`):** Every new core polymorphic FK into `__mj.Entity(ID)` (`ConversationDetail.SourceEntityID`, `FieldSuggestion.EvidenceEntityID`, `NotetakerSession.HostEntityID`, `NotetakerSessionParticipant.ParticipantEntityID`, `NotetakerType.TargetEntityID`, `Transcript.HostEntityID`, `TranscriptSegment.SpeakerEntityID`, `WorkActivity.SourceEntityID`) is registered in `entity-delete-fk-policy.json` and cleared atomically (with its paired `*RecordID` column) on both SQL Server and PostgreSQL.
