# 01 — Architecture, Contracts & NOCA Control Specifications

This specification defines the exact TypeScript contracts, layering boundaries, coordinate math, state machines, and prompt metadata required to weave NVIDIA NOCA's five deterministic runtime controls and `traj.jsonl` observability into MemberJunction's existing `@memberjunction/computer-use`, `@memberjunction/ai-control-security-core`, `@memberjunction/desktop-app`, and `@memberjunction/browser-extension-*` packages.

All TypeScript interfaces follow MemberJunction standards (`.claude/rules/typescript-style.md`): **PascalCase** members, **no `any` / `as any`**, **no `.Get()` / `.Set()`**, **no unexplained static numeric literals**, and **strict browser-bundle isolation** (`check:browser-manifest`, `check:isomorphic-imports`).

---

## 1. Package Layering & Browser-Bundle Safety Split

### Why `@memberjunction/computer-use` Could Not Be Imported in Angular

Currently, `packages/AI/ComputerUse/package.json` exposes two entrypoints:
- `.` (`dist/index.js`) — pulls in `pngjs` (`src/utils/perceptual-hash.ts`), `node:fs/promises` + `node:path` (`src/browser/HeadlessBrowserEngine.ts`), and Playwright adapters (`PlaywrightBrowserAdapter.ts`).
- `./browser-probe` (`dist/browser-probe/index.js`) — already Playwright-free and Node-free, consumed directly by `@memberjunction/browser-extension-core`.

To share NOCA contracts across Angular (`@memberjunction/ng-conversations`), Browser Extension (`@memberjunction/browser-extension-core`), Electron Main (`@memberjunction/desktop-app`), and MJServer (`@memberjunction/computer-use-engine`) without violating `check:isomorphic-imports` or `check:browser-manifest`, we add a **third zero-Node subpath export**:

```json
{
  "exports": {
    ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
    "./browser-probe": { "types": "./dist/browser-probe/index.d.ts", "default": "./dist/browser-probe/index.js" },
    "./contracts": { "types": "./dist/contracts/index.d.ts", "default": "./dist/contracts/index.js" }
  }
}
```

| Module / Subpath | Allowed Imports | Consumed By |
| --- | --- | --- |
| `@memberjunction/ai-control-security-core` | Pure TS only (zero Node/DOM) | `ComputerUse`, `DesktopApp`, `BrowserExtension`, `ng-conversations`, `AI/Agents` |
| `@memberjunction/computer-use/contracts` | Pure TS + `@memberjunction/ai-control-security-core` | All packages (browser, MV3 extension, Electron renderer/main, MJServer) |
| `@memberjunction/computer-use/browser-probe` | Pure TS + DOM globals (inside serialized probe only) | `ComputerUse`, `BrowserExtension/Core` |
| `@memberjunction/computer-use` (root `.`) | Node (`node:crypto`, `node:fs/promises`), `pngjs`, optional `playwright` peer, `@memberjunction/ai` | `MJComputerUse`, `DesktopApp` (main process ONLY), `RemoteBrowser/Cdp`, `MJServer` |
| `@memberjunction/computer-use-engine` | `@memberjunction/computer-use`, `@memberjunction/ai-prompts`, `@memberjunction/aiengine`, `@memberjunction/actions` | `MJServer`, `TestingFramework/CLI` |

> **Hard Invariant:** Layer 1 (`@memberjunction/computer-use`) remains **100% independent of `MJCoreEntities`, `AIPromptRunner`, `Electron`, and `chrome.*`**. Every OS/browser host plugs in via DI interfaces (`IActionController`, `IDesktopControlBackend`, `IBrowserControlAdapter`).

---

## 2. Control 1 — Observation-Bound Actions (`ObservationStamp`)

In NOCA, a model never emits a free-floating coordinate click. Every action references the **exact `ObservationId`** on which the planner made its decision. Immediately before native/DOM dispatch, the controller validates live target state against the retained `ObservationStamp` and **fails closed** on drift.

### 2.1 Core Contract (`packages/AI/ComputerUse/src/contracts/observation.ts`)

