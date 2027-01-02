# AI Discovery, Execution, Channels, Suggestions & Media

> [Core Actions Root](../../../../README.md) / [AI](../README.md) / **Discovery & Execution**

Covers the non-Chief-of-Staff capabilities under `src/custom/ai/`: prompt & agent execution, hybrid semantic discovery, ActionSmith runtime actions, transactional field suggestions, observable agent channels, and AI media generation.

---

## 1. Semantic & Hybrid Discovery (`BaseFind*Action`)

| Base Class | Concrete Actions | Search Backing | Notes |
|---|---|---|---|
| `BaseFindSkillsAction` (`base-find-skills.action.ts`) | `Find Candidate Skills`, `Find Best Skill` | Hybrid semantic + full-text over `"AI Skills Search"` EntityDocument with automatic lexical fallback | Enforces agent skill permissions (`GetSkillsForAgent`) and auto-activation gating; returns `MatchedSkills` (hydrated with `ActionNames` and `SubAgentNames`) and `BestSkill` |
| `BaseFindAgentsAction` (`base-find-agents.action.ts`) | `Find Candidate Agents`, `Find Best Agent` | Hybrid `Provider.SearchEntity` over `"AI Agents Search"` EntityDocument | `Find Best Agent` is deprecated in favor of generic [`Search Entity`](../../data/README.md) (`EntityName: 'MJ: AI Agents'`) |
| `BaseFindActionsAction` (`base-find-actions.action.ts`) | `Find Candidate Actions`, `Find Best Action` | Semantic `Provider.SearchEntity` over `"Actions Search"` EntityDocument | `Find Best Action` is deprecated in favor of generic [`Search Entity`](../../data/README.md) (`EntityName: 'MJ: Actions'`) |
| *(Standalone)* | `Get Skill Details` (`get-skill-details.action.ts`) | `MJ: AI Skills` metadata | Progressive-disclosure inspector returning full `Instructions`, bundled `Actions`, bundled `SubAgents`, and portable `SKILL.md` |
| *(Standalone)* | `Load Agent Spec` (`load-agent-spec.action.ts`) | `MJ: AI Agents` graph | Returns full `AgentSpec` JSON (actions, sub-agents, prompts, steps, paths) |

---

## 2. Prompt, Agent, Decision & Clustering Execution

### Linking prompts to the calling agent

A class-based action can return `PromptRuns` on its `ActionResultSimple`. Import `ActionPromptRun` from `@memberjunction/actions-base` and wrap each top-level prompt the action ran, including failures that produced a log.

```ts
const result = await runner.ExecutePrompt(promptParams);
return {
    Success: result.success,
    ResultCode: result.success ? 'SUCCESS' : 'PROMPT_EXECUTION_FAILED',
    PromptRuns: result.promptRun ? [new ActionPromptRun(result.promptRun)] : undefined,
};
```

The agent records each run as a **Prompt** child of the **Actions** step. Open the child in the run timeline to inspect its prompt log. The parent still opens the action execution log. Return only logs from the runner for the acting user. Linking a prompt grants its agent run owner access, so a `PromptRunID` output parameter alone cannot establish this relationship.

### Built-in actions

- **`Execute AI Prompt` (`execute-ai-prompt.action.ts`):** Runs an active `MJ: AI Prompts` entry via `AIPromptRunner` with `Variables`, `ModelOverride`, `TemperatureOverride`, `MaxTokensOverride`, `SystemPromptOverride`, and `IncludeMetadata`.
- **`Execute Agent` (`execute-agent.action.ts`):** Invokes an active, exposed top-level agent by `AgentID` or `AgentName` with `ConversationMessages`, `Data`, `ConversationDetailID`, `LastRunID`, and `MaxExecutionTimeMs`. Refuses inactive agents (`AGENT_NOT_ACTIVE`), sub-agents (`AGENT_IS_SUB_AGENT`), and non-exposed agents (`AGENT_NOT_EXPOSED`).
- **`Run Decision` (`run-decision.action.ts`):** Evaluates structured `Questions` against a `State` object using a named decision prompt (`DecisionPromptName`), outputting `Answers`, `ModelName`, `ResolvedModel`, and `PromptRunID`.
- **`Run Cluster Analysis` (`run-cluster-analysis.action.ts`):** Thin wrapper over `ClusteringEngine.RunPipeline` (KMeans or DBSCAN over entity document embeddings, 2D/3D projection, optional LLM cluster naming).
- **`SummarizeContentAction` (`summarize-content.action.ts`):** Summarizes either a fetched `URL` or supplied `Content` with configurable `SummaryWords`, `IncludeCitations`, `MaxCitations`, `Format`, and custom `Instructions`.
- **`BettyAction` (`betty.action.ts`, Deprecated):** Queries the organization's Betty Bot knowledge base (`@memberjunction/ai-betty-bot`) using `UserPrompt` and optional `ConversationMessages`. Deprecated in MJ 6.3 for removal in 7.x; install the standalone Betty Local Open App (`https://github.com/BlueCypress/betty-open-app`).

