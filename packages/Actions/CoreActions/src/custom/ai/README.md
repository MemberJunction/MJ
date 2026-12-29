# AI, Agent Governance & Chief of Staff Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/ai/`)

The largest branch in `@memberjunction/core-actions` (40 source files, 50+ action registrations + 1 `BaseAgent` subclass). It covers prompt/agent execution, hybrid semantic discovery for agents/actions/skills, media generation, ActionSmith runtime-action creation, transactional field suggestions, inter-agent channels, and the full Chief of Staff user-scoped governance, mailbox/calendar, rhythm, and 3-legged OAuth stack.

---

## Sub-Area Deep-Dives

| Area | Documentation | Highlights |
|---|---|---|
| **Chief of Staff, Governance & 3LO OAuth** | [Chief of Staff & OAuth Guide](./docs/chief-of-staff-and-oauth.md) | User policies, wakes/routines, briefings, rhythms/suggestions, user-scoped email/calendar (`* My *` actions), outbound call briefs, inbound reply safety, `CommunicationUserOAuthService` (4-gate 3LO OAuth), `DefaultUserDelegatedOAuthTokenResolver` |
| **Discovery, Execution, Channels & Media** | [Discovery, Execution & Media Guide](./docs/discovery-and-execution.md) | Prompt & agent execution, `Run Decision`, `Run Cluster Analysis`, ActionSmith (`ActionSmithAgent`, `Create/Test Runtime Action`), hybrid Agent/Action/Skill discovery, `Field Suggestions`, `Agent Channels`, Image & Video generation, `BettyAction` |

---

## Quick Action Catalog

### Prompt, Agent & Analysis Execution

| Action Name | Class Name | Key Parameters | Returns / Result Codes | Notes |
|---|---|---|---|---|
| `Execute AI Prompt` | `ExecuteAIPromptAction` | `PromptName`, `Variables`, `ModelOverride`, `TemperatureOverride`, `MaxTokensOverride`, `SystemPromptOverride`, `IncludeMetadata` | `PROMPT_EXECUTED`, `PROMPT_NOT_FOUND`, `PROMPT_NOT_ACTIVE`, `PROMPT_EXECUTION_FAILED` | Delegates to `AIPromptRunner` |
| `Execute Agent` | `ExecuteAgentAction` | `AgentID` or `AgentName`, `ConversationMessages`, `Data`, `ConversationDetailID`, `LastRunID`, `MaxExecutionTimeMs`, `PersistArtifacts` (default `false`) | `SUCCESS`, `AGENT_EXECUTION_FAILED`, `AGENT_IS_SUB_AGENT`, `AGENT_NOT_EXPOSED`, `AGENT_NOT_ACTIVE` | Runs an active, exposed top-level AI agent |
| `Run Decision` | `RunDecisionAction` | `State`, `Questions`, `DecisionPromptName` | Outputs `Answers`, `ModelName`, `ResolvedModel`, `PromptRunID` | Structured multi-question LLM decision evaluator |
| `Run Cluster Analysis` | `RunClusterAnalysisAction` | Entity / EntityDocument vector source, algorithm (`KMeans`/`DBSCAN`), projection dims | `SUCCESS`, `NO_VECTORS`, `MISSING_PARAMETER` | Wraps `ClusteringEngine.RunPipeline` |
| `SummarizeContentAction` | `SummarizeContentAction` | `URL` or `Content`, `SummaryWords`, `IncludeCitations`, `MaxCitations`, `Format`, `Instructions` | Outputs `summary`, `wordCount`, `citations`, `keyPoints`, `metadata` | Fetches URL or summarizes supplied text |
| `Generate Image` | `GenerateImageAction` | `Prompt`, `Model`, `Size`, `OutputFormat`, `NegativePrompt`, `SourceImage`, `Mask`, `Quality`, `Style` | `IMAGES_GENERATED`, `NO_IMAGES`, `GENERATION_FAILED` | Text-to-image & image editing via AI models |
| `Generate Video` | `GenerateVideoAction` | `Prompt`, `Mode`, `DurationSeconds`, `AspectRatio`, `Quality`, `WantAudio`, `Model`, `ReferenceImageFileIDs`, `Keyframes`, `SourceVideoFileID` | Outputs `FileID`, `Videos`, `DurationSeconds`, `ModelUsed`, `PromptRunID`, `Cost`, `Provenance` | Extends `BaseFileHandlerAction`; delegates to `AIVideoRunner` |
| `BettyAction` *(Deprecated)* | `BettyAction` | `UserPrompt`, `ConversationMessages` | `SUCCESS`, `MISSING_API_KEY`, `BETTY_ERROR`, `EMPTY_RESPONSE` | **Deprecated (removal in MJ 7.x):** use the standalone Betty Local Open App (`https://github.com/BlueCypress/betty-open-app`) |

### Discovery & Runtime Action Authoring