```typescript
export type ControllerKind = 'browser' | 'desktop' | 'terminal';

export interface DisplayGeometry {
  /** Platform display identifier matching Electron Display.id (stringified). */
  readonly DisplayId: string;
  /** Monotonic OS display-configuration epoch (bumped on display-added/removed/metrics-changed). */
  readonly DisplayLayoutEpoch: number;
  /** Global virtual desktop origin X in logical DIP (can be negative on left/top monitors!). */
  readonly OriginX: number;
  /** Global virtual desktop origin Y in logical DIP. */
  readonly OriginY: number;
  /** Logical display width in DIP. */
  readonly WidthDip: number;
  /** Logical display height in DIP. */
  readonly HeightDip: number;
  /** Backing pixel density (e.g. 2.0 on macOS Retina, 1.25/1.5 on Windows HiDPI). */
  readonly ScaleFactor: number;
  /** Physical captured image width in pixels before any planner downscale. */
  readonly CapturePixelWidth: number;
  /** Physical captured image height in pixels before any planner downscale. */
  readonly CapturePixelHeight: number;
}

export interface WindowIdentity {
  readonly AppName: string;
  readonly BundleId?: string;
  readonly ProcessName?: string;
  readonly ProcessId?: number;
  readonly WindowId?: string;
  readonly WindowTitle: string;
  /** SHA-256 hex digest of canonical `{app, windowId, x, y, width, height}`. */
  readonly WindowBoundsHash: string;
}

export interface DomObservationMeta {
  readonly TabId: number;
  readonly NormalizedUrl: string;
  readonly Origin: string;
  /** Monotonic MutationObserver / navigation counter incremented in-page on structural DOM mutations. */
  readonly DomVersion: number;
  readonly ViewportWidth: number;
  readonly ViewportHeight: number;
  readonly ScrollX: number;
  readonly ScrollY: number;
  readonly InteractiveElementCount: number;
}

export interface ObservationStamp {
  /** Unique identifier generated by the controller (`obs-<epoch>-<seq>-<nonce>`). */
  readonly ObservationId: string;
  readonly Controller: ControllerKind;
  /** Monotonic mutation epoch maintained by the controller; increments on every mutating dispatch. */
  readonly ControllerEpoch: number;
  /** Epoch milliseconds (monotonic-backed) when the observation was captured. */
  readonly CapturedAtMs: number;
  /** Maximum age before the stamp expires fail-closed (default 15_000 ms for desktop, 20_000 ms for browser). */
  readonly TtlMs: number;
  /** 64-bit perceptual dHash (16 hex chars) of the captured frame, or empty when no screenshot was captured. */
  readonly FrameHash: string;
  /** SHA-256 digest of the canonical stamp fields used for exact-call approval binding. */
  readonly StampDigest: string;
  readonly Display?: DisplayGeometry;
  readonly ActiveWindow?: WindowIdentity;
  readonly Dom?: DomObservationMeta;
}

export type ObservationDriftCode =
  | 'STALE_OBSERVATION'
  | 'OBSERVATION_NOT_FOUND'
  | 'OBSERVATION_EXPIRED'
  | 'CONTROLLER_EPOCH_MISMATCH'
  | 'DISPLAY_LAYOUT_CHANGED'
  | 'WINDOW_FOCUS_DRIFT'
  | 'WINDOW_BOUNDS_DRIFT'
  | 'TAB_CHANGED'
  | 'URL_DRIFT'
  | 'DOM_VERSION_DRIFT'
  | 'FRAME_HASH_DRIFT'
  | 'WALLPAPER_HIT_BLOCKED';

export interface ObservationValidationResult {
  readonly Valid: boolean;
  readonly DriftCode?: ObservationDriftCode;
  readonly Reason?: string;
  /** Fresh lightweight metadata captured during preflight so the engine can re-observe cleanly. */
  readonly LiveWindowTitle?: string;
  readonly LiveUrl?: string;
  readonly LiveDomVersion?: number;
  readonly LiveFrameHashDistance?: number;
}
```

### 2.2 Preflight Validation Rules (Fail-Closed)

Before dispatching **any mutating action**:
1. **Retention lookup:** Look up `action.ObservationId` in the controller's bounded LRU store (capacity 16 stamps). Missing -> reject `OBSERVATION_NOT_FOUND`.
2. **TTL & epoch check:** `nowMs - stamp.CapturedAtMs > stamp.TtlMs` -> reject `OBSERVATION_EXPIRED`. `stamp.ControllerEpoch !== currentEpoch` (unless explicitly executing a pre-validated atomic batch against the same base stamp) -> reject `CONTROLLER_EPOCH_MISMATCH`.
3. **Desktop preflight checks:**
   - `currentDisplayLayoutEpoch !== stamp.Display.DisplayLayoutEpoch` -> reject `DISPLAY_LAYOUT_CHANGED`.
   - Re-query live foreground window (or hit-tested window at translated global point):
     - If pointer action hits bare desktop wallpaper / Finder desktop with no target window (when the planner was targeting an app window!) -> reject `WALLPAPER_HIT_BLOCKED` (eliminates macOS "Click wallpaper to reveal desktop" loops!).
     - If `liveWindow.BundleId !== stamp.ActiveWindow.BundleId` or `liveWindow.WindowBoundsHash !== stamp.ActiveWindow.WindowBoundsHash` (tolerance: 4 DIP for minor scrollbar/shadow jitter) -> reject `WINDOW_FOCUS_DRIFT` / `WINDOW_BOUNDS_DRIFT`.
   - Optional fast-frame guard (for coordinate-only clicks without an AX node ref): if live `dHash` distance from `stamp.FrameHash` exceeds `MAX_PREFLIGHT_DHASH_DRIFT = 10` bits -> reject `FRAME_HASH_DRIFT`.
