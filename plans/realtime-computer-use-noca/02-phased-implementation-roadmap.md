# 02 — Phased Implementation Roadmap (Builder-Ready PR Slices)

This roadmap breaks the architecture in [`01-architecture-and-contracts.md`](01-architecture-and-contracts.md) into **five independently reviewable, PR-sized slices** (Phases 0–4). Each slice follows MemberJunction's Definition of Done: **failing-first Vitest unit tests**, targeted package builds (`cd packages/<Name> && pnpm run build`), repo-wide gates (`check:guards`, `check:standards`, `check:browser-manifest`, `check:isomorphic-imports`, `check:ui`, `check:changeset`), and integration / Playwright verification (detailed in [`03-live-playwright-and-e2e-test-plan.md`](03-live-playwright-and-e2e-test-plan.md)).

---

## Dependency Order

```mermaid
flowchart LR
    P0["Phase 0: Contracts, Browser-Safe Subpath & traj.jsonl"]
    P1["Phase 1: Observation-Bound Desktop Control, Multi-Monitor Fix & Assessor"]
    P2["Phase 2: Browser DOM/ARIA Convergence & Unified Router"]
    P3["Phase 3: Exact-Call Guided Click, Overlay & Electron UX Polish"]
    P4["Phase 4: Opt-In Guarded Terminal Controller"]

    P0 --> P1
    P0 --> P2
    P1 --> P3
    P2 --> P3
    P1 --> P4
```

Phases 1 and 2 can proceed in parallel after Phase 0 lands. Phase 3 hardens approval UX and multi-monitor/overlay edge cases across both controllers. Phase 4 is strictly opt-in and can ship independently once Phase 1 is proven.

---

## Phase 0 — Shared Contracts, Browser-Safe Subpath & `traj.jsonl` Recorder

**Goal:** Establish the zero-Node `@memberjunction/computer-use/contracts` subpath, canonical coordinate math, exact-call approval digest primitives in `@memberjunction/ai-control-security-core`, and the redacted `JsonlTrajectoryRecorder` in `@memberjunction/computer-use` — with zero behavior regressions to existing callers.

### Exact Files to Create / Modify