---

## 3. ActionSmith Runtime Action Pipeline

| Component | Registration | Purpose |
|---|---|---|
| `ActionSmithAgent` | `@RegisterClass(BaseAgent, 'ActionSmithAgent')` | Custom `BaseAgent` subclass adding a deterministic validation + rescue hook at completion so generated runtime actions are always verified before finishing |
| `Create Runtime Action` | `@RegisterClass(BaseAction, 'Create Runtime Action')` | Validates `RuntimeActionConfiguration` and persists a new Runtime action with `CodeApprovalStatus = 'Pending'` |
| `Test Runtime Action` | `@RegisterClass(BaseAction, 'Test Runtime Action')` | Executes test cases against a candidate Runtime action and returns per-case pass/fail diagnostics for iterative refinement |

---

## 4. Transactional Field Suggestions (`field-suggestion.action.ts`)

Six actions manage proposed record-field edits in `MJ: Field Suggestions` strictly under `ContextUser` with full entity/FLS/RLS enforcement:

| Action Name | Behavior |
|---|---|
| `Suggest Field Change` | Creates a pending suggestion with `Confidence`, `Rationale`, optional `SuggestionGroupID`, `AIPromptRunID`, and polymorphic evidence (`EvidenceEntityName`/`ID`, `EvidenceRecordID`, `EvidencePassageRef`) |
| `Accept Field Suggestion` | Transactionally applies `SuggestedValue` to the target entity record and snapshots `PreviousValue` |
| `Reject Field Suggestion` | Marks a pending suggestion rejected |
| `Undo Field Suggestion` | Restores `PreviousValue` onto the target record for an `Accepted` or `Auto Applied` suggestion |
| `Accept Suggestion Group` / `Reject Suggestion Group` | Atomically accepts or rejects all pending suggestions sharing a `SuggestionGroupID`; rolls back the entire group if any single member fails validation, FLS, or permissions |

---

## 5. Observable Inter-Agent Channels (`agent-channel.action.ts`)

| Action Name | Purpose | Guardrails |
|---|---|---|
| `Open Agent Channel` | Opens a shared `AGENT_CHANNEL` conversation (`MJ: Agent Channels` IS-A `MJ: Conversations`) between the caller's agent and colleagues' agents | Enforces `CoordinationMode` (`Observer` blocked, `Coordinator` requires approval when autonomous) |
| `Reply In Agent Channel` | Posts a reply and optionally resolves the channel (`ResolveChannel`) | Enforces participant membership, loop-guard (`CHANNEL_PAUSED_LOOP_GUARD`), and hourly wake caps |
| `Get Agent Channel` | Reads channel metadata, participants, guard counters, and messages — or lists caller's channels when `ChannelID` is omitted | Caller-scoped read access |

---

## 6. AI Media Generation

- **`Generate Image` (`generate-image.action.ts`):** Generates or edits images via `@memberjunction/ai` image models (`Prompt`, `Model`, `Size`, `OutputFormat`, `NegativePrompt`, `SourceImage`, `Mask`, `Quality`, `Style`).
- **`Generate Video` (`generate-video.action.ts`):** Extends `BaseFileHandlerAction` and delegates to `AIVideoRunner`. Supports text-to-video, reference images (`ReferenceImageFileIDs`), keyframes (`Keyframes`), and video-to-video (`SourceVideoFileID`), persisting the generated video to MJ Storage and returning `FileID`, `Videos`, `DurationSeconds`, `ModelUsed`, `PromptRunID`, `Cost`, and `Provenance`.

---

## Navigation

- [Back to AI Branch README](../README.md)
- [Chief of Staff, Governance & 3LO OAuth](./chief-of-staff-and-oauth.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
