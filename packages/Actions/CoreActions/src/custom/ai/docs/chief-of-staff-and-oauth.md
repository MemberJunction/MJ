# Chief of Staff Governance, User-Scoped Comms & 3LO OAuth

> [Core Actions Root](../../../../README.md) / [AI](../README.md) / **Chief of Staff & OAuth**

All actions in this subsystem bind strictly to `params.ContextUser` — an autonomous agent can only read, schedule, and act within the calling user's own policy (`MJ: AI Agent User Policies`), connected accounts, and explicit approval boundaries.

---

## 1. Policy, Personal Instances & Coordination

| Action Name | Class Name | Key Parameters | Result Codes | Purpose |
|---|---|---|---|---|
| `Configure Agent User Policy` | `ConfigureAgentUserPolicyAction` | `AgentID`/`AgentName`, `DisplayNameOverride`, `PreferredPersonaID`, `Status`, `OnboardingStatus`, `CoordinationMode`, `AllowInterAgentCoordination`, `EmailChannelMode`, `CalendarChannelMode`, `PhoneChannelMode`, `MessagingChannelMode`, `DefaultDataAccessMode`, approval flags & `AutoApproveAmountThreshold` | `SUCCESS`, `PERMISSION_DENIED`, `AGENT_NOT_FOUND`, `SAVE_FAILED` | Upserts the caller's `MJ: AI Agent User Policies` row (always binds `UserID = ContextUser.ID`) |
| `Manage My Agent Instance` | `ManageMyAgentInstanceAction` | `Operation`, `BaseAgentID`/`Name`, `InstanceAgentID`, `Name`, `Description`, `IconClass`, `LogoURL`, `AdditionalInstructions`, `IsPrimaryInstance`, `PersonaID`/`Name`, `Tone`, `SpeakingStyle`, `CoordinationMode` | `SUCCESS`, `PERMISSION_DENIED`, `AGENT_NOT_FOUND`, `INVALID_OPERATION` | Creates, updates, lists, promotes to primary, or archives a personal AI Agent derived from an instantiable prototype (`Chief of Staff`, `Research Agent`, `Query Builder`) |
| `Send Inter-Agent Request` | `SendInterAgentRequestAction` | `TargetUserID`, `TargetAgentID`/`Name`, `Subject`, `Message`/`RequestBody`, `Priority`, `DueByISO`, `WorkstreamKey`, `TaskID`, `IssueID`, `ConfirmedApprovalRequestID` | `SUCCESS`, `POLICY_DENIED`, `APPROVAL_REQUIRED`, `POLICY_APPROVAL_REQUIRED` | Creates a structured `MJ: AI Agent Requests` row after validating both users' coordination policies |
| `Prepare Outbound Call Brief` | `PrepareOutboundCallBriefAction` | `TargetPhoneNumber`, `TargetRecipientName`, `Objective`, `AgentID`/`Name`, `IsExternalRecipient`, `ApprovalGranted`, `MaxDurationSeconds` | `READY_TO_DIAL`, `APPROVAL_REQUIRED`, `POLICY_DENIED` | Enforces `PhoneChannelMode` and builds a locked `OutboundCallBrief` (`briefVersion: '1.0'`) with mandatory upfront AI disclosure |
| `Reply To Inbound Message` | `ReplyToInboundMessageAction` | `CommunicationLogID`, `Body`, `Subject`, `ApprovedRequestID` | `DRAFT_ONLY`, `UNTRUSTED_SENDER_REPLY_BLOCKED`, `RECIPIENT_SUPPRESSED`, `IDENTITY_NOT_AUTHORIZED`, `CHANNEL_MODE_DENIED`, `POLICY_DENIED` | Safeguarded reply to verified inbound communication logs; blocks untrusted senders and Communications V2 suppressed recipients |

---

## 2. Briefings, Routines, Wakes & Rhythms