| Action | Path | Summary |
| --- | --- | --- |
| **Modify** | `packages/AI/ComputerUse/package.json` | Add `"./contracts"` export + `typesVersions` entry pointing to `dist/contracts/index.{js,d.ts}`. |
| **Create** | `packages/AI/ComputerUse/src/contracts/observation.ts` | `ObservationStamp`, `DisplayGeometry`, `WindowIdentity`, `DomObservationMeta`, `ObservationDriftCode`, `ObservationValidationResult`, pure SHA-256/canonical digest helpers (injectable/WebCrypto + Node fallback). |
| **Create** | `packages/AI/ComputerUse/src/contracts/coordinates.ts` | Pure multi-monitor math: `NormalizedToDisplayLocalDip`, `DisplayLocalToGlobalDip`, `GlobalDipToDisplayLocal`, `ClampNormalizedCoord`, `VerifyCaptureGeometry`. |
| **Create** | `packages/AI/ComputerUse/src/contracts/controller-surface.ts` | `ControllerKind`, `ControllerCapabilities`, `GroundedElement`, `UnifiedAction`, `ControllerObservation`, `ControllerActionRequest`, `ControllerActionOutcome`, `IActionController`. |
| **Create** | `packages/AI/ComputerUse/src/contracts/reconciliation.ts` | `ActionLifecycleState`, `ActionLedgerEntry`, `ReconciliationDecision`, `IdempotencyRecord`, pure `ClassifyOutcomeForReconciliation()`. |
| **Create** | `packages/AI/ComputerUse/src/contracts/completion.ts` | `CompletionStatus`, `EvidenceItem`, `CompletionEvidence`. |
| **Create** | `packages/AI/ComputerUse/src/contracts/trajectory.ts` | `TrajectoryEventKind`, `TrajectoryEvent`, `RedactTrajectoryValue()`, `SanitizeUrlForTrajectory()`. |
| **Create** | `packages/AI/ComputerUse/src/contracts/index.ts` | Barrel re-exporting all pure contracts (ZERO Node, `pngjs`, or `playwright` imports!). |
| **Modify** | `packages/AI/ComputerUse/src/index.ts` | Re-export `./contracts/index.js` + new Node trajectory recorder. |
| **Create** | `packages/AI/ComputerUse/src/trajectory/JsonlTrajectoryRecorder.ts` | Append-only `traj.jsonl` writer + optional PNG frame writer (`frames/obs-<seq>.png`), 7-day / 250 MB ring-buffer eviction, fail-loud write error handling, strict secret redaction (`G7`). |
| **Modify** | `packages/AI/ControlSecurityCore/src/types/control-security-types.ts` | Add `ExactCallApprovalBinding`, `ExactCallApprovalToken`, `ExactCallVerificationResult`, and optional `AllowTerminalControl?: boolean` on `EnterpriseManagedPolicy`. |
| **Create** | `packages/AI/ControlSecurityCore/src/approval/ExactCallApprovalStore.ts` | Single-use, short-TTL (`30_000 ms`) approval token minter + verifier bound to `{LeaseId, Controller, ObservationId, ObservationStampDigest, ActionVerb, CanonicalArgsHash, TargetIdentityHash}`. |
| **Modify** | `packages/AI/ControlSecurityCore/src/lease/ControlLeaseManager.ts` | Support optional `ExactCallToken` + `LiveBinding` in `EvaluateAction()` alongside existing `ApprovedByUser` (backward-compatible during Phase 1–2 migration, strict in Phase 3). |
| **Modify** | `packages/AI/ControlSecurityCore/src/index.ts` | Export `ExactCallApprovalStore` and new types. |

### Failing-First Vitest Unit Tests

- `packages/AI/ComputerUse/src/__tests__/contracts-coordinates.test.ts` — Tests 3-monitor negative-origin math (left monitor at `(-1920, 0)`, center primary `(0, 0)` 2x Retina, right vertical monitor `(2560, -300)`), boundary clamping, and aspect-ratio invariance.
- `packages/AI/ComputerUse/src/__tests__/contracts-browser-safety.test.ts` — Static import guard asserting zero `node:*`, `fs`, `path`, `pngjs`, or `playwright` imports reachable from `src/contracts/`.
- `packages/AI/ComputerUse/src/__tests__/JsonlTrajectoryRecorder.test.ts` — Verifies schema version, monotonic `Seq`, redaction of typed text / Bearer tokens / JWTs / URL query secrets, ring-buffer cleanup, and fail-loud error on unwritable path.
- `packages/AI/ControlSecurityCore/src/__tests__/exact-call-approval.test.ts` — Proves valid token passes once, replay of same token fails (`APPROVAL_ALREADY_CONSUMED`), expired token fails (`APPROVAL_EXPIRED`), and ANY drift in `ObservationStampDigest`, `TargetIdentityHash`, or `CanonicalArgsHash` fails closed (`APPROVAL_BINDING_MISMATCH`).

### Changeset & Gates
- **Changeset:** `patch` listing `@memberjunction/computer-use` and `@memberjunction/ai-control-security-core`.
- **Checks:** `cd packages/AI/ControlSecurityCore && pnpm run build && pnpm test`, `cd packages/AI/ComputerUse && pnpm run build && pnpm test`, `npm run check:isomorphic-imports`, `npm run check:browser-manifest`, `npm run check:guards`, `npm run check:standards`, `npm run check:changeset`.

---

## Phase 1 — Observation-Bound Desktop Control, Multi-Monitor Fix & Evidence-Gated Assessor

