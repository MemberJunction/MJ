# Computer use for realtime and async MJ agents

**Proposed design · [PR #7982](https://github.com/MemberJunction/MJ/pull/7982) · documentation only**

A user asks, “Save the Enterprise plan for Alex.” The page accepts the click and the connection drops. A voice agent should say “I submitted it, but I haven’t confirmed the save.” A background agent should check the same record on resume. **Neither should click Save again just because the reply was lost.** Both should be able to explain what changed, where they acted and what still needs a person.

## Recommendation

Make [ComputerUse](../../packages/AI/ComputerUse/) the implementation shared by realtime and async agents. Keep [MJComputerUse](../../packages/AI/MJComputerUse/) responsible for MJ prompts, identity, credentials and run history. Every supported host should bind an action to what the agent saw, authorize it where input occurs and check the result against the user’s goal. Prefer a typed MJ operation or structured UI state when it can answer the request.

Start with two changes that can ship independently. Fix the immediate desktop safety and privacy issues. In parallel, prove one browser task end to end through **both** the realtime goal and the existing async `Computer Use` Action. Expand to the extension and the desktop planner once the same failure cases pass on both paths.

[NVIDIA Open Computer Agent (NOCA)](https://github.com/NVIDIA/NOCA) separates planning, execution and assessment on isolated target machines. MJ also operates in a person’s live workspace. A visible screen, an attached browser, a server-owned browser and permission to act are four different things. Keep those boundaries even when the same model can see all four.

| Read | What it decides |
| --- | --- |
| [1 · Architecture and contracts](01-architecture-and-contracts.md) | Who can observe, authorize, dispatch and verify. Includes desktop geometry, approval, privacy and typed results. |
| [2 · Delivery order](02-phased-implementation-roadmap.md) | First fixes, owners, dependencies, migration boundaries and rollback for each slice. |
| [3 · Verification](03-live-playwright-and-e2e-test-plan.md) | Reproducible fixtures, wire-level assertions, real browser and device coverage, and how to measure improvement. |
| [4 · Realtime and async execution](04-realtime-and-async-execution.md) | How the same request moves through voice, connected chat and a worker. Includes timeout, takeover, approval and crash recovery. |

## How the core libraries get better

A fix for a stale click or a lost reply should reach every host through one implementation. The proposed dependency paths below show where a change takes effect.

```mermaid
flowchart TD
    Action["Async ComputerUseAction"] --> MJ["MJComputerUseEngine"]
    Voice["Realtime CDP goal"] --> Progress["MJProgressComputerUseEngine"]
    Progress --> MJ
    Test["ComputerUseTestDriver"] --> MJ
    MJ -->|inherits| Core["ComputerUseEngine"]
    Desktop["Electron desktop goal"] --> Core
    Core --> Step["Shared /controls executor"]
    Browser["Extension and shared-tab verbs"] --> Step
    Step -->|through an injected controller| Owner["Host checks the target and issues input"]
```

| Library | Improvement for the next caller | Consumers |
| --- | --- | --- |
| `@memberjunction/computer-use/controls` (proposed browser-safe export) | One implementation of observation validity, single-effect admission, outcome classification and evidence evaluation. Reuse `/browser-probe` for DOM discovery. | Core engine, extension channel and verified shared-tab host. A single verb can use these controls without running a planner. |
| `@memberjunction/computer-use` | One guarded `ComputerUseEngine` loop, fresh post-action readback, explicit adapter ownership, honest completion and reusable contract tests. | Direct Node users, the MJ engine subclass, Electron main and regression testing. |
| `@memberjunction/computer-use-engine` | One MJ integration for actor, provider, policy, prompts, run steps, cancellation and safe results. | Existing `ComputerUseAction` for async work, `MJProgressComputerUseEngine` for realtime CDP goals and `ComputerUseTestDriver` for tests. |

A new browser or desktop host should implement target discovery, authorization, input and observation. It should inherit the loop or call the shared single-step controls. Native MJ operations keep their existing permission and readback paths. [The reuse gate](03-live-playwright-and-e2e-test-plan.md#core-reuse-gate) checks this in CI with the real library in the call path.

## What MJ already has

Source links reflect the [reviewed application revision](https://github.com/MemberJunction/MJ/commit/d3a5e5243a3f2985673709a7a10bb0db4e9f5765). In [two Chromium runs](03-live-playwright-and-e2e-test-plan.md#reproducing-the-core-failures) the default CDP goal offered no indexed controls. Enabling the existing `ElementGrounding` option let the controller click **Save** by index. Both runs gave the judge a stale frame (G3) and lost the watched page (G17). The plan [makes grounded actions the first choice](01-architecture-and-contracts.md#help-the-agent-find-the-right-control) on supported targets (G19). Other findings come from source inspection and reported symptoms. Device-level reproduction and performance baselines remain open.

| Surface | Existing path | Decision |
| --- | --- | --- |
| MJ UI in voice or chat | [Agent-aware UI](../../guides/AGENT_AWARE_UI_GUIDE.md) routes `ComponentUI` and named client tools through [AgentClientSession](../../packages/AI/AgentsClient/src/generic/AgentClientSession.ts). | Use the mounted tool and its authorization callback. Check the resulting widget or record state. |
| Realtime shared tab | [Shared surface control](../../packages/RealtimeRuntime/src/session/shared-surface-control.ts) already has a capture-bound grant, ordered commands and cancellation. | Reuse the grant and handles. An open share alone grants no input. |
| Local extension | [LocalBrowserChannel](../../packages/BrowserExtension/Core/src/channel/LocalBrowserChannel.ts) uses the ladder, supervisor, guards and [browser probe](../../packages/AI/ComputerUse/src/browser-probe/index.ts). [Chat registration](../../packages/Angular/Generic/conversations/src/lib/services/conversations-runtime-bootstrap.service.ts) is text-only. | Bind the actual tab and frame. Require a verified realtime host before advertising voice control. |
| Remote browser | [Realtime resolver](../../packages/MJServer/src/resolvers/RemoteBrowserActionResolver.ts) starts and polls goals. [CDP session](../../packages/AI/RemoteBrowser/Cdp/src/cdp-remote-browser-session.ts) injects its adapter into the [MJ goal engine](../../packages/MJServer/src/agentSessions/remoteBrowserGoalEngine.ts). Text conversations have granular verbs. | Preserve the watched page, progress, credential indirection and human takeover. Treat `Running` as acceptance only. |
| Async agent or workflow | [Active Action metadata](../../metadata/actions/.computer-use.json) → [ComputerUseAction](../../packages/AI/MJComputerUse/src/action/ComputerUseAction.ts) → [MJComputerUseEngine](../../packages/AI/MJComputerUse/src/engine/MJComputerUseEngine.ts) → [ComputerUseEngine](../../packages/AI/ComputerUse/src/engine/ComputerUseEngine.ts). | Start here for unattended browser work. Carry the acting user, provider, budget, cancellation and trusted run lineage. |
| Electron desktop | [ControlDesktop](../../packages/Angular/Generic/conversations/src/lib/services/realtime-desktop-control.service.ts) uses an [Angular planner](../../packages/Angular/Generic/conversations/src/lib/services/desktop-control-goal-runner.ts). [Electron main](../../packages/DesktopApp/src/main/electron-main.ts) builds a backend, but the goal loop does not drive the [desktop adapter](../../packages/AI/ComputerUse/src/desktop/DesktopControlBrowserAdapter.ts). | Put the guarded loop in Electron main. Keep the renderer thin. Disclose and gate any model-bound screen data separately. |

## Review findings and acceptance criteria

The original G1–G13 IDs are preserved. G14–G19 cover gaps across packages. Each row points to a planned [test](03-live-playwright-and-e2e-test-plan.md) and [delivery slice](02-phased-implementation-roadmap.md).

| ID | Finding and source | Required outcome | Slice · proof |
| --- | --- | --- | --- |
| G1 | The [host](../../packages/DesktopApp/src/control/desktop-control-host-manager.ts) requests an unscoped snapshot. [macOS](../../packages/DesktopApp/src/control/macos-input-backend.ts), [Windows](../../packages/DesktopApp/src/control/windows-input-backend.ts) and [Linux](../../packages/DesktopApp/src/control/linux-input-backend.ts) lack a shared display identity on that call. | Capture the selected display or refuse. Prove identity even on equal-sized monitors. | 0A · C1 |
| G2 | The host checks request points before resolving display offsets. | Guard and dispatch the same translated target, including drag and scroll. | 0A · C1/C5 |
| G3 | The Angular runner accepts `done` and `summaryIndicatesCompletion` can skip the action. The engine’s step-start screenshot can predate the last action. | A fresh, goal-specific check decides success. | 0A/1 · A3/B4 |
| G4 | Snapshot and window reads are separate. Focus can change while planning or awaiting guards. | Reject a stale proposal before input. | 0A/2D · A1/C4 |
| G5 | Blocking window-hide shortcuts leaves wallpaper clicks possible. | Reject ungrounded desktop targets. | 0A · C5 |
| G6 | The [backend contract](../../packages/AI/ComputerUse/src/desktop/DesktopControlBackend.ts) lacks node bounds. The engine reads interactive elements separately from accessibility snapshots. | End-to-end OS accessibility (AX) grounding with validated bounds and focus. | 2D · C6 |
| G7 | The Angular trace includes typed text. [Tool relay](../../packages/MJServer/src/resolvers/RealtimeClientSessionResolver.ts) persists arguments and results. The Action exposes final media. | Project safe data before every model, history, audit and diagnostic boundary. | 0A/0B · A7 |
| G8 | [Lease evaluation](../../packages/AI/ControlSecurityCore/src/lease/ControlLeaseManager.ts) takes an approval boolean. [IPC](../../packages/DesktopApp/src/main/ipc-router.ts) accepts it from a caller. | Guided Click requires a trusted, single-use decision on that exact action. | 0A/2D · A4/C2 |
| G9 | Ending a share can leave the lease and overlays active. Hidden capture can still be running. | Revoke immediately on exposure loss. Distinguish stopping control from stopping sharing. | 0A · C3 |
| G10 | Quick control can be requested before a verified monitor and call identity are bound. The two picker paths differ. | Verify source and actor in main on both paths. | 0A · C2 |
| G11 | [DesktopHostControlBackend](../../packages/DesktopApp/src/control/desktop-host-control-backend.ts) reports the primary viewport. The adapter caches dimensions. | Drive the shared engine using the current display and one coordinate transform. | 2D · C1/C6 |
| G12 | Context tools, shared capture, extension and remote sessions have different owners. | Resolve a capability for the requested target. A denial never authorizes a different route. | 1/2B · A5/B2 |
| G13 | [Side panel](../../packages/BrowserExtension/Host/sidepanel-app/sidepanel-root.component.ts) and [brand builder](../../packages/BrowserExtension/Builder/src/ExtensionBrandBuilder.ts) infer local ports. | Respect managed endpoints and configured origins. | 2B · A8 |
| G14 | [Extension auto mode](../../packages/BrowserExtension/Core/src/adapters/ExtensionBrowserAdapter.ts), reinjection and remote recovery can retry a failed operation. | An uncertain submit produces at most one input and a readback or handoff. | 0B/1/2B · A2/D2 |
| G15 | [ContextTool](../../packages/Angular/Generic/conversations/src/lib/components/realtime/channels/client-context-channel.ts) and [chat formatting](../../packages/AI/Agents/src/client-tool-results.ts) can lose failed result data. | The model receives the safe status and next step on both outcomes. | 1 · B4/D1 |
| G16 | [Goal registry](../../packages/MJServer/src/agentSessions/remoteBrowserGoalRegistry.ts) holds transient session state. A restarted Action creates a fresh engine. | A resumed run can reconcile a pending effect without reusing a grant or resubmitting. | 1/3 · D2–D4 |
| G17 | The injected adapter lifecycle in `ComputerUseEngine` can close or scrub a page that belongs to a live session. | Two goals and a human takeover keep the same page. | 1 · A9 |
| G18 | The [prompt resolver](../../packages/MJServer/src/resolvers/RunAIPromptResolver.ts) and [prompt logging defaults](../../packages/AI/Prompts/src/__tests__/AIPromptRunner.media-redaction.test.ts) make local execution insufficient for privacy. | Enforce inference and retention policy independently, including fallback calls. | 0B · A7/D5 |
| G19 | Neither [CDP goal construction](../../packages/AI/RemoteBrowser/Cdp/src/cdp-remote-browser-session.ts) nor [Action parameter mapping](../../packages/AI/MJComputerUse/src/action/ComputerUseAction.ts) enables the engine’s indexed controls. | Both paths offer permitted controls by default. A state-only run succeeds without capturing pixels. | 1A · A10/B6 |

## Decisions for review

| ID | Proposed default | What would change it |
| --- | --- | --- |
| D1 | Electron main owns desktop input and runs the shared loop. MJAPI mediates allowed model requests. | Require an approved local model or disable visual planning when pixels must stay on device. |
| D2 | Keep observations in memory. Persist minimum audit facts and recovery state under policy. Optional sanitized `traj.jsonl`, no automatic frames on failure. | Explicit diagnostic consent, retention limits and a verified export filter. |
| D3 | Prefer deterministic readback. Budget independent model assessment for ambiguous visual goals. | Compare measured task success, cost and latency in each mode. |
| D4 | Share end revokes control. Control end alone may leave the sharing indicator. | A new grant requires a new user action. |
| D5 | Desktop input requires a verified whole monitor. A shared tab can use its own scoped control. | A separately tested window-specific capture and input contract. |
| D6 | Defer the optional terminal controller. | A separate proposal must demonstrate a task that a typed MJ or host operation cannot cover. |
| D7 | Unattended work uses an authorized server browser. A connected agent may request human help on a local surface. | A future managed-device model with independent enrollment, isolation and revocation. |
| D8 | Start with an explicit stop on uncertainty. Enable automatic recovery only with durable effect tracking. | Demonstrate the restart and concurrency tests in Suite D, including stale workers. |
