# Delivery order and release gates

[Overview and findings](README.md) · [Contracts](01-architecture-and-contracts.md) · [Test IDs](03-live-playwright-and-e2e-test-plan.md) · [Runtime flows](04-realtime-and-async-execution.md)

Each numbered slice is a release decision. Split the work inside a slice into the reviewable changes below. The current PR only changes this plan.

```mermaid
flowchart LR
    A["0A Contain current desktop risks"] --> D["2D Desktop goals"]
    B["0B Shared rules and privacy"] --> O["1A One task through two entry points"]
    O --> R["1B Wire results and interrupt"]
    R --> D
    R --> E["2B Extension and shared tab"]
    R --> W["3 Async recovery"]
    A --> GA["4 Expand by proven capability"]
    D --> GA
    E --> GA
    W --> GA
```

Run 0A and 0B in parallel. 2B, 2D and 3 can then advance independently after their prerequisites. Keep unproven mutation paths disabled. A successful test on a server browser never unlocks a desktop or an extension.

## 0A · Contain desktop risks now

**First PR — stop and redact.** Reproduce G3, G7, G8, G9 and G10 in [the current runner tests](../../packages/Angular/Generic/conversations/src/lib/services/desktop-control-goal-runner.test.ts), [service tests](../../packages/Angular/Generic/conversations/src/lib/services/realtime-desktop-control.service.dom.test.ts) and [host tests](../../packages/DesktopApp/src/__tests__/desktop-control-host-manager.test.ts).

* Remove summary-based early success. Treat unsupported completion as unverified. Strip raw typed data and free-form planner text from logs, steps and tool relays. Disable any visual path without approved egress and retention.
* In [DesktopControlHostManager](../../packages/DesktopApp/src/control/desktop-control-host-manager.ts), invalidate active and pending control on exposure loss before awaiting cleanup. Guard pending overlay creation, late prompt returns, direct input, pause/resume and session replacement. Refuse to arm if the stop mechanism is unavailable.
* Remove caller approval as authority in [IPC](../../packages/DesktopApp/src/main/ipc-router.ts) and [backend defaults](../../packages/DesktopApp/src/control/desktop-host-control-backend.ts). Gate Guided Click until 2D. Keep [the standalone picker](../../packages/DesktopApp/src/main/desktop-standalone-screen-picker.ts) and [bundled picker](../../packages/DesktopApp/renderer-app/app/desktop-screen-picker-modal.component.ts) consistent. Never grant from the checkbox alone.

**Second PR — display identity.** Reproduce G1, G2, G4 and G5 with negative origins and two equal-sized displays. Thread the verified source through [Electron main](../../packages/DesktopApp/src/main/electron-main.ts), the host, capture and native input. Check one translated target throughout. Reject unsupported geometry, stale coordinates, hidden capture and ungrounded input. An old client without a valid binding gets observation-only operation where allowed.

**Exit** · A3, A7 and C1–C5 for the affected behavior. Validate each OS separately. Until proven, withhold input on that backend. The kill switch, privacy fixes and refusal behavior survive all later rollbacks.

## 0B · Shared contracts and policy