**Goal:** Close defects **G1, G2, G3, G4, G5, G6, G7, G11** by wiring `@memberjunction/computer-use` (`ComputerUseEngine` + `DesktopControlBrowserAdapter` + `HybridJudge` + `perceptual-hash` + `JsonlTrajectoryRecorder`) directly into Electron main (`@memberjunction/desktop-app`), fixing display-scoped capture & Sensitive-App coordinate translation on all 3 OSes, and retiring the duplicate 747-line Angular renderer loop!

### Exact Files to Create / Modify

| Action | Path | Summary |
| --- | --- | --- |
| **Modify** | `packages/AI/ComputerUse/src/desktop/DesktopControlBackend.ts` | Extend `IDesktopControlBackend` with `GetSharedDisplayGeometry()`, `CaptureDisplaySnapshot(bounds)`, `GetActiveWindowIdentity()`, `GetWindowAtPoint(globalX, globalY)`, and `Bounds` on `DesktopControlAccessibilityTreeNode`. |
| **Modify** | `packages/AI/ComputerUse/src/desktop/DesktopControlBrowserAdapter.ts` | Add `Observe()` returning `ObservationStamp` + `dHash` + flattened AX `GroundedElement[]`, preflight drift validation (`STALE_OBSERVATION`, `WINDOW_FOCUS_DRIFT`, `WINDOW_BOUNDS_DRIFT`, `DISPLAY_LAYOUT_CHANGED`, `WALLPAPER_HIT_BLOCKED`), idempotency cache, and successor capture. |
| **Create** | `packages/AI/ComputerUse/src/engine/ActionReconciler.ts` | Implements `ActionLifecycleState` transitions, pre-dispatch vs. post-dispatch uncertainty handling, and fresh-observation reconciliation (never blind replay of ambiguous mutations!). |
| **Create** | `packages/AI/ComputerUse/src/judge/EvidenceGatedAssessor.ts` | Wraps `HybridJudge` (`HeuristicJudge` + `LLMJudge`) + `ComputePerceptualHash` / `HashDistance` + `ExecuteGoalPostconditions` to produce `CompletionEvidence`; blocks false `"done"` when zero delta occurred on a mutating goal. |
| **Modify** | `packages/AI/ComputerUse/src/engine/ComputerUseEngine.ts` | Support injecting an `IActionController` (or adapter implementing `Observe`/`ValidateObservation`), wire `ActionReconciler`, `EvidenceGatedAssessor`, and `JsonlTrajectoryRecorder` hooks into `executeMainLoop()`. Preserve full backwards compatibility for existing `PlaywrightBrowserAdapter` + `Replay()` callers. |
| **Modify** | `packages/AI/MJComputerUse/src/engine/MJComputerUseEngine.ts` | Wire `Desktop Control - Evidence Assessor` prompt lookup and pass `CompletionEvidence` / `TrajectoryPath` through `ComputerUseResult`. |
| **Modify** | `packages/DesktopApp/src/control/desktop-control-contracts.ts` | Add `DisplayBounds` parameter to `INativeDesktopInputBackend.CaptureScreenSnapshot(bounds?: DisplayBounds)`, add `ObservationId` / `ExpectedStampDigest` / `IdempotencyKey` to `DesktopControlActionRequest`, and add `ControlRunGoal` / `ControlCancelGoal` IPC request/result contracts. |
| **Modify** | `packages/DesktopApp/src/control/macos-input-backend.ts` | **Fix G1:** Use `screencapture -x -t png -R x,y,w,h` when `bounds` is passed! **Fix G6:** Populate `Bounds: { X, Y, Width, Height }` on every node inside `MACOS_AX_TREE_JXA` (lines 432–461). Add `CGWindowID` in `MACOS_ACTIVE_WINDOW_JXA`. |
| **Modify** | `packages/DesktopApp/src/control/windows-input-backend.ts` | **Fix G1:** Capture passed display `bounds` with Per-Monitor DPI awareness (`CopyFromScreen` on exact monitor rectangle, never hardcoded `PrimaryScreen.Bounds`!). |
| **Modify** | `packages/DesktopApp/src/control/linux-input-backend.ts` | **Fix G1:** Crop `import -window root -crop WxH+X+Y` (X11) / `grim -g "X,Y WxH"` (Wayland) to shared display bounds. |
| **Modify** | `packages/DesktopApp/src/control/desktop-control-host-manager.ts` | **Fix G2:** Translate target points via `resolveTargetPoint()` **before** `evaluateSensitiveGuardsForRequest()`! Maintain `ObservationStamp` store + monotonic `controllerEpoch` + `displayLayoutEpoch`; validate stamps in `ExecuteAction()`; reject bare-wallpaper hits (`WALLPAPER_HIT_BLOCKED`, **Fix G5**). |
| **Modify** | `packages/DesktopApp/src/control/desktop-host-control-backend.ts` | **Fix G11:** Return `sharedDisplayBounds` (falling back to primary display only when unset) from `GetViewportDimensions()`, forward display-scoped capture and AX bounds. |
| **Create** | `packages/DesktopApp/src/control/desktop-goal-coordinator.ts` | Electron main-process runner instantiating `DesktopControlBrowserAdapter(controlBackend)` + `ComputerUseEngine` subclass (calling MJAPI `RunAIPrompt` via authenticated fetch/GraphQL for `Desktop Control - Vision Planner` and `Desktop Control - Evidence Assessor`), recording `traj.jsonl`, and returning `CompletionEvidence` over IPC! |
| **Modify** | `packages/DesktopApp/src/preload/desktop-preload-bridge.ts`, `src/main/ipc-router.ts`, `src/main/electron-main.ts` | Register `ControlRunGoal` and `ControlCancelGoal` IPC channels bound to `DesktopGoalCoordinator` (using the `controlBackend` already created at `electron-main.ts:1769`!). |
| **Modify** | `packages/Angular/Generic/conversations/src/lib/services/realtime-desktop-control.service.ts` | Delegate `operation: "run_goal"` and `"cancel_goal"` over `window.mjDesktopBridge.Control.RunGoal(...)` / `CancelGoal()`, returning `CompletionEvidence` verbatim. Keep redacted summaries only (**Fix G7**). |
| **Modify / Retire** | `packages/Angular/Generic/conversations/src/lib/services/desktop-control-goal-runner.ts` | Remove the duplicate 747-line browser-side vision loop and delete `summaryIndicatesCompletion()` (**Fix G3**); keep only thin exported prompt-ID constants / types (or bridge fallback guard) if still referenced by tests. |
| **Modify** | `metadata/prompts/.realtime-prompts.json` & `metadata/prompts/templates/realtime/desktop-control-vision-planner.template.md` | Upgrade planner template to consume `observationId` + AX `elements[]` + `expectedEffect` and emit `done_candidate`; add new `Desktop Control - Evidence Assessor` prompt row + `desktop-control-evidence-assessor.template.md`. |
| **Modify** | `metadata/prompts/templates/realtime/desktop-control-session-note.template.md` & `co-agent-interactive-surface-framing.template.md` | Instruct realtime voice co-agent: NEVER state completion unless `Status === 'verified_done'`; cite `DeltaSummary` honestly on `unverified_no_change` or `ambiguous`. |