| Action Name | Class Name | Key Parameters | Returns / Notes |
|---|---|---|---|
| `Find Candidate Skills` / `Find Best Skill` | `FindCandidateSkillsAction` / `FindBestSkillAction` | `TaskDescription`, `MaxResults`, `AgentID` | Extends `BaseFindSkillsAction`; hybrid semantic + lexical search over `MJ: AI Skills` with permission & auto-activation gating |
| `Get Skill Details` | `GetSkillDetailsAction` | Skill ID or name | Output `SkillDetails` (`Instructions`, bundled `Actions`, `SubAgents`, portable `SKILL.md`) |
| `Find Candidate Agents` / `Find Best Agent` | `FindCandidateAgentsAction` / `FindBestAgentAction` | `TaskDescription`, `MaxResults` | Extends `BaseFindAgentsAction` (hybrid search over `AI Agents Search`); `Find Best Agent` deprecated in favor of `Search Entity` |
| `Find Candidate Actions` / `Find Best Action` | `FindCandidateActionsAction` / `FindBestActionAction` | `TaskDescription`, `MaxResults` | Extends `BaseFindActionsAction` (semantic search over `Actions Search`); `Find Best Action` deprecated in favor of `Search Entity` |
| `Load Agent Spec` | `LoadAgentSpecAction` | `AgentID`, `IncludeSubAgents` | Loads full `AgentSpec` JSON (actions, sub-agents, prompts, steps, paths) |
| `Create Runtime Action` | `CreateRuntimeActionAction` | `Name`, `Description`, `CategoryID`, `Code`, `MaxExecutionTimeMs`, `CreatedByAgentID` | Persists a Runtime action with `CodeApprovalStatus = 'Pending'` (ActionSmith pipeline) |
| `Test Runtime Action` | `TestRuntimeActionAction` | `ActionID` / `ActionName`, `Code`, test cases | Runs test cases against a Runtime action before approval submission |
| *(Agent)* `ActionSmithAgent` | `ActionSmithAgent` (`BaseAgent`) | Registered as `BaseAgent:"ActionSmithAgent"` | Deterministic validation + rescue hook for ActionSmith runtime-action authoring |

### Field Suggestions & Inter-Agent Channels

| Action Name | Class Name | Key Parameters | Notes |
|---|---|---|---|
| `Suggest Field Change` | `SuggestFieldChangeAction` | `EntityID`/`EntityName`, `RecordID`, `FieldName`, `Confidence`, `SuggestionGroupID`, evidence refs, `Rationale` | Creates a pending `MJ: Field Suggestions` row with optional polymorphic evidence |
| `Accept Field Suggestion` / `Reject Field Suggestion` / `Undo Field Suggestion` | `AcceptFieldSuggestionAction`, `RejectFieldSuggestionAction`, `UndoFieldSuggestionAction` | `SuggestionID` | Single-suggestion transactional apply/reject/undo (restores `PreviousValue` on undo) |
| `Accept Suggestion Group` / `Reject Suggestion Group` | `AcceptSuggestionGroupAction`, `RejectSuggestionGroupAction` | `SuggestionGroupID` | Atomic all-or-nothing transaction across all pending suggestions in a group |
| `Open Agent Channel` / `Reply In Agent Channel` / `Get Agent Channel` | `OpenAgentChannelAction`, `ReplyInAgentChannelAction`, `GetAgentChannelAction` | `Topic`, `InitialMessage`, `TargetAgentID`/`Name`, `ChannelID`, `Message`, `ResolveChannel`, `MaxMessages` | Observable `AGENT_CHANNEL` (`MJ: Agent Channels` IS-A `MJ: Conversations`) with coordination policy & loop guards |

### Chief of Staff Governance, Routines & User-Scoped Communication

See **[Chief of Staff & OAuth Guide](./docs/chief-of-staff-and-oauth.md)** for the full parameter reference covering all 22 governance, routine, briefing, rhythm, approval, and mailbox/calendar actions:
- **Policy & Instances:** `Configure Agent User Policy`, `Manage My Agent Instance`
- **Briefings, Routines & Wakes:** `Get My Agent Context`, `Assemble My Briefing`, `List My Agent Routines`, `Get Routine Run Results`, `List My Pending Approvals`, `Schedule Next Agent Wake`, `Trigger Agent Wake`, `Cancel Agent Wake`, `Find Colleague`
- **Rhythms & Suggestions:** `List Available Rhythms`, `Enable Agent Rhythm`, `Manage Agent Suggestions`
- **Inter-Agent & Telephony:** `Send Inter-Agent Request`, `Prepare Outbound Call Brief`, `Reply To Inbound Message`
- **User-Scoped Mail & Calendar (`BaseUserScopedCommunicationAction`):** `Verify My Communication Capabilities` (`__VerifyMyCommunicationCapabilities`), `Get My Calendar Events and Availability` (`__GetMyCalendarAndAvailability`), `Manage My Calendar Event` (`__ManageMyCalendarEvent`), `Manage My Email Inbox and Drafts` (`__ManageMyEmailInbox`)

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Chief of Staff, Governance & 3LO OAuth](./docs/chief-of-staff-and-oauth.md)
- [Discovery, Execution, Channels & Media](./docs/discovery-and-execution.md)
