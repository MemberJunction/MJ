# Realtime Computer Use v2 — Weaving NVIDIA NOCA Controls with `@memberjunction/computer-use`

**Status:** Draft Plan (Ready for Architecture Sign-Off & Builder Handoff)  
**Target Branch:** `next`  
**Scope:** `@memberjunction/computer-use`, `@memberjunction/computer-use-engine`, `@memberjunction/ai-control-security-core`, `@memberjunction/desktop-app`, `@memberjunction/browser-extension-core`, `@memberjunction/browser-extension-host`, `@memberjunction/browser-extension-builder`, `@memberjunction/ai-agents`, `@memberjunction/ng-conversations`, and `metadata/prompts/`

---

## Document Index

| Doc | Purpose | Audience |
| --- | --- | --- |
| [`README.md`](README.md) _(this file)_ | Executive summary, verified `ComputerUse` reuse audit, 1-to-1 defect-to-code gap matrix, target architecture overview, roadmap summary, and open decisions (`D1`–`D6`). | Maintainers, reviewers, builder leads |
| [`01-architecture-and-contracts.md`](01-architecture-and-contracts.md) | Package layering, browser-bundle safety split, TypeScript contracts for all 5 NOCA controls + 3-controller unified surface + `traj.jsonl` trajectory schema, multi-monitor coordinate math, and prompt metadata layout. | Builder agents & code reviewers |
| [`02-phased-implementation-roadmap.md`](02-phased-implementation-roadmap.md) | Dependency-ordered PR-sized Phases 0–4 with exact files to create/modify, defect IDs closed, failing-first Vitest specs, changeset rules, and per-phase exit gates. | Builder agents |
| [`03-live-playwright-and-e2e-test-plan.md`](03-live-playwright-and-e2e-test-plan.md) | Executable live Playwright & Electron verification plan: Suite A (`$0` deterministic headless PW fixture), Suite B (live LLM + Realtime + BrowserExtension matrix), Suite C (macOS 3-monitor Electron verification), and before/after KPI rubric. | Builder & QA agents |

---

## 1. Executive Summary

MemberJunction recently shipped opt-in OS desktop control inside realtime voice sessions (`ControlDesktop`, PRs `#7937` and `#7956`) alongside the Manifest V3 Browser Extension (`LocalBrowserChannel`, PR `#7949`). Live testing of Realtime Desktop Control exposed systemic reliability and UX weaknesses: clicks landing on the wrong monitor in 3-monitor setups, stale coordinates hitting moved windows or hiding all windows on empty wallpaper, the planner claiming `"done"` when the UI never changed, unimplemented per-click approvals (`ActWithApproval`), and border overlays lingering after screen share stopped.