### Failing-First Vitest Unit Tests

- `packages/DesktopApp/src/__tests__/macos-multi-monitor-capture.test.ts` — Fails before fix: asserts `CaptureScreenSnapshot({ X: -1920, Y: 0, Width: 1920, Height: 1080 })` invokes `screencapture` with `-R -1920,0,1920,1080` (and Windows/Linux equivalents), never primary-only.
- `packages/DesktopApp/src/__tests__/desktop-control-host-manager.test.ts` — Add tests proving:
  1. `GetTargetAtPoint` receives translated **global** coordinates (`OriginX + localX`) on Monitor 2/3 (`G2`).
  2. Stale `ObservationId`, expired TTL, shifted foreground window, or changed display layout rejects fail-closed with typed `ObservationDriftCode` BEFORE calling `inputBackend.Click` (`G4`).
  3. Clicking bare desktop wallpaper when targeting an app window fails closed with `WALLPAPER_HIT_BLOCKED` (`G5`).
  4. Duplicate `IdempotencyKey` returns cached outcome without invoking native input twice.
- `packages/AI/ComputerUse/src/__tests__/EvidenceGatedAssessor.test.ts` — Proves planner `done_candidate` with `HashDistance <= 2` and no AX/DOM change is **rejected** (`Status: 'unverified_no_change'`, `Success: false`), while verified visual + AX delta passes (`Status: 'verified_done'`, `Success: true`) (`G3`).
- `packages/AI/ComputerUse/src/__tests__/ActionReconciler.test.ts` — Proves post-dispatch timeout enters `ambiguous`, re-observes, marks `reconciled` if state changed, or escalates `needs_user` instead of replaying a mutating submit click.
- `packages/DesktopApp/src/__tests__/desktop-goal-coordinator.test.ts` — End-to-end mocked main-process run verifying `ComputerUseEngine` + `DesktopControlBrowserAdapter` + `traj.jsonl` creation with zero raw typed text (`G7`).