4. **Browser preflight checks:**
   - Verify active `tabId === stamp.Dom.TabId` -> else `TAB_CHANGED`.
   - Verify normalized live URL === `stamp.Dom.NormalizedUrl` -> else `URL_DRIFT`.
   - For element-index actions (`ClickElement`, `FillInput`): verify `liveDomVersion === stamp.Dom.DomVersion` OR re-verify target element's `{role, name, selector}` identity matches the indexed snapshot before clicking -> else `DOM_VERSION_DRIFT`.
5. **Engine response to any drift refusal:** Drift refusals occur **strictly before native dispatch** (zero side effect). The engine records a `preflight_rejected` event in `traj.jsonl`, does **not** count it as an uncertain mutation, captures a fresh `ObservationStamp`, and gives the planner one fresh observation (bounded by `MaxObservationRefreshesPerStep = 2`).

### 2.3 Exact Multi-Monitor Coordinate Mapping Math (Fixes `G1` & `G2`)

Let a user share display `D` with logical Electron bounds `(OriginX, OriginY, WidthDip, HeightDip)` and `ScaleFactor`.

1. **Display-Scoped Capture (MUST capture display `D` ONLY — never primary-only!):**
   - **macOS (`macos-input-backend.ts`):** Pass `-R ${OriginX},${OriginY},${WidthDip},${HeightDip}` to `screencapture -x -t png -R x,y,w,h <tmpPath>` (note: `screencapture -R` takes Quartz global logical DIP coordinates where primary display top-left is `(0,0)` — matching Electron `display.bounds` identically, including negative `OriginX`/`OriginY`!). Alternatively, resolve 1-based CG display index via `CGGetOnlineDisplayList` and verify captured PNG pixel size equals `(WidthDip * ScaleFactor, HeightDip * ScaleFactor)` within ±2 px.
   - **Windows (`windows-input-backend.ts`):** Pass explicit `(OriginX, OriginY, WidthDip, HeightDip)` converted to physical virtual-screen coordinates (DPI-aware process `SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)`) into `CopyFromScreen(srcX, srcY, 0, 0, size)` instead of `PrimaryScreen.Bounds`.
   - **Linux (`linux-input-backend.ts`):** Pass `-crop ${W}x${H}+${X}+${Y}` to `import -window root` (X11) or `-g "${X},${Y} ${W}x${H}"` to `grim` (Wayland).
2. **Normalized Planner Space (`0..1000`) -> Display-Local DIP -> Global Desktop DIP:**
   Given normalized planner coordinates `(nx, ny)` where `0 <= nx <= 1000` and `0 <= ny <= 1000`:
   - Clamp inputs: `cx = clamp(nx, 0, 1000)`, `cy = clamp(ny, 0, 1000)`.
   - Display-local logical DIP:
     - `localX = clamp(Math.round((cx / 1000) * (WidthDip - 1)), 0, WidthDip - 1)`
     - `localY = clamp(Math.round((cy / 1000) * (HeightDip - 1)), 0, HeightDip - 1)`
   - Global virtual desktop DIP (used by `CGEventPost`, Windows `SendInput` normalized virtual desktop, X11 `xdotool`, AND **Sensitive-App `GetTargetAtPoint`**!):
     - `globalX = OriginX + localX`
     - `globalY = OriginY + localY`
3. **Critical Security Ordering Fix (`G2`):**
   `DesktopControlHostManager.ExecuteAction` MUST call `resolveTargetPoint()` **before** `evaluateSensitiveGuardsForRequest()` so `GetTargetAtPoint(globalX, globalY)` and `pointInsideBounds(pt, win.Bounds)` evaluate the **exact global monitor point** that native input will click!
4. **Planner Screenshot Downscale Invariance:**
   Because the planner always returns normalized `0..1000` coordinates over the cropped single-display screenshot, resizing the screenshot to max `1280px` wide (preserving exact aspect ratio — never padding or cropping!) keeps the ratio `nx / 1000` invariant across `1x`, `1.5x`, and `2x` Retina monitors.

### 2.4 Observe -> Plan -> Preflight -> Dispatch -> Assess Sequence

```mermaid
sequenceDiagram
    participant Voice as Realtime Voice Co-Agent
    participant Engine as ComputerUseEngine
    participant Ctrl as IActionController
    participant Guard as ControlSecurityCore
    participant LLM as Vision Planner and Assessor

    Voice->>Engine: RunGoal(goal, targetHint)
    Engine->>Ctrl: Observe()
    Ctrl-->>Engine: Observation(ObservationStamp, frame, AX/DOM elements)
    Engine->>LLM: PlanNextStep(goal, stamp, frame, elements, ledger)
    LLM-->>Engine: ProposedAction(action, observationId, expectedEffect)
    Engine->>Guard: Authorize(lease, stamp, action, exactCallToken?)
    Guard-->>Engine: Authorized (or NeedsApproval / Denied)
    Engine->>Ctrl: Dispatch(action, observationId, idempotencyKey)
    Ctrl->>Ctrl: Preflight(stamp vs live display/window/URL/domVersion)
    alt Drift detected
        Ctrl-->>Engine: Rejected(STALE_OBSERVATION)
        Engine->>Engine: Re-observe (zero side effect, no blind click)
    else Fresh
        Ctrl->>Ctrl: Execute native/DOM action & capture Successor Observation
        Ctrl-->>Engine: ActionOutcome(dispatched, successorStamp, facts)
        Engine->>Engine: Reconcile(beforeStamp, successorStamp, outcome)
        opt Planner claims done or ambiguity detected
            Engine->>LLM: AssessCompletion(goal, beforeStamp, afterStamp, evidence)
            LLM-->>Engine: AssessorVerdict(verified_done | unverified_no_change | needs_user)
        end
    end
    Engine-->>Voice: CompletionEvidence(status, deltaSummary, beforeHash, afterHash, trajPath)
```