Inspired by **[NVIDIA NOCA (NVIDIA-Labs Open Computer Agent)](https://github.com/NVIDIA/NOCA)**, whose core doctrine is **"models only propose plans, actions, and completion claims; deterministic controls outside the model enforce observation freshness, execution authority, reconciliation, and evidence-gated completion"**, this plan converges MemberJunction's three fragmented computer-use stacks onto one upskilled `@memberjunction/computer-use` core with deterministic NOCA guardrails and an executable live Playwright + Electron test plan.

---

## 2. Brutally Honest Audit: Did `ControlDesktop` Use `packages/AI/ComputerUse`?

**Short answer: No.**

Verified directly on `origin/next`:

1. **Zero dependency in `ControlDesktop`:** `packages/Angular/Generic/conversations/package.json` does **not** depend on `@memberjunction/computer-use` or `@memberjunction/computer-use-engine`. Neither `packages/Angular/Generic/conversations/src/lib/services/desktop-control-goal-runner.ts` (747 lines) nor `packages/Angular/Generic/conversations/src/lib/services/realtime-desktop-control.service.ts` (741 lines) imports a single symbol from `packages/AI/ComputerUse`.
2. **Existing desktop adapter was built — and left dead-wired:**
   - `@memberjunction/computer-use` **already defines** `IDesktopControlBackend` (`packages/AI/ComputerUse/src/desktop/DesktopControlBackend.ts:33`) and `DesktopControlBrowserAdapter` (`packages/AI/ComputerUse/src/desktop/DesktopControlBrowserAdapter.ts:30`).
   - `@memberjunction/desktop-app` **already depends** on `@memberjunction/computer-use` (`packages/DesktopApp/package.json:65`), implements `DesktopHostControlBackend` (`packages/DesktopApp/src/control/desktop-host-control-backend.ts:33`), and instantiates it in `packages/DesktopApp/src/main/electron-main.ts:1769`.
   - **Yet nothing in production ever calls `controlBackend` or instantiates `DesktopControlBrowserAdapter`** — `DesktopControlBrowserAdapter` is only instantiated in unit tests (`packages/AI/ComputerUse/src/__tests__/DesktopControlBrowserAdapter.test.ts:45` and `packages/DesktopApp/src/__tests__/desktop-control-host-manager.test.ts:634`).
3. **Why PR `#7937` bypassed `ComputerUseEngine`:** The root barrel of `@memberjunction/computer-use` (`packages/AI/ComputerUse/src/index.ts`) pulls in Node-only modules (`pngjs` in `src/utils/perceptual-hash.ts:20`, `node:fs/promises` + `node:path` in `src/browser/HeadlessBrowserEngine.ts:27-28`, and Playwright adapters). Because `@memberjunction/ng-conversations` ships inside browser bundles (which forbid server/Node dependencies), PR `#7937` hand-rolled an Angular-side vision loop (`RunDesktopControlGoal`) calling `RunAIPrompt` directly instead of running the engine inside Electron's Node main process (or MJServer) over typed contracts.
4. **Meanwhile, MJ already has two other computer-use stacks:**
   - **Server/CDP Remote Browser (`@memberjunction/remote-browser-cdp` + `packages/MJServer/src/agentSessions/remoteBrowserGoalEngine.ts`):** Subclasses `MJComputerUseEngine` (`MJProgressComputerUseEngine`) over `ComputerUseEngine` (3,774 lines), getting `HybridJudge`, `HeuristicJudge`, `LLMJudge`, 64-bit `dHash` perceptual hashing, loop/cycle detection (`step-control.ts`), goal postconditions (`verdict.ts`), and `AIPromptRunner` + `AgentRunStepTracker` observability.
   - **Local Browser Extension (`@memberjunction/browser-extension-core` + `Host`):** Imports `@memberjunction/computer-use/browser-probe` (`INTERACTIVITYPROBE`, `ProbeDomInteractiveElements`, `ReresolveTarget`, `ShouldAcceptHeal`) and implements a rich Channels v2 `LocalBrowserChannel` with `ContentScriptBrowserAdapter` (Mode 1), `ChromeDebuggerBrowserAdapter` (Mode 2), `ExtensionBrowserAdapter` (Mode 3 `'auto'`), `PreActSupervisorHook`, `SensitivePageGuard`, and `ExecutionGuard` (`ExpectedTabId`, `ExpectedUrl`) — yet is completely disconnected from `ControlDesktop` and `ComputerUseEngine`.

### What `@memberjunction/computer-use` Already Solves vs. What Is Missing Everywhere

| Capability | `@memberjunction/computer-use` + `MJComputerUse` | `BrowserExtension` (`LocalBrowserChannel`) | `ControlDesktop` (PR `#7937`/`#7956`) | NOCA Target |
| --- | --- | --- | --- | --- |
| Vision-to-action engine & response parser | Yes (`ComputerUseEngine.ts`, `ResponseParser.ts`) | No goal loop (single verbs) | Re-implemented ad hoc (`desktop-control-goal-runner.ts`) | Unified in `ComputerUseEngine` |
| Perceptual frame diff (`dHash` / Hamming distance) | Yes (`utils/perceptual-hash.ts`) | No | **Missing** | Shared frame digest + delta evidence |
| Independent completion Judge / Assessor | Yes (`HybridJudge`, `HeuristicJudge`, `LLMJudge`, `verdict.ts`) | No | **Missing** (trusts planner `"done"` + regex shortcut!) | Mandatory evidence-gated Assessor |
| Loop / cycle / stagnation detection | Yes (`step-control.ts`, `HeuristicJudge.ts`) | No | Crude exact-string repeat counter only | Shared perceptual + URL/window loop detector |
| DOM / ARIA element grounding | Yes (`browser-probe/index.ts`) | Yes (reuses `browser-probe`) | **Missing** (never sends AX tree to planner) | DOM/ARIA first, OS AX tree w/ bounds second |
| **Observation-bound actions (`ObservationStamp`)** | **Missing** | Partial (`ExpectedTabId`, `ExpectedUrl`; no `domVersion`/stamp) | **Missing** (unsynced `snapshot` + `getActiveWindowInfo`) | **New shared NOCA control** |
| **Reconciliation over blind replay** | Replay for scripted tests only; no live ambiguous-effect reconciler | **Missing** | **Missing** (450ms sleep + retry loop) | **New shared NOCA control** |
| **Exact-call approvals (`Guided Click`)** | **Missing** | `PreActSupervisorHook` (no cryptographic digest binding) | **Unimplemented** (`realtime-desktop-control.service.ts:80`) | **New shared NOCA control** |
| **Structured `traj.jsonl` + redacted audit** | `ComputerUseTrace` (test replay format, not JSONL event stream) | Audit events partial | `string[]` trace; **leaks raw `type_text`!** | **New shared NOCA control** |
| **Unified 3-controller routing** | Browser + unused desktop adapter | Browser only | Desktop pixels only | Browser -> Desktop AX/Pixel -> Opt-in Terminal |

---

## 3. Verified Current-State Defect Matrix (1-to-1 Code Proof)

Every symptom observed during live Realtime Desktop Control testing maps directly to verified lines on `origin/next`:

| ID | Observed Symptom | Verified Root Cause (`file:line`) | Severity | Target Phase |
| --- | --- | --- | --- | --- |
| **G1** | **3-monitor target mismatch** (clicks land on wrong monitor) | `desktop-control-host-manager.ts:815-819` calls `CaptureScreenSnapshot()` with **no display ID/bounds**. `macos-input-backend.ts:144` runs `screencapture -x -t png tmpPath` (always captures **Display 1 / primary**). `windows-input-backend.ts:584` hardcodes `PrimaryScreen.Bounds`. `linux-input-backend.ts:180` captures the entire virtual root. Meanwhile `desktop-control-goal-runner.ts:228-235,444-453` maps Monitor-1 image coordinates onto `SharedDisplayBounds` (Monitor 2/3)! | **P0** | Phase 1 |
| **G2** | **Sensitive-App hit-test checks wrong monitor** | `desktop-control-host-manager.ts:747-768` calls `extractRequestTargetPoints(request)` **before** `resolveTargetPoint()` adds `sharedDisplayBounds.X/Y`, so `GetTargetAtPoint(pt.X, pt.Y)` probes raw display-local coords on Monitor 1 instead of global coords on the shared monitor! | **P0 (Security)** | Phase 1 |
| **G3** | **False `"done"` claims when UI did not change** | `desktop-control-goal-runner.ts:278-289` accepts planner `{ action: "done" }` with zero verification. Worse, **lines 328-339** (`summaryIndicatesCompletion`) short-circuit to `Success: true` **before executing the planned action** if `summary` matches `/task is complete|goal is complete/i`! | **P0** | Phase 1 |
| **G4** | **Stale coordinates / TOCTOU race conditions** | `desktop-control-goal-runner.ts:210-226,353` takes `snapshot` and `getActiveWindowInfo` as separate unstamped calls, waits 1–4s for LLM inference, and dispatches coordinates without verifying active app, window bounds, display ID, or frame freshness. | **P0** | Phase 1 |
| **G5** | **Window-hiding loops on macOS** | `desktop-control-goal-runner.ts:391-405` blocks `F11`/`Cmd+H/M/W`, but clicking empty desktop wallpaper (when `GetTargetAtPoint` returns `null` or Finder desktop) still triggers macOS "Click wallpaper to reveal desktop" and hides all windows. | **P1** | Phase 1 & 3 |
| **G6** | **No OS Accessibility Tree grounding in planner** | `desktop-control-goal-runner.ts` never calls `getAccessibilityTree`. Even if called, `macos-input-backend.ts:432-461` (`MACOS_AX_TREE_JXA`) omits `Bounds` on every node (despite `DesktopAccessibilityNode.Bounds` existing in contracts). | **P1** | Phase 1 |
| **G7** | **Typed text leaked into logs and voice tool trace** | `desktop-control-goal-runner.ts:436` formats `type_text(${JSON.stringify((action.text ?? '').slice(0, 40))})`, printing plaintext via `console.warn` (line 356) and returning it in `Steps` to the realtime voice model — violating ADR-6 & NOCA redaction rules. | **P0 (Privacy)** | Phase 0 & 1 |
| **G8** | **Per-click `Guided Click` (`ActWithApproval`) unimplemented** | `desktop-control-consent-modal.component.ts:40-43` and `electron-main.ts:1840` expose `ActWithApproval`, yet `realtime-desktop-control.service.ts:80` admits `"ActWithApproval has no per-click prompt"`. `ControlLeaseManager.EvaluateAction` (`ControlLeaseManager.ts:348`) only takes a bare boolean `ApprovedByUser`. | **P1** | Phase 3 |
| **G9** | **Stuck red border overlay & HUD on screen-share stop** | `desktop-control-host-manager.ts:265-272` (`SetScreenShareActive(false)`) clears `sharedDisplayBounds` without revoking/pausing `activeLease`; `computeOverlayState()` (line 876) still returns `'controlling'`. `realtime-desktop-control.service.ts:389-401` toggles `SetScreenShareState(false)` mid-call without stopping the lease, stranding the red border and HUD. | **P1** | Phase 3 |
| **G10** | **Picker quick-control bugs (window share + generic HUD actor)** | `ipc-router.ts:656-659` calls `GrantQuickControlFromPicker()` with no `SessionId`/`RequesterName` (HUD always shows `"Assistant"`), and allows quick control even when the user picked a single `window:*` source (`electron-main.ts:1801` sets `sharedDisplayBounds = null`). | **P1** | Phase 3 |
| **G11** | **`DesktopHostControlBackend` hardcodes primary display & sits unused** | `desktop-host-control-backend.ts:49` uses `GetPrimaryDisplay().Bounds` instead of shared display bounds, and `electron-main.ts:1769` instantiates it without ever connecting `DesktopControlBrowserAdapter` or `ComputerUseEngine`. | **P1** | Phase 1 |
| **G12** | **No Browser-vs-Desktop routing convergence** | Realtime sessions inside DesktopApp/Explorer have no unified router preferring DOM/ARIA `BrowserExtension` (`LocalBrowserChannel`) over OS pixel clicks (`ControlDesktop`) when the target is a web page. | **P1** | Phase 2 |
| **G13** | **Hardcoded localhost ports (`4201`/`4215`/`4203`) in BrowserExtension** | `packages/BrowserExtension/Host/sidepanel-app/sidepanel-root.component.ts:1989,2973,7624-7628` hardcodes `'http://localhost:4201'` and probes `4215/4201/4203`; `ExtensionBrandBuilder.ts:2140-2144` hardcodes port arithmetic `4201..4299 -> port-100`. | **P2** | Phase 2 |

---

## 4. Target Architecture Overview

```mermaid
flowchart TD
    Voice["Realtime Co-Agent (Voice / Text)"]
    Router["UnifiedControllerRouter (packages/AI/Agents + ng-conversations)"]
    AppTools["MJ ContextTool (In-App Semantic Actions)"]
    CUE["Upskilled ComputerUseEngine + MJComputerUseEngine"]
    Ledger["ActionLifecycle + Reconciliation Ledger"]
    Assessor["EvidenceGatedAssessor (HybridJudge + dHash + DOM/AX Assertions)"]
    Traj["TrajectoryRecorder (traj.jsonl + Redacted PNGs + Audit IDs)"]
    SecCore["ControlSecurityCore (Leases, ExactCallApprovalToken, SensitiveTargetGuard)"]

    BrowserCtrl["1. Browser DOM/ARIA Controller (BrowserExtension MV3 + Playwright)"]
    DesktopCtrl["2. Desktop OS Controller (Electron Main: Display-Scoped Capture + AX + CGEvent/SendInput)"]
    TermCtrl["3. Guarded Terminal Controller (Phase 4: Strictly Opt-In, Allowlisted)"]

    Voice -->|"Structured goal / tool call"| Router
    Router -->|"Preferred for MJ UI"| AppTools
    Router -->|"Goal / action routed by target surface"| CUE
    CUE <--> Ledger
    CUE <--> SecCore
    CUE -->|"Post-action verify before Done"| Assessor
    CUE -->|"Append-only redacted events"| Traj
    Assessor -->|"CompletionEvidence"| Voice

    CUE -->|"Web tab / DOM target"| BrowserCtrl
    CUE -->|"Native OS app / visual fallback"| DesktopCtrl
    CUE -.->|"Opt-in allowlisted OS probes (Phase 4)"| TermCtrl

    BrowserCtrl -->|"ObservationStamp (tabId, url, domVersion)"| CUE
    DesktopCtrl -->|"ObservationStamp (displayId, scaleFactor, windowBoundsHash, frameHash)"| CUE
```

### Package Ownership & Clean Layering (Zero Duplication)

| Layer | Package | Responsibility | Browser-Safe? |
| --- | --- | --- | --- |
| **L0 Security** | `@memberjunction/ai-control-security-core` | `ControlLeaseManager`, `SupportPermissionLadder`, `ControlPolicyCascade`, `SensitiveTargetGuard`, **NEW** `ExactCallApprovalToken` digest verification, canonical secret redactor. | Yes |
| **L1 Core Contracts** | `@memberjunction/computer-use/contracts` _(new subpath)_ + `/browser-probe` | **NEW** pure TypeScript contracts: `ObservationStamp`, `IActionController`, `ActionLifecycleState`, `ReconciliationDecision`, `CompletionEvidence`, `TrajectoryEvent` (`traj.jsonl` types), `CoordinateTransform` math. Zero Node/Playwright imports! | **Yes** |
| **L1 Engine (Node)** | `@memberjunction/computer-use` | `ComputerUseEngine` upgraded to drive any `IActionController` (wrapping `BaseBrowserAdapter` + `DesktopControlBrowserAdapter`), `ObservationPreflightValidator`, `ActionReconciler`, `EvidenceGatedAssessor` (extending `HybridJudge` + `perceptual-hash`), `JsonlTrajectoryRecorder`. Keeps Layer 1 MJ-independent! | No (Node / Electron Main) |
| **L2 MJ Engine** | `@memberjunction/computer-use-engine` | `MJComputerUseEngine` wired to metadata prompts (`Computer Use - Controller`, `Computer Use - Judge`, `Desktop Control - Vision Planner`, `Desktop Control - Evidence Assessor`), `AIPromptRunner`, `MJAIPromptRunMediaEntity`, and `AgentRunStepTracker`. | No (Node / MJServer / Electron Main) |
| **Browser Controller** | `@memberjunction/browser-extension-core` + `Host` | Implements `IActionController` (`'browser'`) over `ExtensionBrowserAdapter` (`content-script` + `debugger-cdp` + `'auto'`), emits `ObservationStamp` with monotonic `domVersion`, enforces exact-call approvals & dynamic origin discovery. | Yes (MV3) |
| **Desktop Controller** | `@memberjunction/desktop-app` | Fixes display-scoped capture (macOS/Win/Linux), translates coords before Sensitive-App hit-testing, adds AX node bounds + wallpaper guard, hosts `DesktopControlBrowserAdapter` + `ComputerUseEngine` goal execution in Electron main, adds `Guided Click` approval popover, fixes overlay/picker lifecycle. | Electron Main + Renderer |
| **Realtime Layer** | `@memberjunction/ai-agents` + `@memberjunction/ng-conversations` | `UnifiedControllerRouter` selects MJ `ContextTool` -> Browser DOM/ARIA -> Desktop AX/Pixel -> (opt-in) Terminal; `RealtimeDesktopControlService` becomes a thin IPC client to Electron main's `ComputerUseEngine` (deleting the 747-line duplicate Angular loop!) and returns `CompletionEvidence` verbatim to the voice model. | Yes (`ng-conversations`) / Node (`ai-agents`) |

---

## 5. Phased Roadmap Summary

See [`02-phased-implementation-roadmap.md`](02-phased-implementation-roadmap.md) for exact files, unit tests, and acceptance criteria.

| Phase | PR Slice | Primary Packages | Changeset | Key Deliverables |
| --- | --- | --- | --- | --- |
| **Phase 0** | Shared Contracts, Browser-Safe Subpath & `traj.jsonl` Recorder | `ComputerUse`, `ControlSecurityCore` | `patch` | Export `@memberjunction/computer-use/contracts`; `ObservationStamp`, `IActionController`, `ActionLifecycle`, `ExactCallApprovalToken`, `JsonlTrajectoryRecorder` + secret redaction + Vitest suite. |
| **Phase 1** | Observation-Bound Desktop Control, Multi-Monitor Fix & Evidence-Gated Assessor | `ComputerUse`, `MJComputerUse`, `DesktopApp`, `ng-conversations`, `metadata/prompts` | `minor` _(touches `metadata/`)_ | Fix G1/G2/G3/G4/G5/G6/G7/G11; display-scoped capture on macOS/Win/Linux; wire `DesktopHostControlBackend` + `ComputerUseEngine` in Electron main; retire ad-hoc Angular loop; independent `EvidenceGatedAssessor` + metadata prompts. |
| **Phase 2** | Browser DOM/ARIA Convergence & Unified Realtime Controller Router | `BrowserExtension/*`, `ComputerUse`, `AI/Agents`, `ng-conversations`, `metadata/prompts` | `minor` _(touches `metadata/`)_ | Adapt `ExtensionBrowserAdapter` / `LocalBrowserChannel` to `IActionController`; add `domVersion` stamping; build `UnifiedControllerRouter` (prefer Browser DOM/ARIA over OS pixels); fix G12/G13 (remove hardcoded `4201` probes). |
| **Phase 3** | Exact-Call Approvals (`Guided Click`), Overlay Hardening & Electron UX Polish | `ControlSecurityCore`, `DesktopApp`, `ng-conversations` | `patch` | Real per-action `Guided Click` approval popover bound to observation/action digest (G8); auto-revoke/clear overlay on screen-share stop (G9); fix picker quick-control session metadata + window-share guard (G10); display-change listeners & wallpaper guard. |
| **Phase 4** | Guarded Terminal / OS Helper Controller _(Strictly Opt-In)_ | `ComputerUse`, `ControlSecurityCore`, `DesktopApp`, `metadata/prompts` | `minor` _(touches `metadata/`)_ | Default-OFF, MDM-gated `TerminalController` with strict read-only/allowlisted `execFile` verbs, zero shell interpolation, mandatory exact-call approval, secret-redacted stdout/stderr. |

---

## 6. Open Decisions & Trade-Offs (Sign-Off Before Builder Starts)

| ID | Decision | Options | Recommendation | Impact |
| --- | --- | --- | --- | --- |
| **D1** | **Where should the Desktop `ComputerUseEngine` step loop execute?** | **(A)** Electron main process (calls MJAPI `RunAIPrompt` over authenticated HTTPS/GraphQL for planner & assessor LLM calls, while keeping screenshots, `dHash`, `ObservationStamp`, `traj.jsonl`, and native input entirely local in Node).<br>**(B)** MJServer (streams screenshots from Electron to MJServer and executes `MJComputerUseEngine` server-side). | **Option A (Electron Main + MJAPI `RunAIPrompt`)**. Keeps raw desktop PNGs off MJServer unless media persistence is explicitly opted-in, keeps `ObservationStamp` + `dHash` latency under 50ms locally, eliminates Angular renderer bundling constraints, and still routes all LLM calls + billing + prompt metadata through MJAPI `RunAIPrompt`. | Phase 1 |
| **D2** | **Should `traj.jsonl` persist full PNG frames by default on disk?** | **(A)** Always write downscaled PNG frames + `traj.jsonl` under `app.getPath('userData')/computer-use-trajectories/` with 7-day / 250 MB ring-buffer eviction.<br>**(B)** Write `traj.jsonl` metadata + perceptual hashes always; save PNG frames only when `RunPrivacyMode !== 'EphemeralPayload'` or `MJ_CU_SAVE_FRAMES=1` (or on failure). | **Option B (Metadata + hashes always; PNGs opt-in / on-failure / dev mode)**. Matches `ExtensionRunPrivacyMode` and NOCA's sensitivity guidance while giving full visual forensics during testing and triage. | Phase 0 |
| **D3** | **Evidence-Gated Assessor cost/latency budget during live voice calls** | **(A)** Run `LLMJudge` after every single step.<br>**(B)** Run deterministic checks (`dHash` delta + AX/DOM postconditions + `HeuristicJudge`) on every step (`$0`, `<30ms`), and invoke the vision `Assessor` LLM **only** when the planner proposes `done`, `needs_user`, or when stagnation/ambiguity triggers. | **Option B (Deterministic per-step + Vision Assessor on completion/ambiguity)**. Keeps per-step voice turnaround fast (~1–2s) and caps LLM overhead to 1 extra verification call per goal while guaranteeing zero unverified `"done"` claims. | Phase 1 |
| **D4** | **Default behavior when user stops Screen Sharing while a Desktop Control lease is active** | **(A)** Automatically revoke the active lease (`reason: 'screen-share-stopped'`) and tear down both border and HUD immediately.<br>**(B)** Pause the lease (amber border) until share resumes. | **Option A (Auto-revoke immediately)**. Stopping screen share is an explicit user privacy signal; keeping any floating overlay or latent lease alive violates least-surprise and caused G9. | Phase 3 |
| **D5** | **Window-only share (`window:*`) + Desktop Control** | **(A)** Disable the `"Allow desktop control"` checkbox in the screen picker whenever a `window:*` source is selected (until per-window coordinate clamping is supported), allowing quick control only for `screen:*` sources.<br>**(B)** Support window-scoped capture + bounds tracking via `CGWindowID` / `HWND` in Phase 1. | **Option A in Phase 1** (fail-closed safety on window shares), with optional **Option B** follow-up in Phase 3 once `ObservationStamp.WindowId` is live. | Phase 1 / 3 |
| **D6** | **Phase 4 Guarded Terminal Controller scope** | **(A)** Defer indefinitely; keep only Browser + Desktop controllers.<br>**(B)** Ship strictly opt-in, MDM-controlled, allowlisted read-only OS inspection helpers first (display enumeration, app-running check, file-exists/stat) before ever allowing mutating commands. | **Option B (Strictly opt-in read-only allowlist first, behind explicit MDM + user consent flag)**. Delivers NOCA's 3-controller speed/determinism without opening an arbitrary shell attack surface. | Phase 4 |