| Action Name | Class Name | Key Parameters | Purpose |
|---|---|---|---|
| `Get My Agent Context` | `GetMyAgentContextAction` | `AgentID`/`AgentName`, `IncludeSkillNames` | Returns caller identity, active `MJ: AI Agent User Policies` posture, permission-filtered granted AI skills, and active routine counts |
| `Assemble My Briefing` | `AssembleMyBriefingAction` | `AgentID`/`AgentName`, `HorizonDays`, `ContributorTimeoutMs`, `MaxContributorChars` | Deterministic single-call briefing assembler invoking every action with `AISkillAction.Role IN ('Briefing', 'Both')` on the user's permitted skills |
| `List My Agent Routines` | `ListMyAgentRoutinesAction` | `AgentID`/`AgentName`, `Status`, `WorkstreamKey`, `MaxRows` | Lists `MJ: User Routines` owned by `ContextUser` |
| `Get Routine Run Results` | `GetRoutineRunResultsAction` | `RoutineID`, `WorkstreamKey`, `MaxRows` | Retrieves recent `MJ: User Routine Runs` execution history |
| `List My Pending Approvals` | `ListMyPendingApprovalsAction` | `AgentID`/`AgentName`, `Status`, `MaxRows` | Lists pending (or status-filtered) `MJ: AI Agent Requests` awaiting user decision |
| `Schedule Next Agent Wake` | `ScheduleNextAgentWakeAction` | `WorkstreamKey`, `CronExpression` or `WakeInMinutes`/`DelayMinutes`/`WakeAtISO`/`NextWakeAt`, `ScheduleMode`, `Timezone`, `WakeReason`, `InitialMessage`, `ConversationID`, `ModelTier`, `ConfirmedApprovalRequestID` | Upserts an `AgentWake` row in `MJ: User Routines` keyed by `(UserID, TargetID, WorkstreamKey)` |
| `Trigger Agent Wake` | `TriggerAgentWakeAction` | `TargetUserID`, `TargetAgentID`/`Name`, `WorkstreamKey`, `WakeReason`, `ApplicationID` | Event-driven immediate wake via `AgentWakeTriggerService.TriggerWakeForWorkstream` |
| `Cancel Agent Wake` | `CancelAgentWakeAction` | `RoutineID` or `WorkstreamKey`, `Reason` | Disables/cancels an active caller-owned wake routine |
| `Find Colleague` | `FindColleagueAction` | `Query`, `IncludeSelf`, `MaxRows` | Directory search over active `MJ: Users` with non-sensitive fields and inter-agent coordination eligibility |
| `List Available Rhythms` | `ListAvailableRhythmsAction` | `AgentID`/`AgentName`, `OfferAt`, `IncludeEnabled`, `IncludeDeclined` | Lists `MJ: AI Agent Rhythm Templates` annotated with current enrollment and suggestion history |
| `Enable Agent Rhythm` | `EnableAgentRhythmAction` | `RhythmTemplateID`, `WorkstreamKey`, `CronExpression`, `Timezone`, `ModelTier`, `ConfirmedApprovalRequestID` | Materializes a rhythm template into a recurring `MJ: User Routines` row after user opt-in |
| `Manage Agent Suggestions` | `ManageAgentSuggestionsAction` | `Operation`, `SuggestionID`, `Kind`, `TargetKey`, `Status`, `Summary` | Tracks `MJ: AI Agent Suggestions` so declined suggestions are never repeatedly re-offered |

---

## 3. User-Scoped Email & Calendar Actions (`BaseUserScopedCommunicationAction`)

All four actions live in [`user-scoped-communication.action.ts`](../user-scoped-communication.action.ts) and are registered under both human-readable names and `__`-prefixed aliases:

| Action Name (Alias) | Class Name | Key Operations & Security Rules |
|---|---|---|
| `Verify My Communication Capabilities` (`__VerifyMyCommunicationCapabilities`) | `VerifyMyCommunicationCapabilitiesAction` | Preflight reporting enterprise communication posture, active providers, caller channel modes, utility mailboxes, and external scheduling connectors (HubSpot Meetings API v3 / Calendly API v2) |
| `Get My Calendar Events and Availability` (`__GetMyCalendarAndAvailability`) | `GetMyCalendarAndAvailabilityAction` | Reads caller calendar events, free/busy windows, meeting-time suggestions, or HubSpot/Calendly scheduling availability |
| `Manage My Calendar Event` (`__ManageMyCalendarEvent`) | `ManageMyCalendarEventAction` | Create, update, respond (`accept`/`tentativelyAccept`/`decline`), cancel calendar events (including `IsOnlineMeeting` for Teams/Google Meet), or generate Calendly single-use links; enforces `CalendarChannelMode` (`Disabled` \| `ReadOnly` \| `ProposeOnly` \| `Auto`) |
| `Manage My Email Inbox and Drafts` (`__ManageMyEmailInbox`) | `ManageMyEmailInboxAction` | Read, search, draft, reply, forward, or send in the caller's mailbox or dedicated `MJ: AI Bridge Agent Identities` utility inbox. **Never** accepts an arbitrary `From`/`Mailbox` parameter (`FORBIDDEN_PARAMETER_OVERRIDE`). `Send` checks Communications V2 endpoint status/suppressions (`COMPLIANCE_BLOCKED`). |

### Mailbox Gate & Provider Resolution
`BaseUserScopedCommunicationAction` enforces:
1. Caller email domain matches the provider's `AllowedEmailDomains` (when configured).
2. Provider's `EnterpriseScopeMode` permits personal mailboxes (otherwise falls back to the user's utility mailbox).
3. Provider mailbox-access preflight succeeds.

---

## 4. Per-User 3-Legged OAuth (3LO) Services

### `CommunicationUserOAuthService` (`communication-oauth-service.ts`)
A `BaseSingleton` prototype service (off by default) for connecting individual Microsoft Graph or Google Workspace mailboxes via PKCE `S256` 3LO OAuth:

- **Initiation:** `InitiateAuthorizationFlow(policy, contextUser)` checks Gates 1 & 2, creates a 10-minute in-memory PKCE session, and returns `AuthorizationUrl` + `State`.
- **Callback:** `HandleOAuthCallback({ state, code, policy, contextUser, transport })` consumes the one-use state, exchanges the code via injected `IOAuthTokenTransport`, verifies Gates 2–4, and stores credentials as `UserOAuth3LO:<provider>:<ownerUserId>` via `IUserDelegatedCredentialStore` (defaults to `CredentialEngine.Instance`).
- **Disconnect:** `DisconnectAndRevokeUserOAuth(params)` revokes tokens at the provider (when supported) and deactivates/wipes local storage.

| Gate | Checked At | Rule | Failure Code |
|---|---|---|---|
| Gate 1 | Initiate & Callback | `AllowUserDelegatedOAuth === true` on `MJ: Communication Providers` | `GATE_1_USER_OAUTH_DISABLED` |
| Gate 2 | Initiate & Callback | Email domain in `AllowedEmailDomains` (if set) | `GATE_2_DOMAIN_MISMATCH` |
| Gate 3 | Callback | Token tenant (`tid` / `hd`) in `AllowedOAuthTenantIDs` (if set) | `GATE_3_TENANT_MISMATCH` |
| Gate 4 | Callback | Verified principal email equals `contextUser.Email` (case-insensitive) | `GATE_4_PRINCIPAL_EMAIL_MISMATCH` |

### `DefaultUserDelegatedOAuthTokenResolver` (`user-delegated-oauth-resolver.ts`)
Server-side resolver reading `MJ: User Connected Accounts`, `MJ: User Connected Account Types`, `MJ: User Connected Account Bindings`, `MJ: Communication Providers`, and the 1:1 encrypted `MJ: User Connected Account Tokens` vault strictly under `System` authority with fail-closed binding checks. Used by connected-chat and meeting/communication connectors.

---

## Navigation

- [Back to AI Branch README](../README.md)
- [Discovery, Execution, Channels & Media](./discovery-and-execution.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