---

## 3. Control 2 — 3-Controller Unified Surface & Routing

NOCA splits execution across specialized controllers rather than forcing every task through fragile OS pixel clicking. MemberJunction maps these three controllers directly onto our existing packages:

### 3.1 Unified `IActionController` Contract (`packages/AI/ComputerUse/src/contracts/controller-surface.ts`)

```typescript
export interface ControllerCapabilities {
  readonly Kind: ControllerKind;
  readonly SupportsDomIndexing: boolean;
  readonly SupportsAccessibilityTree: boolean;
  readonly SupportsPixelCoordinates: boolean;
  readonly SupportsScreenshots: boolean;
  readonly SupportsExactCallApproval: boolean;
  readonly SupportsShellCommands: boolean;
}

export interface ControllerObservation {
  readonly Stamp: ObservationStamp;
  /** Base64 PNG/JPEG screenshot (omitted when Exposure === 'state' or terminal controller). */
  readonly ScreenshotBase64?: string;
  readonly ScreenshotMimeType?: 'image/png' | 'image/jpeg';
  /** Grounded DOM interactive elements (Browser) or flattened AX interactive elements with bounds (Desktop). */
  readonly Elements: readonly GroundedElement[];
  /** Compact sanitized text/state summary (redacted by SensitiveTargetGuard). */
  readonly TextSummary?: string;
}

export interface GroundedElement {
  readonly Index: number;
  readonly Source: 'dom' | 'ax';
  readonly Role: string;
  readonly Name: string;
  readonly Selector?: string;
  readonly Scope?: string;
  readonly Value?: string;
  readonly Disabled?: boolean;
  /** Normalized 0..1000 bounding box relative to the observed viewport/display. */
  readonly NormalizedBounds?: {
    readonly XMin: number;
    readonly YMin: number;
    readonly XMax: number;
    readonly YMax: number;
  };
}

export interface ControllerActionRequest {
  readonly ActionId: string;
  readonly IdempotencyKey: string;
  readonly ObservationId: string;
  readonly ExpectedStampDigest: string;
  readonly Action: UnifiedAction;
  /** Required when active lease/policy is `ActWithApproval` (`Guided Click`). */
  readonly ApprovalToken?: ExactCallApprovalToken;
}

export interface ControllerActionOutcome {
  readonly ActionId: string;
  readonly LifecycleState: ActionLifecycleState;
  readonly Dispatched: boolean;
  readonly Allowed: boolean;
  /** True if native/DOM side effect may have occurred even though final status is uncertain. */
  readonly PossibleSideEffect: boolean;
  readonly DriftCode?: ObservationDriftCode;
  readonly ErrorCode?: string;
  readonly Reason?: string;
  readonly AuditId?: string;
  /** Fresh post-action observation captured immediately after dispatch (when possible). */
  readonly Successor?: ControllerObservation;
  readonly DurationMs: number;
}

export interface IActionController {
  readonly Kind: ControllerKind;
  readonly Capabilities: ControllerCapabilities;
  IsAvailable(): Promise<boolean>;
  Observe(options?: { readonly IncludeScreenshot?: boolean; readonly IncludeElements?: boolean }): Promise<ControllerObservation>;
  ValidateObservation(stamp: ObservationStamp): Promise<ObservationValidationResult>;
  Execute(request: ControllerActionRequest): Promise<ControllerActionOutcome>;
  CancelInFlight?(): Promise<void>;
}
```

### 3.2 The Three Controllers

1. **Controller 1 — Browser DOM/ARIA Controller (`Kind: 'browser'`):**
   - **Implementations:**
     - `ExtensionBrowserActionController` (in `@memberjunction/browser-extension-core`) wrapping `ExtensionBrowserAdapter` (`ContentScriptBrowserAdapter` + `ChromeDebuggerBrowserAdapter` + `'auto'` escalation) and `LocalBrowserChannel`.
     - `PlaywrightBrowserActionController` (in `@memberjunction/computer-use`) wrapping `PlaywrightBrowserAdapter` / `SharedContextBrowserAdapter` for headless/remote browser runs and CI test suites.
   - **Why preferred:** Deterministic DOM/ARIA selectors (`[data-mj-cu-index]`, `INTERACTIVITYPROBE`, `ReresolveTarget` healing), zero DPI/monitor drift, Shadow-DOM Coach-Marks, `SensitivePageGuard` password/OTP masking, and fast `<150ms` actions without vision-coordinate guessing.