### Changeset & Gates
- **Changeset:** **`minor`** (touches `metadata/prompts/`) listing `@memberjunction/core`, `@memberjunction/computer-use`, `@memberjunction/computer-use-engine`, `@memberjunction/desktop-app`, `@memberjunction/ng-conversations`, `@memberjunction/ai-agents`.
- **Checks:** Build & test all modified packages + `pnpm run test:integration` (deterministic suite) + Suite A (Playwright) + Suite C1/C6 smoke check.

---

## Phase 2 — Browser DOM/ARIA Controller Convergence & Unified Realtime Router

**Goal:** Close defects **G12** and **G13** by adapting `@memberjunction/browser-extension-core` onto the shared `IActionController` + `ObservationStamp` + `EvidenceGatedAssessor` contracts, routing web targets to DOM/ARIA first inside realtime sessions, and eliminating hardcoded `4201`/`4215`/`4203` localhost port probes.

### Exact Files to Create / Modify

| Action | Path | Summary |
| --- | --- | --- |
| **Create** | `packages/AI/ComputerUse/src/browser/PlaywrightActionController.ts` | Adapts `PlaywrightBrowserAdapter` / `SharedContextBrowserAdapter` to `IActionController` (`Kind: 'browser'`) with `ObservationStamp` (`DomVersion`, `NormalizedUrl`, `FrameHash`) and preflight drift checks — used in headless CI & RemoteBrowser! |
| **Modify** | `packages/BrowserExtension/Core/src/adapters/InPageContentScriptExecutor.ts` | Add lightweight `MutationObserver` maintaining monotonic `domVersion` per document; stamp `DomVersion`, `ScrollX`, `ScrollY`, and `ObservationStamp` on `BrowserPageStateSnapshot`; verify `ExpectedObservationId` / `ExpectedDomVersion` before clicking or filling (`STALE_OBSERVATION` / `DOM_VERSION_DRIFT` fail-closed). |
| **Modify** | `packages/BrowserExtension/Core/src/adapters/ContentScriptBrowserAdapter.ts`, `ChromeDebuggerBrowserAdapter.ts`, `ExtensionBrowserAdapter.ts` | Propagate `ObservationStamp` & `IdempotencyKey` through `ExecutionGuard`; return structured post-action `Successor` page state (`BeforeDomVersion -> AfterDomVersion`, `UrlChanged`, `ElementValueReadback`) for evidence-gated verification! |
| **Create** | `packages/BrowserExtension/Core/src/adapters/ExtensionActionController.ts` | Implements `IActionController` (`Kind: 'browser'`) from `@memberjunction/computer-use/contracts` over `ExtensionBrowserAdapter`, wiring `PreActSupervisorHook` + `ExactCallApprovalToken` verification + `ActionReconciler`! |
| **Modify** | `packages/BrowserExtension/Core/src/channel/LocalBrowserChannel.ts` | Expose `RunBrowserGoal` / `ObserveStamped` verbs (or upgrade `ClickElement`/`FillInput`/`Navigate` to accept `observationId` + return `CompletionEvidence` / `DeltaSummary`) while remaining backwards-compatible with existing Channels v2 consumers. |
| **Create** | `packages/AI/Agents/src/realtime/unified-controller-router.ts` | Pure, unit-testable `UnifiedControllerRouter` implementing the decision tree from `01-architecture-and-contracts.md §3.3`: MJ `ContextTool` -> Browser DOM/ARIA (`LocalBrowserChannel` / `RemoteBrowser`) -> Desktop AX/Pixel (`ControlDesktop`) -> Opt-in Terminal. |
| **Modify** | `packages/AI/Agents/src/realtime/realtime-tool-broker.ts` & `packages/Angular/Generic/conversations/src/lib/services/realtime-desktop-control.service.ts` | Surface controller routing hints in session context notes so when `LocalBrowser` is connected alongside `ControlDesktop`, web-page requests route to DOM/ARIA automatically and fall back to Desktop only for native OS windows/dialogs (`G12`). |
| **Modify** | `packages/BrowserExtension/Host/sidepanel-app/sidepanel-root.component.ts` & `packages/BrowserExtension/Builder/src/ExtensionBrandBuilder.ts` | **Fix G13:** Replace hardcoded `'http://localhost:4201'` and `['4215', '4201', '4203']` probes (`sidepanel-root.component.ts:1989,2973,7624-7628`) and `4201..4299` arithmetic (`ExtensionBrandBuilder.ts:2140-2144`) with configured `BrandProfile.DefaultPortalUrl` -> `ManagedPolicy.LockedServerUrl` -> active host tab origin / `/auth/providers` discovery (with dev-only fallback read from build config, never hardcoded magic ports!). |
| **Modify** | `metadata/prompts/templates/realtime/co-agent-interactive-surface-framing.template.md` | Document controller precedence (MJ ContextTool -> LocalBrowser DOM/ARIA -> ControlDesktop OS). |

