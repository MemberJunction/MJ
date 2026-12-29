# Realtime and async execution

[Overview](README.md) · [Shared contracts](01-architecture-and-contracts.md) · [Rollout](02-phased-implementation-roadmap.md) · [Tests](03-live-playwright-and-e2e-test-plan.md)

## Choosing a target

“Change the plan in **this tab**” and “change the plan **in the customer portal**” may authorize different work. Resolve the user’s intended target first. Within that target, choose the least privileged eligible operation that can satisfy the goal. Ask when the target or account is ambiguous.

| Intended target | Realtime voice | Async with connected client | Unattended run |
| --- | --- | --- | --- |
| MJ data, no UI requirement | Permitted server tool via delegation | Permitted server Action | Permitted server Action |
| Mounted MJ component | `ContextTool` → registered app tool | Correlated client tool request | Request a client if the UI itself matters |
| Shared local tab | `ControlSharedSurface` with current verified grant, or separately admitted channel | Authorized extension tool bound to this tab | Request human participation |
| Remote browser | Session browser verbs or `browser_AchieveGoal` | Conversation browser verbs where enabled | Authorized, isolated server browser through `Computer Use` |
| Desktop app | `ControlDesktop` on an explicitly granted monitor | Only via a new attended host binding with local consent | Return `needs_user` |

A denial, unsupported verb, lost grant or timeout cannot authorize broader access. An extension and a remote browser can show the same URL under different accounts. Never switch between them based on the URL. A native file picker in a web task requires a deliberate handoff. Preserve which requirements were satisfied, release the old writer, acquire fresh permission and observe the new target. If an earlier effect is uncertain, resolve it before allowing the handoff to write.

## A worked example

The fixture starts with customer `C17` on Basic. The goal is to save Enterprise for that customer in the authorized portal and report whether it persisted. The controller reads `C17`, locates the Plan control, changes its value, observes again, then proposes Save. The test server records the exact customer, plan and submission count. Only a matching persisted value or scoped receipt confirms the save.

```mermaid
sequenceDiagram
    participant A as Voice or async agent
    participant H as Target owner
    participant P as Portal
    participant J as Effect ledger
    A->>H: Save Enterprise for C17
    H->>P: Check record and current state
    P-->>H: C17 on Basic
    H->>H: Select plan, observe again and approve Save
    H->>J: Reserve effect E for this intent
    H->>H: Recheck binding and consume approval
    H->>P: Submit once
    P--xH: Response lost
    H->>J: E may have executed
    H-->>A: Checking whether the save took effect
    H->>P: Read persisted C17 or scoped receipt
    alt Save confirmed
        H->>J: E confirmed
        H-->>A: verified_done with evidence reference
    else Evidence unavailable
        H->>J: Keep E unresolved and block resubmission
        H-->>A: ambiguous with next step
    end
```

Voice can report progress immediately and remain interruptible. A worker can relinquish its browser and resume later. If the requested operation were “submit a new order”, an existing matching order alone would be insufficient. Require a receipt tied to the intended submission.

## Realtime

1. **Discover.** Use the live tool registry and [channel dispatcher](../../packages/RealtimeRuntime/src/channels/channel-action-dispatcher.ts). `ContextTool` carries app calls. A targeted channel verb has its own exposure and target checks. An app-context manifest, screen video or a prompt mentioning a tool cannot register it.
2. **Start.** Correlate call, tool request, goal and target generation. Reuse [remote browser goal start and poll](../../packages/Angular/Generic/conversations/src/lib/components/realtime/remote-browser/remote-browser-channel.ts). `ExecuteRemoteBrowserGoal` can return `Success: true, Status: 'Running', GoalRunID`. Only a terminal observation can verify success. Poll the exact handle. Unknown, expired or replaced handles must not launch a second goal.
3. **Stay responsive.** Send safe progress only on meaningful transitions such as waiting for confirmation or checking the result. Use a deadline for the tool turn distinct from the goal budget. For a long desktop goal, return one correlated acceptance, then query the same handle or issue a scoped completion notification. Never send two replies to a single tool call.
4. **Interrupt.** Give `cancel_goal`, Stop, revoke and human takeover a path independent of the serialized input queue. Barge-in that stops narration alone is insufficient. Cancel pending inference, check the signal before launch and again before dispatch, drain late results without attributing them to a new call, and preserve uncertainty for an input already issued.
5. **Finish.** Return the safe result through the actual model transport. On a new instruction, resolve the prior effect before planning a conflicting write. A voice disconnection cancels local input. Continuing in the background requires an explicit new server task with an eligible target.

### Host-specific constraints