2. **Controller 2 — Desktop OS Controller (`Kind: 'desktop'`):**
   - **Implementation:** `DesktopActionController` (in `@memberjunction/computer-use/src/desktop/` + `@memberjunction/desktop-app/src/control/desktop-host-control-backend.ts`) wrapping `DesktopControlHostManager`.
   - **Upgrades:**
     - Display-scoped capture on macOS/Windows/Linux (`DisplayGeometry`).
     - Populates `Bounds` on `DesktopAccessibilityNode` (`MACOS_AX_TREE_JXA`, Windows UIA, Linux AT-SPI) and flattens clickable AX nodes into `GroundedElement[]` (`Source: 'ax'`) so the planner can target buttons/menus by AX element index or centroid before falling back to raw pixels!
     - Enforces `ObservationStamp` preflight (window focus/bounds/display/wallpaper guard) and `ExactCallApprovalToken` verification.
3. **Controller 3 — Guarded Terminal / OS Script Controller (`Kind: 'terminal'`, Phase 4 — Strictly Opt-In):**
   - **Implementation:** `GuardedTerminalActionController` (in `@memberjunction/desktop-app/src/control/guarded-terminal-controller.ts`, interface in `@memberjunction/computer-use/contracts`).
   - **Hard Safety Posture:**
     - **Disabled by default** (`EnterpriseManagedPolicy.AllowTerminalControl` defaults `false`; requires both MDM opt-in AND explicit user consent lease).
     - **Zero raw shell interpolation:** Executes strictly allowlisted verb descriptors via `child_process.execFile` (never `sh -c` or `exec`).
     - **Phase 4a scope:** Read-only deterministic helpers (`list_displays`, `list_running_apps`, `is_app_open`, `check_file_exists`, `read_frontmost_app_bundle`). Mutating verbs require a separate allowlist AND mandatory exact-call approval every time.
     - **Secret-free output:** All stdout/stderr runs through `RedactSensitiveText()` before returning to the model or `traj.jsonl`.

### 3.3 Unified Routing Decision Tree (`UnifiedControllerRouter`)

```mermaid
flowchart TD
    Req["User Request in Realtime Session"] --> Q1{"Inside MJ Explorer / App Surface with matching ContextTool action?"}
    Q1 -->|Yes| MJ["Use MJ ContextTool (Fastest, 100% Semantic)"]
    Q1 -->|No| Q2{"Target is a Web Page AND Browser Controller Connected (Extension or RemoteBrowser)?"}
    Q2 -->|Yes| B["Route to Browser Controller (DOM/ARIA + INTERACTIVITYPROBE)"]
    B -->|"Blocked by non-web OS dialog / native picker"| D
    Q2 -->|No| Q3{"Opt-in Terminal Controller enabled AND allowlisted deterministic probe fits?"}
    Q3 -->|Yes| T["Route to Guarded Terminal Controller (Phase 4)"]
    Q3 -->|No| D["Route to Desktop OS Controller (Electron Main)"]
    D --> D1{"AX Element Match Available?"}
    D1 -->|Yes| AX["Click/Act on AX-Grounded Bounds + ObservationStamp"]
    D1 -->|No| PX["Click/Act on Normalized 0..1000 Display Coords + ObservationStamp"]
```

---

## 4. Control 3 — Reconciliation Over Replay

Blindly retrying a timed-out or errored click/keystroke causes duplicate form submissions, double clicks toggling checkboxes back off, or corrupted state. Adopting NOCA's reconciliation rule:

### 4.1 Action Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> proposed
    proposed --> authorized: "Lease + Policy + ExactCall Check Pass"
    proposed --> failed: "Policy / SensitiveGuard / Preflight Refusal (0 side effects)"
    authorized --> dispatched: "Submitted to Native/DOM Backend"
    dispatched --> reconciled: "Successor Observation Captured"
    dispatched --> ambiguous: "Transport timeout / IPC drop / Worker crash after submit"
    ambiguous --> reconciled: "Fresh Observation proves effect happened OR definitely did not"
    ambiguous --> needs_user: "Effect cannot be proven safely -> ask user (NEVER blind replay)"
    reconciled --> verified: "Assessor confirms expected delta/postcondition"
    reconciled --> failed: "No effect or unintended state (re-plan from fresh stamp)"
    verified --> [*]
    failed --> [*]
    needs_user --> [*]
```

### 4.2 Reconciliation Rules & Idempotency Ledger (`packages/AI/ComputerUse/src/contracts/reconciliation.ts`)

```typescript
export type ActionLifecycleState =
  | 'proposed'
  | 'authorized'
  | 'dispatched'
  | 'ambiguous'
  | 'reconciled'
  | 'verified'
  | 'failed'
  | 'needs_user';