### Failing-First Vitest & Playwright Tests

- `packages/BrowserExtension/Core/src/__tests__/extension-action-controller.test.ts` — Proves `domVersion` increments on DOM mutation, stale `ObservationId` rejects click with `DOM_VERSION_DRIFT`, URL navigation invalidates exact-call approval, and post-action `FillInput` returns readback evidence.
- `packages/AI/Agents/src/__tests__/unified-controller-router.test.ts` — Covers all routing combinations (MJ app action vs. web page w/ extension vs. web page without extension vs. native OS app vs. opt-in terminal).
- `packages/BrowserExtension/Builder/src/__tests__/sidepanel-playwright.test.ts` — Add dynamic-origin test on ephemeral random port proving zero `localhost:4201` probe requests (`G13`).
- Full **Suite A (`A1`–`A8`)** headless Playwright tests (see [`03-live-playwright-and-e2e-test-plan.md`](03-live-playwright-and-e2e-test-plan.md)).

### Changeset & Gates
- **Changeset:** **`minor`** (touches `metadata/prompts/`) listing `@memberjunction/core`, `@memberjunction/computer-use`, `@memberjunction/browser-extension-core`, `@memberjunction/browser-extension-host`, `@memberjunction/browser-extension-builder`, `@memberjunction/ai-agents`, `@memberjunction/ng-conversations`.
- **Checks:** Build & test all modified packages + `check:ui` + `check:guards` + `check:standards` + Suite A + Suite B (live Playwright).

---

## Phase 3 — Exact-Call Approvals (`Guided Click`), Overlay & Multi-Monitor Hardening

