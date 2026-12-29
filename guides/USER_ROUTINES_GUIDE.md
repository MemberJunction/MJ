# User Routines Guide

**Audience**: developers building on, extending, or debugging User Routines — the self-service "agents that work on my schedule" feature (P1.5 of the Conversations roadmap, shipped in v5.45 via PR #3035 and expanded with `ScheduleMode` support).

User Routines let any user say *"run this for me every weekday morning"* or *"watch this and tell me when it changes"* — no admin, no cron knowledge, no showing up to ask. The system counterpart is `MJ: Scheduled Jobs` (admin-owned infrastructure); routines are the **user-owned, notification-oriented** sibling built on top of it.

---

## 1. The Mental Model

A **routine** = *target* × *schedule* × *notification contract*, owned by one user.

| Axis | Values | Meaning |
|---|---|---|
| **TargetType** | `Agent` / `Action` / `Prompt` | *What runs.* `Agent` = full loop (tools, skills, memory) via `AgentRunner`; `Prompt` = single-shot `AIPromptRunner` (cheap, no tools); `Action` = deterministic, no AI at all. The conversations UX creates Agent routines only; the other types are API/app territory. |
| **RoutineType** | `Scheduled` / `Monitoring` | *Why it notifies.* `Scheduled` = report per `NotifyCondition`; `Monitoring` = a *watch* — SHA-256 result-hash comparison makes `OnChange` meaningful ("quiet until something moves"). |
| **ScheduleMode** | `Recurring` / `OneShot` / `Adaptive` | *How next execution is computed.* `Recurring` requires `CronExpression`; `OneShot` and `Adaptive` allow `StartAt` without a cron expression (see `UserRoutineProcessor.ts`). |
| **NotifyCondition** | `Always` / `OnSuccess` / `OnFailure` / `OnChange` | When the owner + recipients hear about a run. |

Two orthogonal dials complete the contract:

- **Activation window (`StartAt` / `EndAt`)** — an `Active` routine only runs inside `[StartAt, EndAt)`; automatic start and sunset without mutating `Status`.
- **`RequestedSkillIDs`** — a JSON array of `MJ: AI Skills` IDs threaded as `ExecuteAgentParams.requestedSkillIDs`, so an Agent routine starts every run pre-armed with skills (explicit-request path: honors `RequestedOnly` skills, all availability gates apply — see [Agent Skills & Plan Mode Guide](AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md)).

---

## 2. Execution Architecture

```mermaid
flowchart TB
    SJ["Scheduled Job: User Routine Dispatcher (1-min cron, ConcurrencyMode=Skip)"] --> DRV["UserRoutineDispatcherDriver"]
    DRV --> PROC["UserRoutineProcessor (pure schedule / window / hash / notify)"]
    DRV --> CACHE["UserCache (fail-closed owner resolution)"]
    DRV -->|"TargetType=Agent"| CONV["EnsureRoutineConversation (ApplicationScope='Application')"]
    CONV --> RUN_A["AgentRunner.RunAgentInConversation (fallback: RunAgent)"]
    DRV -->|"TargetType=Prompt"| RUN_P["AIPromptRunner"]
    DRV -->|"TargetType=Action"| RUN_ACT["ActionEngineServer"]
    RUN_A & RUN_P & RUN_ACT --> LOG["MJ: User Routine Runs (linkage FKs only)"]
    LOG --> NOTIFY["Template Engine → InApp / Email (owner + Sequence-ordered recipients)"]
```

---

## 3. Schema (migration `V202607022102__v5.45.x__User_Routines.sql`)

- **`UserRoutine`** — owner (`UserID`), optional `EnvironmentID`, `Status` (`Active`/`Paused`/`Disabled`), `ScheduleMode`, the axes above, `InitialMessage` (the message sent to the target each run), `StartingPayload` (JSON), `CronExpression` + IANA `Timezone`, `NextRunAt`/`LastRunAt`/`LastRunStatus`/`LastResultHash`, notification fields incl. `NotificationTemplateID` (FK → `Template`), and `ConversationID` (FK → `Conversation`, migration `V202607030315` — see §4a).
- **`UserRoutineRecipient`** — additional recipients: `UserID` **xor** `Email` (enforced by `MJUserRoutineRecipientEntityServer.Validate()`, the same pattern as `AISkillPermission` grantee exclusivity — deliberately not a DB CHECK), `Channel` (`InApp`/`Email`), `Sequence` for explicit ordering.
- **`UserRoutineRun`** — per-execution audit: timing, `Status` (`Running`/`Success`/`Failed`/`Skipped`), `ResultSummary`, `ResultHash`, `NotificationSent`, `ErrorMessage`, and **linkage-only telemetry**: `AgentRunID` / `PromptRunID` / `ActionExecutionLogID`. There are deliberately no token/cost columns — join through the FK to the execution record that already owns full telemetry.

---

## 4. The Dispatcher

One admin **`User Routine Dispatcher`** scheduled job (metadata-seeded, 1-minute cron, `ConcurrencyMode=Skip`) drives everything. `UserRoutineDispatcherDriver` (`@memberjunction/scheduling-engine`, `@RegisterClass(BaseScheduledJob, 'UserRoutineDispatcherDriver')`) each sweep:

1. **Selects due routines**: `Status='Active'` ∧ inside `[StartAt, EndAt)` ∧ `NextRunAt <= now (+1s tolerance)`. New routines with `NextRunAt IS NULL` get one computed and saved — they run at their *next* occurrence, never retroactively.
2. **Claims before running**: advances `NextRunAt` to the next occurrence and persists *first* — an overlapping sweep or a mid-run crash can never double-run a routine. (`ConcurrencyMode=Skip` on the job is the second, cross-server guard.)
3. **Executes** with bounded concurrency (`Configuration.MaxConcurrentRoutines`, default 3) and per-routine error isolation — one routine failing never kills the sweep.
4. **Records** the `UserRoutineRun` row (linkage FK per target type) and updates `LastRunAt`/`LastRunStatus`/`LastResultHash`.
5. **Notifies** per `NotifyCondition` (`OnChange` = SHA-256 result hash differs from the previous run): renders the routine's `NotificationTemplateID` Template — or the metadata-seeded **`User Routine Notification - Default`** template when `NULL` (resolved by name; nothing hardcoded) — through the MJ templating engine with `{routine, run, resultSummary, status}` context, then delivers in-app (and email per channel config) to the owner + recipients in `Sequence` order.

**"Run now"** in the UI = set `NextRunAt = now` and save; the next sweep (≤ 1 minute) picks it up. Honest latency, zero extra machinery.

All schedule math lives in **`UserRoutineProcessor`** — pure, DB-free functions (`ComputeRoutineNextRunAt` with the `StartAt` floor and `ScheduleMode` handling, `IsRoutineWithinActivationWindow`, `IsRoutineDue`, the notify matrix, result hashing). `MJUserRoutineEntityServer` reuses `ComputeRoutineNextRunAt` on save, so the entity path and the dispatcher can never disagree about when a routine runs next.

### 4a. Conversation Mode (Agent Targets)

Agent-target routines run **inside a dedicated conversation** so every run is a reviewable chat turn. On the first conversation-mode run, `EnsureRoutineConversation` creates one Conversation per routine:

- Owned by the routine's owner.
- `TypeID` resolved from `MJ: Conversation Types` (`CONVERSATION_TYPE_CODES.ROUTINE`, exposed virtually as `Type='Routine'`).
- **`ApplicationScope='Application'` + the `Routines` Application's ID** (the same mechanism that hides meeting-room and Form Builder cockpit conversations from the default chat list — `ConversationEngine.LoadConversations` filters to `ApplicationScope IN ('Global','Both')`).
- Linked to the routine record, with the routine's agent pinned as `DefaultAgentID`, and persisted on `UserRoutine.ConversationID` for reuse.

Execution then goes through `AgentRunner.RunAgentInConversation`, writing the user turn (`InitialMessage`), the assistant turn (agent result), and stamping `AIAgentRun.ConversationID`/`ConversationDetailID`.

**Best-effort by design**: if the `Routines` application isn't installed or conversation creation fails, the run falls back to standalone `RunAgent` — identical run-row recording, just no thread. Prompt/Action targets always run standalone.

### 4b. Deleting a Routine

`MJUserRoutineEntityServer.Delete()` cascades **recipients + run bookkeeping rows first** (FK cleanup, per [BaseEntity Server Patterns](BASE_ENTITY_SERVER_PATTERNS.md)), then deletes the routine row — so deleting a routine that has run works from any client with one `Delete()` call. The linked Agent Run / Prompt Run / Action Execution Log records (and the routine's conversation) survive.

---

## 5. Client Stack & Engine Recipe

- **`UserRoutineEngine`** (`@memberjunction/core-entities`) — pure-metadata `BaseEngine` subclass, **not** auto-startup (no `@RegisterForStartup`); call `Config(false, user)` where needed:

```typescript
import { UserRoutineEngine } from '@memberjunction/core-entities';

await UserRoutineEngine.Instance.Config(false, contextUser);
const activeRoutines = UserRoutineEngine.Instance.Routines.filter(r => r.Status === 'Active');
```

- **`@memberjunction/ng-user-routines`** (`packages/Angular/Generic/user-routines/`, Generic — zero Router imports) — `MyRoutinesList`, `NewRoutine` (Agent-only v1: implicit `TargetType='Agent'`, categorical agent tree picker from `@memberjunction/ng-trees`, Realtime-type agents excluded; message field uses `@memberjunction/ng-composer` with `ExcludedTriggerKeys=['agent-mentions']`), `RoutineHistory` (`HistoryRecordOpened` event — host performs navigation), `UserRoutinesCommandCenter`, and a slide-in wrapper over `@memberjunction/ng-ui-components`. Follows the ng-conversations idiom: PascalCase inputs/outputs and **cancelable Before/After event pairs** (`BeforeRoutineCreated`, `BeforeRoutineRunNow`, … with `event.Cancel`).
- **`ng-conversations` host integration** — renders a **Routines section at the bottom of the left sidebar** (`fa-solid fa-business-time`). Both gates must pass: the bubbled `ShowRoutines` input (default `true`) **and** entity-level Read permission on `MJ: User Routines` (*admin-disabled is invisible, not noisy*).
- **Routines app** — the full-power Explorer surface (all target types, all fields), standard dashboard chrome.

---

## 6. Security Model

Owner-scoped: routines are private to their creator (entity permissions + owner filtering seeded in `metadata/entity-permissions/`); recipients receive *notifications*, not access. The UI additionally respects entity-level Read as the visibility gate.

The dispatcher executes each routine **as its owner** (`contextUser` = routine owner) so agents/actions run with the owner's data access — a routine can never see more than its creator can. **Fail-closed owner resolution (MJ 6.3+)**: if `UserCache` is cold, empty, or does not contain an active `UserInfo` for `routine.UserID`, `UserRoutineDispatcherDriver` refuses execution and records a `Failed` `UserRoutineRun` rather than ever falling back to the scheduler's system user.

---

## 7. Testing Surface

| Layer | Location |
|---|---|
| Pure schedule/notify/hash logic | `packages/Scheduling/engine/src/__tests__/UserRoutineProcessor.test.ts` (DB-free) |
| Entity servers (`NextRunAt` on save, recipient exclusivity) | `packages/MJCoreEntitiesServer/src/__tests__/MJUserRoutine*.test.ts` |
| Live integration (deterministic, self-cleaning) | `packages/MJServer/integration-test-scripts/user-routines-tests.ts` — window edges, claim semantics, dispatcher pass, cascade delete, conversation contract |
| E2E | Playwright against MJ Explorer: create a routine in conversations, watch the dispatcher execute live, verify run history + notifications |

---

## 8. Key Source Files

| Concern | File |
|---|---|
| Pure schedule/notify primitives | `packages/Scheduling/engine/src/UserRoutineProcessor.ts` |
| Dispatcher driver | `packages/Scheduling/engine/src/drivers/UserRoutineDispatcherDriver.ts` |
| Entity servers | `packages/MJCoreEntitiesServer/src/custom/MJUserRoutineEntityServer.server.ts`, `MJUserRoutineRecipientEntityServer.server.ts` |
| Client engine | `packages/MJCoreEntities/src/engines/UserRoutineEngine.ts` |
| Generic UI widgets | `packages/Angular/Generic/user-routines/` |
| Conversations entry | `packages/Angular/Generic/conversations/` (sidebar routines section) |
| Metadata bundle | `metadata/scheduled-jobs/.user-routine-dispatcher-job.json`, `metadata/templates/.user-routine-notification-template.json`, `metadata/entity-permissions/.user-routine-permissions.json` |
| Schema | `migrations/v5/V202607022102__v5.45.x__User_Routines.sql` |

---

## Related Guides & Package References

- [Agent Skills & Plan Mode Guide](AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md) — How `RequestedSkillIDs` pre-arms Agent routines
- [Conversations UX Stack Guide](CONVERSATIONS_UX_STACK_GUIDE.md) — Host integration for the sidebar Routines entry point
- [BaseEntity Server Patterns](BASE_ENTITY_SERVER_PATTERNS.md) — Server validation and cascade-delete patterns used by `MJUserRoutineEntityServer`
- [Communications Guide](COMMUNICATIONS_GUIDE.md) — Email and in-app notification delivery
- [AI Usage and Cost Analytics Guide](AI_USAGE_AND_COST_ANALYTICS_GUIDE.md) — Cost tracking via the linked `AgentRunID` / `PromptRunID` records
- [`packages/Scheduling/engine/README.md`](../packages/Scheduling/engine/README.md) — Scheduled job engine and `BaseScheduledJob` drivers
- [`packages/Angular/Generic/conversations/README.md`](../packages/Angular/Generic/conversations/README.md) — Conversations widget package
- [`packages/Angular/Generic/composer/README.md`](../packages/Angular/Generic/composer/README.md) — Mention editor reused inside `NewRoutine`