export interface ActionLedgerEntry {
  readonly ActionId: string;
  readonly IdempotencyKey: string;
  readonly StepNumber: number;
  readonly Controller: ControllerKind;
  readonly ObservationId: string;
  readonly ActionType: string;
  /** Redacted summary — NEVER contains plaintext typed secrets. */
  readonly RedactedSummary: string;
  readonly State: ActionLifecycleState;
  readonly PossibleSideEffect: boolean;
  readonly BeforeFrameHash: string;
  readonly AfterFrameHash?: string;
  readonly HashDistance?: number;
  readonly DriftCode?: ObservationDriftCode;
  readonly CreatedAtMs: number;
  readonly UpdatedAtMs: number;
}
```

**Deterministic Rules:**
1. **Read-only operations** (`observe`, `snapshot`, `getActiveWindowInfo`, `getAccessibilityTree`, `GetPageState`) have `PossibleSideEffect: false` and may retry up to `MAX_READ_RETRIES = 2` on transient IPC failure.
2. **Pre-dispatch refusals** (`STALE_OBSERVATION`, `WINDOW_FOCUS_DRIFT`, `APPROVAL_REQUIRED`, `SENSITIVE_APP_BLOCKED`) guarantee `Dispatched: false, PossibleSideEffect: false`. The engine re-observes or pauses cleanly — never marks ambiguous.
3. **Post-dispatch uncertainty** (IPC timeout, `osascript` non-zero exit after `CGEventPost`, CDP disconnect mid-click, page navigation crash during submit) sets `State = 'ambiguous', PossibleSideEffect = true`.
4. **Reconciliation step (never blind replay!):** On `'ambiguous'`, the engine MUST call `controller.Observe()` and inspect:
   - Did URL/title/active window change to the expected target? -> mark `'reconciled'` (do **not** replay!).
   - Did DOM element/value or AX value reflect the mutation (e.g., input now holds typed value, checkbox `checked === true`, form submitted toast visible)? -> mark `'reconciled'`.
   - Did `dHash` change substantially (`HashDistance > 6`) with ambiguous visual outcome on a mutating action (e.g., `"Submit"`, `"Delete"`, `"Send"`, `"Purchase"`)? -> transition to `'needs_user'` and report exact uncertainty to the voice agent.
   - Only if the action is **provably non-mutating/navigation-safe** and the post-observation is byte/DOM-identical may the planner propose a fresh action bound to the **new** `ObservationId` with a **new** `IdempotencyKey`.
5. **Idempotency store:** Each controller caches recent `(IdempotencyKey -> ControllerActionOutcome)` for 60s. Duplicate dispatch of the same `IdempotencyKey` returns the retained outcome instead of firing a second native event.

---

## 5. Control 4 — Exact-Call Approvals & Permission Tiers

Today, `ControlLeaseManager` (`packages/AI/ControlSecurityCore/src/lease/ControlLeaseManager.ts`) accepts an untyped `ApprovedByUser?: boolean`, and `ActWithApproval` (`Guided Click`) has no per-action prompt UI.

### 5.1 Cryptographically Bound `ExactCallApprovalToken` (`packages/AI/ControlSecurityCore/src/types/control-security-types.ts`)

```typescript
export interface ExactCallApprovalBinding {
  readonly LeaseId: string;
  readonly Controller: 'browser' | 'desktop' | 'terminal';
  readonly ObservationId: string;
  readonly ObservationStampDigest: string;
  readonly ActionVerb: string;
  /** SHA-256 hex digest of canonicalized action arguments (never includes raw secrets in logs). */
  readonly CanonicalArgsHash: string;
  /** SHA-256 hex digest of target window bounds/bundleId (desktop) or tabId+normalizedUrl (browser). */
  readonly TargetIdentityHash: string;
}