**Goal:** Close defects **G8, G9, G10** and make Electron desktop control feel crisp, trustworthy, and rock-solid across multi-monitor setups.

### Exact Files to Create / Modify

| Action | Path | Summary |
| --- | --- | --- |
| **Create** | `packages/DesktopApp/renderer-app/app/desktop-control-action-approval.component.ts` | Compact always-on-top `Guided Click` (`ActWithApproval`) confirmation popover showing controller badge, exact action summary (redacted), target app/window, Approve Once / Deny / Stop buttons, auto-closing if the `ObservationStamp` drifts before approval (`G8`). |
| **Modify** | `packages/DesktopApp/renderer-app/app/desktop-control-border-overlay.component.ts` | Add optional transient target reticle highlight (`TargetHighlightRect`) rendered inside the click-through overlay during `ActWithApproval` preview so the user sees **exactly** where the click will land before pressing Approve. Ensure all colors strictly use `--mj-*` design tokens (`check:ui`). |
| **Modify** | `packages/DesktopApp/src/control/desktop-control-host-manager.ts` | **Fix G8:** Wire `ExactCallApprovalStore` into `ExecuteAction()` when `EffectiveLevel === 'ActWithApproval'`; emit `OnActionApprovalRequested` and wait with bounded timeout (`30_000 ms`, fail-closed Deny on timeout or drift). **Fix G9:** In `SetScreenShareActive(false)`, immediately revoke any active/paused lease (`reason: 'screen-share-stopped'`) and synchronously destroy both `borderWindow` and `hudWindow`! Register Electron `screen.on('display-metrics-changed' | 'display-added' | 'display-removed')` listeners to bump `displayLayoutEpoch` and re-clamp/tear down overlays. Use `'screen-saver'` / `'status'` window level on macOS border overlay so it stays visible without stealing focus. |
| **Modify** | `packages/DesktopApp/src/main/ipc-router.ts` & `packages/DesktopApp/src/renderer/screen-picker.js` & `screen-picker.html` | **Fix G10:** Pass active `SessionId` and `RequesterName` into `GrantQuickControlFromPicker(...)`. Disable (and explain) the `#allow-control` checkbox whenever the user selects a `window:*` source instead of a `screen:*` source (`D5`). |
| **Modify** | `packages/Angular/Generic/conversations/src/lib/services/realtime-desktop-control.service.ts` | Update `TOOL_DESCRIPTION` (line 80) to remove `"ActWithApproval has no per-click prompt"`, allow `ActWithApproval` in `request_control`, and ensure stopping screen share mid-call revokes active control cleanly (`G9`). |
| **Modify** | `packages/DesktopApp/src/preload/desktop-preload-bridge.ts` & `src/main/ipc-router.ts` | Add `ControlActionApprovalRequested` event and `ControlRespondActionApproval` invoke channel (authorized strictly to main/approval window sender). |

### Failing-First Vitest & Playwright Tests

- `packages/DesktopApp/src/__tests__/desktop-control-host-manager.test.ts` — Add tests proving:
  1. `SetScreenShareActive(false)` while lease is `'active'` revokes lease with `'screen-share-stopped'` and destroys BOTH `BorderWindow` and `HudWindow` (`G9`).
  2. `ActWithApproval` blocks until user responds with matching `ExactCallApprovalToken`, and auto-denies if `ActiveWindow` changes before user clicks Approve (`G8`).
  3. `display-metrics-changed` bumps `DisplayLayoutEpoch` and rejects in-flight clicks stamped against the old display layout.
- `packages/DesktopApp/src/__tests__/desktop-standalone-screen-picker.test.ts` — Proves selecting a `window:*` card disables `#allow-control`, while selecting a `screen:*` card binds real `SessionId` + `RequesterName` (`G10`).
- Full **Suite C (`C1`–`C6`)** live macOS Electron verification (see [`03-live-playwright-and-e2e-test-plan.md`](03-live-playwright-and-e2e-test-plan.md)).