* **Remote browser.** Keep [RemoteBrowserEngine.AchieveGoal](../../packages/AI/RemoteBrowser/Server/src/remote-browser-engine.ts), collaborative takeover and [CDP context substitution](../../packages/AI/RemoteBrowser/Cdp/src/context-injection.ts). Pin the guarded strategy until `NativeAI` proves equivalent enforcement. Cover [granular action recovery](../../packages/MJServer/src/resolvers/RemoteBrowserActionResolver.ts) too. A replaced page invalidates previous stamps. Avoid competing direct and goal inputs.
* **Browser lifetime.** Make ownership explicit. The engine owns launch and teardown for an isolated browser. A pooled test adapter owns a page inside a borrowed context. An attached live session owns its page, context and browser across goals. For this last case, skip launch, state scrub and close on goal exit. `SetBrowserAdapter` alone does not provide that distinction. Release listeners and locks on every exit.
* **Local tab.** Use [BoundSurfaceHost](../../packages/RealtimeRuntime/src/session/bound-surface-host.ts) with a verified bridge through [MJ_SHARED_SURFACE_CONTROL_HOST](../../packages/Angular/Generic/conversations/src/lib/services/realtime-tab-control.service.ts), or an explicitly registered, scoped Channels v2 adapter. Keep text-only extension forwarders out of voice. Require renewal on document replacement, tab switch, downgrade or extension restart.
* **Desktop.** Add typed start/status/cancel to [preload](../../packages/DesktopApp/src/preload/desktop-preload-bridge.ts) and [IPC](../../packages/DesktopApp/src/main/ipc-router.ts). Bind sender, workspace, authenticated server, user, active call and actual monitor in main. Validate `Screen.VisibleToAgent` and effective exposure, since a hidden capture can remain on. Keep [the host manager](../../packages/DesktopApp/src/control/desktop-control-host-manager.ts) as the single input gate, including direct verbs. Stop invalidates pending work even while a model or approval is outstanding.
* **Desktop inference.** Inject the protected controller and judge prompt hooks into a main-process engine. Use a typed, provider-bound MJAPI client. Follow the [audit sink’s session lookup](../../packages/DesktopApp/src/control/desktop-control-audit-sink.ts) and [GraphQL client conventions](../../packages/GraphQLDataProvider/src/graphQLAIClient.ts). Match the selected workspace and signed-in user. No renderer-supplied endpoint or token. Require the server to enforce private prompt options, reject older incompatible paths and test packaged Electron. Do not import the server prompt runner into Electron or Angular.

## Connected async chat

[AgentClientSession](../../packages/AI/AgentsClient/src/generic/AgentClientSession.ts) dispatches the same registered tool through `InvokeClientTool` for voice and `ClientToolRequests` for chat. Preserve one `RespondToClientToolRequest` per request, the component veto, approved write scope and current tool registration. Reject stale responses after reconnect. A request timeout may leave the host working, so explicitly signal cancellation and reconcile before retry.

In [ExecuteClientToolsStep](../../packages/AI/Agents/src/helpers/actions/AgentActionExecutionHelper.ts), project safe inputs before step creation and outputs before finalization. Keep external observations untrusted and preserve the existing taint checks. A blocked, pending or ambiguous result must stop remaining dependent calls and prevent `terminateAfterExecution` from reporting task success. Preserve the reason in [FormatClientToolResults](../../packages/AI/Agents/src/client-tool-results.ts).

[Realtime delegation](../../packages/AI/Agents/src/realtime/realtime-client-session-service.ts) may carry a browser session ID, app context, prior run ID and read-only policy. Re-discover capabilities on resume. A session ID correlates work and does not grant control. The [remote browser resolver](../../packages/MJServer/src/resolvers/RemoteBrowserActionResolver.ts) currently rejects goal runs for text conversations. Keep that boundary explicit.

## Unattended agents and workflows

Use [AgentActionExecutionHelper](../../packages/AI/Agents/src/helpers/actions/AgentActionExecutionHelper.ts) → [ActionEngineServer](../../packages/Actions/Engine/src/generic/ActionEngine.ts) → [ComputerUseAction](../../packages/AI/MJComputerUse/src/action/ComputerUseAction.ts). Keep the Action thin. A [scheduled agent](../../packages/Scheduling/engine/src/drivers/AgentScheduledJobDriver.ts) can invoke the same assigned Action under its configured identity. This does not give the worker a person’s desktop, cookies or extension.

* Preserve `disallowWhenTainted`, audience checks, credential scope, `RuntimeAPIKeyResolver`, domain allow/block policy and the exact acting user. Intersect requested domains and budgets with trusted restrictions. Include redirects, popups, downloads and private-network policy. Resolve approved credentials at the authorized sink. Never place secrets in planner data or durable state.
* Bind provider, user, parent run, step, cancellation and remaining limits from trusted execution context. [StampActionContext](../../packages/AI/Agents/src/helpers/actions/AgentActionPolicyHelper.ts) stamps the run. Add typed propagation for the parent step. `ComputerUseAction.BuildRunParams` currently reads a flat `AgentRunId`. Reject conflicts and do not accept model-provided lineage as authority. Pass both `AgentRunId` and `AgentRunStepID` to the step tracker. Preserve the standalone case without inventing a parent.
* Bridge `AbortSignal` to `Stop()` and check before admission and after initialization, since the engine resets cancellation on run entry. Carry the outer wall-clock, cost and step budgets through observation, settling, assessment and retries. A timeout in the Action layer does not establish that the browser stopped.
* If a human must decide, stop the loop, release the browser and create a scoped request through [AgentFeedbackCoordinator](../../packages/AI/Agents/src/AgentFeedbackCoordinator.ts). For a bound approval, integrate the [existing handoff](../../packages/AI/Agents/src/helpers/BoundApprovalRequestHelper.ts) using `APPROVAL_REQUIRED` and `ApprovalRequestID` on the Actions step. Declare those outputs in metadata. Preserve the intended approver, exact business operation, expiry and one-time consumption.
* Follow [agent request continuation](../../packages/AI/Agents/src/MJAIAgentRequestEntityServer.ts) for eligible runs, and the conversation reply path for inline chat. Budget pauses use [their own dispatcher](../../packages/AI/Agents/src/DefaultResumeContinuationDispatcher.ts). On either path, reauthorize, reacquire an eligible target and observe it anew. Approval of a business operation never redeems a stale click.