**First PR — pure rules.** In [ComputerUse](../../packages/AI/ComputerUse/), add `src/contracts/` with the typed observations, receipts and evidence from [the contract](01-architecture-and-contracts.md). Implement `GuardedStepExecutor` and the shared outcome and evidence rules in `src/controls/`. Export both browser-safe subpaths. Land the [conformance fixtures](03-live-playwright-and-e2e-test-plan.md#core-reuse-gate) in the core package so all hosts can consume the same cases. In [ControlSecurityCore](../../packages/AI/ControlSecurityCore/), add the pending approval store and generation checks. Test expiry, cross-user and cross-target isolation, one-use races, pre-aborted work, invalid numbers and missing evidence with an injected clock.

**Second PR — data boundaries.** Introduce a safe event projection and optional Node diagnostic writer. Address G7/G18 in [prompt execution](../../packages/AI/MJComputerUse/src/engine/MJComputerUseEngine.ts), [MJAPI](../../packages/MJServer/src/resolvers/RunAIPromptResolver.ts), Action outputs, tool relay, logs and [control audit](../../packages/AI/ControlSecurityCore/src/audit/ControlAuditSanitizer.ts). Require private prompt options on both sides before enabling visual inference. Verify error, fallback and cancellation paths. Disable resend of uncertain writes at existing extension and remote transport boundaries immediately, ahead of full adapter convergence.

**Exit** · A2/A4/A7 unit and transport cases, D5, browser import gates and an actual build of a browser consumer. No change to test replay semantics.

## 1A · Prove one goal on watched and unattended browsers

**First PR — engine.** Turn [the two reproduced failures](03-live-playwright-and-e2e-test-plan.md#reproducing-the-core-failures) into failing tests before moving the desktop loop. Assert successor-frame identity and watched-page lifetime separately. Implement one guarded step at [ComputerUseEngine](../../packages/AI/ComputerUse/src/engine/ComputerUseEngine.ts). Make adapter ownership explicit. Integrate the post-action observation and evidence checks before result construction. Cover `StartUrl`, mixed tool/action responses, last-step success, visual caching, cancellation during settling and unsupported input. Keep [test driver oracles and replay](../../packages/AI/MJComputerUse/src/test-driver/ComputerUseTestDriver.ts) isolated from live recovery. Repair the opt-in [connect test setup](03-live-playwright-and-e2e-test-plan.md#existing-coverage) in this implementation PR.

**Second PR — two entry points.** Run the same controlled form task through [ComputerUseAction](../../packages/AI/MJComputerUse/src/action/ComputerUseAction.ts) and the [CDP session](../../packages/AI/RemoteBrowser/Cdp/src/cdp-remote-browser-session.ts). Carry trusted provider, actor, run/step and cancellation context. Preserve allowed domains and credential scope. Lock out unguarded native strategies and direct retries. Start with isolated test writes. Production async writes require the recovery guarantees in slice 3 or an enforceable no-retry boundary.

**Third PR — better target selection.** Address G19 once private observation and binding checks are in place. Enable [indexed controls and state-only observation](01-architecture-and-contracts.md#help-the-agent-find-the-right-control) through the shared engine on both paths. Update the metadata templates and standalone defaults together. Compare against the current controller on the same tasks and model. Capture selection errors, recovery, image calls, latency and cost.

**Exit** · A1–A3, A6, A9–A10, B6, D1 and the lost-response case from D2. Require a safe stop on process loss here. Test automatic recovery in slice 3. Demonstrate one save, a rejected save, a lost acknowledgment and a borrowed page surviving a second goal. Preserve existing test suites, regression replay and prompt parity.

## 1B · Report the result and stay interruptible

**First PR — public contract.** Implement the [status mapping](04-realtime-and-async-execution.md#reporting-the-outcome) through the Action, metadata, remote resolver and polling client. Keep legacy fields, version the safe result and test older peers. Wire failure details through the realtime and chat serializers. Block automatic success on partial outcomes.

**Second PR — delivery.** Enforce correlated progress, a separate cancel path and late-result rejection in RealtimeRuntime, AI/Agents and ng-conversations. Update [realtime metadata](../../metadata/prompts/.realtime-prompts.json), broker guidance and the session note together. Cover both direct calls and delegated work. Bind the target via available host registrations.

**Exit** · B1/B4/B5 on the watched browser and server Action, plus D1/D5. Add the extension leg in 2B. Inspect the spoken or text response, tool payload, persisted result and actual fixture state. A UI error, acceptance or one successful step must never become “saved”.

## 2B · Local browser and verified shared tab

**First PR — extension transport.** Extend `BrowserExecutionGuard` through [LocalBrowserChannel](../../packages/BrowserExtension/Core/src/channel/LocalBrowserChannel.ts), both adapters, [side panel](../../packages/BrowserExtension/Host/sidepanel-app/sidepanel-root.component.ts) and [builder](../../packages/BrowserExtension/Builder/src/ExtensionBrandBuilder.ts). Carry and verify document/frame identity and handles. Test `sendMessageToTab`, `forwardCommandToActiveWebTab` and auto-CDP after lost acknowledgments. Preserve the supervisor, actor, two ladder checks and trusted approval UI.

**Second PR — admission.** Add a verified host for the shared-tab grant, capability discovery and cancellation. Keep independent local and remote browser identities. Remove production localhost probing and port arithmetic. Resolve managed server policy before brand or user options. Keep portal and API endpoints distinct.

**Exit** · A1–A8 and B1–B5 on an unpacked build, including content script, debugger and auto paths. No fallback to OS input.

## 2D · Desktop goals and Guided Click

**First PR — native grounding and consent.** Extend AX bounds and identity across backend, adapter and planner. Implement trusted per-action approval, expiry and denial. Keep previews out of captured content and verify the original focus after approval. Test both picker builds, missing display IDs, elevation limits and all stop paths.

**Second PR — replace the loop.** Create a main-process goal coordinator around [DesktopControlBrowserAdapter](../../packages/AI/ComputerUse/src/desktop/DesktopControlBrowserAdapter.ts) and the guarded engine. Add typed, sender-checked IPC and a private prompt client. Move `run_goal` and `cancel_goal` behind the bridge. Retire the renderer loop after parity. Smoke-test the app staged by [prepare-package.mjs](../../packages/DesktopApp/scripts/prepare-package.mjs), including preload, picker and overlays.

**Exit** · A3/A4/A7, B4 and all Suite C checks on each enabled platform. Keep unavailable backends visible as unavailable. Never silently revert to the old planner.

## 3 · Durable async recovery

**First PR — storage decision.** Prove atomic reservation, uniqueness, expiry, authorized readback and stale-writer rejection against a real provider. Reuse existing storage only if it meets [the effect recovery contract](04-realtime-and-async-execution.md#effect-recovery). If it cannot, design a minimal dedicated entity with ownership, controlled transitions, retention and index constraints. Review SQL Server and PostgreSQL parity before enabling this feature. A JSON step payload alone cannot serialize competing workers.

**Second PR — resume and handoff.** Integrate trusted intent IDs with Action invocation, existing agent requests and run continuation. Bind evidence across attempts. Do not add a second scheduler. For deployments using a queue, prove redelivery safety and loss of lease. Keep an unresolved record until reconciled or explicitly dispositioned.

**Exit** · Suite D, including process termination between dispatch and recording the result, two claimants and denial after resume. Enable automated continuation only for proven destinations.

## 4 · Rollout and rollback

Ship by provider, host version, operating system and permission tier. First compare read-only decisions against fixtures, then pilot user-approved changes, then enable supervised runs where policy permits. Use the [scorecard](03-live-playwright-and-e2e-test-plan.md#scorecard). Never shadow-execute a second write.

A wrong target, duplicate effect, data leak, stale approval or false success stops expansion. Disable the affected mutation capability, invalidate outstanding grants and inspect the safe audit trail. Preserve pending effects for read-only reconciliation. Leave independently authorized MJ operations available. Terminal access and unattended personal-desktop control remain outside this rollout.

## Every implementation PR

* Add the failing regression first. Compile and run `pnpm test` in each touched package. Run both local integration suites and the applicable A–D checks. Capture pass/fail/skip counts, fixture revision and the evidence for each enabled host.
* Follow [changeset rules](../../.claude/rules/changesets.md) for every changed package. On `next`, use `patch` for code-only slices and `minor` for a slice changing declarative metadata or migrations. Follow [metadata](../../metadata/CLAUDE.md) and [migration](../../migrations/CLAUDE.md) guidance. Use an isolated database, push metadata before generating files, and prove any new migrations on both platforms.
* Run `npm run check:guards`, `npm run check:standards` and `npm run check:changeset`. For browser changes add `check:browser-manifest` and `check:isomorphic-imports`. For UI changes add `check:ui` and follow [UI layering](../../guides/UI_LAYERING_GUIDE.md). A skipped required platform test leaves that capability disabled.