### Changeset & Gates
- **Changeset:** `patch` listing `@memberjunction/ai-control-security-core`, `@memberjunction/desktop-app`, `@memberjunction/ng-conversations`.
- **Checks:** Build & test all modified packages + `npm run check:ui` (new Angular component CSS tokens & buttons!) + `npm run check:guards` + `npm run check:standards` + Suite C.

---

## Phase 4 — Optional Guarded Terminal / OS Helper Controller (Strictly Opt-In)

**Goal:** Complete NOCA's 3-controller architecture with a **default-OFF, MDM-gated, zero-shell-interpolation** Terminal/OS Helper controller for deterministic OS queries (eliminating slow screenshot loops for trivial facts like "is App X running?", "which displays are attached?", or "does file Y exist?").

### Exact Files to Create / Modify

| Action | Path | Summary |
| --- | --- | --- |
| **Create** | `packages/DesktopApp/src/control/guarded-terminal-controller.ts` | Implements `IActionController` (`Kind: 'terminal'`) using `DesktopControlCommandRunner` (`execFile`, ZERO shell interpolation!). Allowlisted read-only verbs only in v1: `list_displays`, `list_running_apps`, `is_app_running`, `stat_user_path` (confined to user-approved path roots, never `~/.ssh`, Keychain, `.env`, or credential stores!). |
| **Modify** | `packages/AI/ControlSecurityCore/src/cascade/ControlPolicyCascade.ts` | Enforce `EnterpriseManagedPolicy.AllowTerminalControl === true` (default `false` — fail-closed!). Require separate explicit user opt-in consent before any terminal verb executes. |
| **Modify** | `packages/DesktopApp/src/main/electron-main.ts` & `ipc-router.ts` | Register `GuardedTerminalActionController` only when brand config + MDM policy + user toggle all enable it; log every invocation in `traj.jsonl` + `ControlAuditLogEntry` with strict stdout/stderr redaction. |
| **Modify** | `metadata/prompts/templates/realtime/desktop-control-session-note.template.md` | Document optional read-only OS helper capability only when advertised in session capabilities. |

### Failing-First Vitest Tests
- `packages/DesktopApp/src/__tests__/guarded-terminal-controller.test.ts` — Proves default-OFF fail-closed, rejects arbitrary commands/shell metacharacters, blocks sensitive paths (`~/.ssh`, `.env`, `/etc/passwd`, Keychain), redacts secret patterns in output, and requires `ExactCallApprovalToken` for any non-read-only verb.

### Changeset & Gates
- **Changeset:** **`minor`** (touches `metadata/prompts/`) listing `@memberjunction/core`, `@memberjunction/ai-control-security-core`, `@memberjunction/desktop-app`.
- **Checks:** Build & test all modified packages + `check:guards` + `check:standards` + `check:changeset`.

---

## Builder Agent Per-Phase Verification Checklist

Before opening any implementation PR for Phases 0–4, the builder agent MUST execute and report pass/fail/skip counts for:

1. **Unit tests:** `cd packages/<ModifiedPkg> && pnpm run build && pnpm test` for every modified package.
2. **Repo-wide gates:**
   - `npm run check:guards`
   - `npm run check:standards`
   - `npm run check:isomorphic-imports`
   - `npm run check:browser-manifest`
   - `npm run check:ui` _(whenever `.css`/`.scss`/Angular templates change)_
   - `npm run check:changeset`
3. **Integration tests (per `AGENTS.md` Definition of Done):**
   - `pnpm run test:integration` (Deterministic `$0` suite)
   - `MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"` (Live model suite with MJAPI running)
4. **Playwright & Electron Suites:** Execute the applicable suites from [`03-live-playwright-and-e2e-test-plan.md`](03-live-playwright-and-e2e-test-plan.md) and attach the generated `traj.jsonl` summary + KPI table to the PR description.