## Effect recovery

A process-local map can coalesce simultaneous requests while the host lives. [RemoteBrowserGoalRegistry](../../packages/MJServer/src/agentSessions/remoteBrowserGoalRegistry.ts), an agent transcript, `traj.jsonl` and a [test replay script](../../packages/AI/MJComputerUse/src/test-driver/ComputerUseTestDriver.ts) cannot establish whether a prior worker submitted a form. [MJ Work Queue](../../packages/WorkQueue/README.md) can redeliver work.

For resumable writes, require a durable store with atomic reservation and compare-and-set updates. Scope a unique effect to the workspace, acting principal, stable intent ID across continuations and logical effect ID. Record a protected operation fingerprint, destination identity, state, generation, owner, attempt ID, safe evidence references and expiry. Host-generated IDs survive replanning. A changed operation under the same key is a conflict. A new attempt ID, worker ID or agent run ID cannot sidestep an unresolved write.

| Durable state | Meaning | Permitted recovery |
| --- | --- | --- |
| `prepared` | Preconditions gathered. No dispatch permitted yet. | Reacquire ownership, reauthorize and observe. |
| `issuing` | One owner atomically reserved the effect before crossing the input boundary. | Treat a crash here as uncertain even if input may never have left. Read only. |
| `refused` | Owner proved no input occurred. | Refresh only for a recoverable reason and within current authority. |
| `uncertain` | Acknowledgment, owner or postcondition was lost. | Look up an authoritative receipt or reconcile with fresh state. Block duplicate writes. |
| `confirmed` | Evidence proves this effect. | Return the same receipt and evaluate remaining requirements. |
| `needs_user` | Evidence or authority cannot be obtained safely. | Pause with a safe summary. Keep the unresolved reservation. |

A losing worker cannot dispatch or finalize under an old generation. Revocation and lease expiry stop new work. They do not erase an outstanding reservation. If the destination supports an idempotency key, use the same key on an authorized retry. Otherwise, only definitive proof of no effect **and** exclusion of a late original write permit a new attempt. Timeout, an unchanged screenshot and a missing receipt on an eventually consistent site all fail that test. Never promise exactly-once behavior from a generic UI.

Until the durable store exists, disable automatic resume and whole-Action retries for potentially mutating computer use. Route lost ownership to human reconciliation. If an execution environment cannot enforce that restriction, admit reads only. Do not persist browser sessions, raw task payloads, frames, approvals or observation handles in the ledger.

## Reporting the outcome

| Event | Transport and legacy mapping | What the user hears |
| --- | --- | --- |
| Accepted or progressing | Keep the existing acceptance/handle format. No terminal `CompletionEvidence` yet. | “I’m checking the plan for Alex.” |
| Verified | `Completed` and `Success=true` only after all requirements pass. | “Alex’s saved plan is Enterprise.” |
| Already satisfied | Verified state goal with `Outcome=already_satisfied`, zero writes. | “Alex was already on Enterprise.” |
| Validation failed | `Failed` plus `unverified_no_change` and an authorized explanation. | “The form rejected the change. The plan is still Basic.” |
| Lost acknowledgment | `Failed` plus `ambiguous` and a non-retryable disposition. | “I submitted the change, but I couldn’t confirm it. I won’t submit again.” |
| Permission or user decision needed | `blocked` or `needs_user`. Use the bound request code when there is an actual pending request. | “Please confirm the selected account before I continue.” |
| Cancel, deadline, step limit or error | Preserve `Cancelled`, `TimeBudgetExceeded`, `MaxStepsReached`, `Impossible` or `Error` as applicable. Report any unresolved effect separately. | “I stopped. The last save is still unconfirmed.” |

Keep [ComputerUseResult](../../packages/AI/ComputerUse/src/types/results.ts) compatible. Add an optional versioned public projection. Align [Action result codes](../../metadata/actions/.computer-use.json), CDP result, resolver, polling query, [ContextTool serialization](../../packages/Angular/Generic/conversations/src/lib/components/realtime/channels/client-context-channel.ts), targeted channel and chat formatter. Carry safe evidence references and a next step on **failure** as well as success. Older callers receive a safe message and conservative success flag. Unknown versions or absent proof cannot imply completion.