export interface ExactCallApprovalToken {
  readonly ApprovalId: string;
  readonly Binding: ExactCallApprovalBinding;
  /** SHA-256 digest over canonical JSON of Binding + Nonce, verified inside main/host process. */
  readonly BindingDigest: string;
  readonly Nonce: string;
  readonly ApprovedBy: 'user';
  readonly ApprovedAtEpochMs: number;
  /** Short TTL (default 30_000 ms); single-use (consumed on first dispatch). */
  readonly ExpiresAtEpochMs: number;
}
```

### 5.2 Approval Invariants

1. **Single-use & short-lived:** Once `ControlLeaseManager.ConsumeExactCallApproval(token, liveBinding)` succeeds, `ApprovalId` is marked consumed in a `Set` and cannot be replayed.
2. **Invalidated on ANY drift:** If the user approves a click on `"Save"` while a popup steals focus or the browser navigates before dispatch, `liveBinding.ObservationStampDigest !== token.Binding.ObservationStampDigest` or `liveBinding.TargetIdentityHash !== token.Binding.TargetIdentityHash` -> **fails closed** with `APPROVAL_BINDING_MISMATCH`, forcing a fresh observation + fresh user confirmation!
3. **`Guided Click` (`ActWithApproval`) UX:**
   - **Desktop (`packages/DesktopApp`):** Renders a compact always-on-top approval popover anchored near the HUD (plus a brief translucent target highlight ring on the click-through border overlay at `(globalX, globalY)`!) showing: `[Controller Icon] Click "Text Size" in System Settings · Approve Once / Deny / Stop (⌘⌥Esc)`.
   - **Browser (`packages/BrowserExtension`):** Uses existing `CoachMarkOverlayRenderer` spotlight ring on the exact target DOM element + inline Approve/Deny confirmation bar in the Side Panel.
4. **Preserved ADR-6 Safety Controls:**
   - Global kill-switch (`⌘⌥Esc` / `Ctrl+Alt+Esc`) cancels any pending approval, aborts in-flight `ComputerUseEngine.Stop()`, revokes the lease, and tears down overlays within `<200ms`.
   - Human mouse-takeover (>48 DIP delta) auto-pauses autonomous leases immediately.
   - `SensitiveTargetGuard` runs **unconditionally** even in `ActSupervised` mode — approvals can never bypass blocked password managers, OS auth prompts (`SecurityAgent` / UAC), or `AXSecureTextField` / `input[type="password"]`.

---

## 6. Control 5 — Evidence-Gated Completion (Independent Assessor)

NOCA explicitly separates **execution** from **assessment**: *"A model ending its own turn does not count as success."*

### 6.1 Eliminating Self-Graded Completion (`G3`)

- **Delete** `summaryIndicatesCompletion()` (`desktop-control-goal-runner.ts:328-339`) completely.
- When the planner proposes `{ action: "done", summary: "..." }`, the engine **never** returns `Success: true` directly. Instead it transitions to the **Evidence-Gated Assessor Pipeline**:

1. **Deterministic Evidence Collection (Free, `<30ms`):**
   - Compute `beforeHash` (run-start frame `dHash`) and `afterHash` (current frame `dHash`), plus `lastActionBeforeHash` vs `afterHash` via `@memberjunction/computer-use`'s `ComputePerceptualHash` and `HashDistance`.
   - Collect deterministic DOM assertions (URL match, element role/name/value presence, absence of visible error/validation alerts via `ExecuteGoalPostconditions` in `verdict.ts`) OR OS AX-tree readback (window title, focused/changed control `Name`/`Value`).
   - Check `ActionLedgerEntry[]`: if **zero mutating actions succeeded** AND the goal requested a state change (not a read-only query) AND `HashDistance(initialHash, afterHash) <= 2` AND no DOM/AX value changed -> immediately flag `UnchangedStateWarning` to the Assessor!
2. **Independent Assessor Verdict (`EvidenceGatedAssessor`):**
   - Wraps `@memberjunction/computer-use`'s `HybridJudge` (`HeuristicJudge` + `LLMJudge`) with an explicit **evidence-citation schema**:
     - Every goal requirement must cite at least one verified `EvidenceItem` (`frame_delta`, `dom_assertion`, `ax_readback`, `url_change`, `tool_output`) from the controller's observation store (never from the planner's own unverified prose!).
     - If the Assessor rejects completion (`Done: false`), its concrete `Feedback` is injected into the next planner step (up to `MAX_CONSECUTIVE_JUDGE_DISAGREEMENTS = 2` for realtime latency bounds; then returns `Status: 'unverified_no_change'` or `'needs_user'`).

### 6.2 Structured Completion Envelope Returned to Realtime Voice Model

```typescript
export type CompletionStatus =
  | 'verified_done'
  | 'unverified_no_change'
  | 'needs_user'
  | 'ambiguous'
  | 'stopped'
  | 'max_steps'
  | 'failed';

export interface EvidenceItem {
  readonly Kind: 'frame_delta' | 'dom_assertion' | 'ax_readback' | 'url_change' | 'window_change' | 'action_outcome';
  readonly ObservationId: string;
  readonly Summary: string;
  readonly Passed: boolean;
}

export interface CompletionEvidence {
  readonly Success: boolean; // True ONLY when Status === 'verified_done'
  readonly Status: CompletionStatus;
  readonly ControllerUsed: ControllerKind;
  readonly StepsExecuted: number;
  readonly ModelName: string | null;
  readonly AssessorModelName: string | null;
  readonly Summary: string;
  readonly DeltaSummary: string;
  readonly BeforeHash: string;
  readonly AfterHash: string;
  readonly HashDistance: number;
  readonly Evidence: readonly EvidenceItem[];
  readonly TrajectoryId: string;
  readonly TrajectoryPath?: string;
}
```

**Realtime Voice Prompt Contract:** Update `metadata/prompts/templates/realtime/desktop-control-session-note.template.md` and `co-agent-interactive-surface-framing.template.md` so the voice co-agent:
- May tell the user a task succeeded **ONLY** when `Status === 'verified_done'` (`Success === true`).
- When `Status === 'unverified_no_change'` or `'ambiguous'`, must honestly tell the user what was attempted, that the UI did not confirm the change (citing `DeltaSummary`), and offer the next step!

---

## 7. Control 6 — Structured Trajectory Recorder (`traj.jsonl`) & Redaction

To match NOCA's per-step forensic debuggability without leaking credentials or secrets:

### 7.1 JSONL Event Schema (`packages/AI/ComputerUse/src/contracts/trajectory.ts`)

Each run writes append-only newline-delimited JSON records to `<trajectoryRoot>/<runId>/traj.jsonl`, with optional PNG frames in `<trajectoryRoot>/<runId>/frames/obs-<seq>.png`:

```typescript
export type TrajectoryEventKind =
  | 'run_start'
  | 'observation'
  | 'plan'
  | 'approval'
  | 'preflight'
  | 'dispatch'
  | 'reconcile'
  | 'assess'
  | 'guard_block'
  | 'error'
  | 'run_end';

export interface TrajectoryEvent {
  readonly SchemaVersion: '1.0';
  readonly RunId: string;
  readonly Seq: number;
  readonly TimestampIso: string;
  readonly Kind: TrajectoryEventKind;
  readonly StepNumber: number;
  readonly Controller: ControllerKind;
  readonly ObservationId?: string;
  readonly ActionId?: string;
  readonly AuditId?: string;
  readonly DurationMs?: number;
  /** Strictly redacted payload — typed text, credentials, bearer tokens, and URL query params are ALWAYS stripped. */
  readonly Data: Readonly<Record<string, string | number | boolean | null | ReadonlyArray<string | number | boolean>>>;
  /** Relative path to frame PNG under this run directory (e.g. `frames/obs-0001.png`), when frame saving is enabled. */
  readonly FrameArtifactRelPath?: string;
}
```

### 7.2 Mandatory Privacy & Redaction Rules

1. **Zero raw typed text:** `type_text` / `FillInput` NEVER logs `text`/`value` in `traj.jsonl`, `console.warn`, or the `Steps` summary returned to the voice model — only `{ TypedLength: number, TargetRole: string, Redacted: true }` (fixing `G7`!).
2. **Credential & URL query stripping:** Any URL written to `traj.jsonl` strips `username`, `password`, and query parameter values (`?token=***` -> `?token=[REDACTED]`). Any string matching Bearer/JWT/API-key patterns (`sk-...`, `eyJ...`, `Bearer ...`) is replaced with `[REDACTED]`.
3. **Sensitive-screen suppression:** When `SensitiveTargetGuard` blocks a window/page/field, **zero** screenshot bytes are saved and the `guard_block` event records only `{ Category, MatchedPattern, AppName/Hostname }`.
4. **Fail-loud audit integrity:** Following NOCA's audit rule, if the `JsonlTrajectoryRecorder` cannot write an event to disk, it surfaces a structured warning/error (`TRAJECTORY_WRITE_FAILED`) rather than silently dropping forensic history; ring-buffer eviction enforces max age (7 days) and max directory size (250 MB).
5. **Diagnostics integration:** `mj diag` / MJ Diagnostic Bundles can optionally collect sanitized `traj.jsonl` (never PNGs unless explicitly requested with `--include-frames`) correlated with `MJAIAgentRunStepEntity` and `ControlAuditLogEntry.AuditId`.

---

## 8. Prompt Metadata Convergence (Zero Hardcoded Prompts)

In compliance with MJ's metadata-first prompt standard (`PR #7956`):
- **Keep existing metadata prompts as single sources of truth:**
  - `Computer Use - Controller` (`metadata/prompts/.computer-use-prompts.json`, ID `35FF7A4B-B64A-4052-AD78-9DA8FBCF021A`)
  - `Computer Use - Judge` (`metadata/prompts/.computer-use-prompts.json`)
  - `Desktop Control - Vision Planner` (`metadata/prompts/.realtime-prompts.json`, ID `0979949B-3043-4E77-B918-61F5586E4588`) — **upgrade** its template (`desktop-control-vision-planner.template.md`) to accept grounded AX elements (`elements[]` with indices + normalized bounds), `observationId`, `expectedEffect` (what the planner expects to change after the action!), and explicit `"do NOT claim done — propose done_candidate for the Assessor"` semantics.
- **Add one new metadata prompt:**
  - `Desktop Control - Evidence Assessor` (`metadata/prompts/.realtime-prompts.json` + `templates/realtime/desktop-control-evidence-assessor.template.md`) — fast, low-effort vision model (`Gemini Helium` -> `Gemini 3.5 Flash-Lite`) receiving `(goal, beforeScreenshot, afterScreenshot, dHashDistance, axOrDomDelta, redactedActionLedger)` and returning strict JSON `{ status, satisfiedRequirements[], unmetRequirements[], deltaSummary, citedEvidenceIds[] }`.
- **Keep Layer 1 pure defaults synced:** Continue generating `packages/AI/ComputerUse/src/prompts/prompt-parts.generated.ts` via `packages/AI/ComputerUse/scripts/generate-prompt-parts.mjs` (`prompt-single-source.test.ts` guards parity).
