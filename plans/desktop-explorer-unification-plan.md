# MemberJunction Desktop ↔ MJ Explorer Unification Plan (Option C: Hybrid Dual-Mode)

> **Status:** Approved for implementation (single PR tracking Phases 1–5)  
> **Branch:** `feat/desktop-explorer-unification` → `next`  
> **Architecture:** **Option C — Hybrid Dual-Mode ("Connected MJ Explorer Main Window + Local `app://mj-shell` Companion/Overlay/Offline Runtime")**

---

## 1. Problem Statement & Architectural Decision

Today `packages/DesktopApp` contains two parts with inverted strengths:

- **Native Electron Host (`src/main/`, `src/preload/`, `src/adapters/`, `src/control/`, ~19,600 LOC):** Hardened security (`app://` SHA-384 SRI protocol, sandboxed preload, origin-validated IPC), OS Keychain (`safeStorage`) + PKCE auth, `mj://` deep links, `DesktopNotificationManager`, `⌥Space` Quick Summon, Tray Popover, Floating Realtime Mini-Bar, Pinned Desktop Widgets, ADR-6 Opt-in Desktop Control (standalone consent modal, border/HUD, MDM ceilings, kill switch), standalone screen picker, notetaker capture, and `electron-updater`. **Preserve 100%.**
- **Divergent Custom Workspace Renderer (`renderer-app/app/desktop-workspace.component.ts`, `desktop-titlebar.component.ts`, `desktop-workspace-layout.ts`, most of `desktop-shell-state.service.ts`, `renderer-app/generated/class-registrations.ts`):** Only bridges ~8–12% of MJ Explorer (5 hardcoded sections, 0 core entity forms, 0 lazy-loaded resource/dashboard classes, 0 Golden Layout tabs, 0 OpenApps) while shipping a **~136 MB** renderer bundle.

### Why Option C (Hybrid Dual-Mode)

1. **Main & Tear-Off BrowserWindows** load the customer's deployed `MJExplorer` SPA (`https://` or loopback `http://`) inside an isolated Chromium session partition (`persist:ws-<hash>`), injecting the frozen, sandboxed `window.mjDesktopBridge` **only** onto the exact verified workspace origin.
2. **Local `app://mj-shell` (< 5 MB lean bundle)** retains:
   - Pre-auth Workspace Picker / Connect Screen
   - Offline fallback (`offline.html`)
   - Instant companion overlays (`⌥Space` Quick Summon, Tray Popover, Floating Mini-Bar, Pinned Widgets)
   - Tamper-proof security dialogs (Standalone Screen Picker, ADR-6 Desktop Control Consent Modal, Control Border & HUD, Hard Update Modal)
3. **100% OpenApp & Custom Entity Form Parity:** `MoreCheese`, `BizApps`, customer apps, and CodeGen forms work immediately with zero per-app rewrites, zero Module Federation ABI drift, and zero desktop rebuilds.
4. **Optional Air-Gapped / White-Label Escape Hatch:** Retain `MJ_DESKTOP_BUNDLED_EXPLORER_DIR` in `prepare-package.mjs` so single-binary deployments can still embed a compiled `MJExplorer` `dist/` using the exact same `DesktopShellIntegrationService` layer.

---

## 2. UI Layering & Engineering Standards (`guides/UI_LAYERING_GUIDE.md`)

| Layer | Packages | Responsibilities | Forbidden |
| :--- | :--- | :--- | :--- |
| **L0** | `packages/DesktopApp/src/**` | Electron main/preload, workspace registry, origin trust, menus, notifications, deep links, tear-off, window bounds, companion windows, ADR-6 control | Angular imports |
| **L1/L2** | `@memberjunction/ng-auth-services`, `@memberjunction/ng-notifications` | Feature-detect `window.mjDesktopBridge` (`DesktopBridgeService`, `ElectronOSNotificationAdapter`, optional keychain token hydration/storage hook) | `@angular/router`, `ng-shared`, Explorer packages |
| **L3** | `@memberjunction/ng-explorer-core`, `@memberjunction/ng-explorer-app` | `DesktopShellIntegrationService`, `DesktopCompanionSyncService`, `ShellComponent`, `TabContainerComponent`, `MJExplorerAppComponent`, `BaseUserMenu` desktop menu actions | Hardcoded hex colors, `any`, `.Get()`/`.Set()`, `localStorage`/`sessionStorage` |
| **Server** | `packages/MJServer` | Expose optional `ExplorerUrl: string | null` from `MJ_EXPLORER_URL` in `GET /auth/login-screen` and `GET /client-version-policy` | Breaking changes to existing payload shapes |

All changes strictly follow:
- `.claude/rules/typescript-style.md` (zero `any`/`as any`/`as unknown as`, zero `.Get()`/`.Set()`, PascalCase public/protected members, camelCase private members, `BaseSingleton` or `GetGlobalObjectStore()`, UUID helpers, documented static numeric literals).
- `.claude/rules/design-tokens.md` (semantic `--mj-*` CSS custom properties only, zero hardcoded colors, no `.mj-btn` overrides).
- `.claude/rules/data-access.md` (`UserInfoEngine` for user preferences — zero `localStorage`/`sessionStorage`).
- `.claude/rules/field-security.md` (no unauthorized data leakage across IPC or companion mirrors).
- `.claude/rules/changesets.md` (`patch` bump for all changed publishable packages; no migrations/metadata changes in this plan).

---

## 3. Non-Negotiable Security & Compatibility Invariants

1. **Fail-Closed Origin Allowlist (Zero Wildcards):**
   - `window.mjDesktopBridge` is exposed **only** to the exact `scheme://host[:port]` of `app://mj-shell` and the single explicitly validated workspace origin (`https://` or loopback `http://`) bound to that `BrowserWindow`.
   - Enforced in **both** `electron-preload.ts` (`AssertTrustedShellFrame`) and `electron-main.ts` (`assertTrustedSenderFrame` on `ipcMain`).
   - Never allow wildcard origins, non-loopback `http://`, opaque `'null'` origins, or subframes (`frame !== mainFrame`).
2. **Tamper-Proof Security Dialogs Stay Local (`app://mj-shell`):**
   - Screen Share Picker (`screen-picker.html` + `screen-picker-preload.cjs`), ADR-6 Desktop Control Consent (`control-consent.html`), Control Border Overlay, and Control HUD are **never** served from or delegated to remote Explorer DOM.
3. **`#5257` ComponentSpec Iframe Isolation Preserved:**
   - Embedded untrusted ComponentSpec iframes remain opaque-origin (`sandbox="allow-scripts"`) with zero IPC bridge access.
4. **OAuth PKCE Secrets Stay Main-Process Only:**
   - `code_verifier`, CSRF `state`, and `<scheme>://auth/callback` authorization codes never cross into any renderer (remote or local).
5. **Per-Workspace Session Partition Isolation:**
   - Each connected `ExplorerUrl` runs in `persist:ws-<sha256-prefix>` so cookies, IndexedDB, `SharedWorker`, and cached tokens are isolated across tenants. Sign-out clears both the partition storage and `safeStorage` entry for that workspace.
6. **Navigation Lockdown:**
   - `setWindowOpenHandler` routes external URLs (`https://`, `http://`, `mailto:`) to `shell.openExternal` and denies untrusted popup windows.
   - `will-navigate` blocks arbitrary top-level navigations outside the bound `workspaceOrigin` (and `app://mj-shell` for local windows).
7. **Offline Fallback & Older-Explorer Handshake Fallback:**
   - On `did-fail-load` for the main workspace URL, route to local `app://mj-shell/offline.html` with Retry and Switch Workspace actions.
   - If a connected `MJExplorer` does not call `DesktopBridge.Shell.Handshake()` within `1500ms` (e.g., an older deployed Explorer predating Phase 2), Desktop automatically falls back to a native/usable titlebar (`frame: true` or compact top drag bar) so the window is always draggable, closeable, and usable.

---

## 4. Phased Implementation Plan (Single PR)

### Phase 1 — Workspace Discovery, Dynamic Origin Trust & Connected Main Window
- **`packages/MJServer`**:
  - Expose optional `ExplorerUrl: string | null` (sourced from `MJ_EXPLORER_URL`, normalized/trimmed or `null`) in `GET /auth/login-screen` (`LoginScreenEngine` / login screen route) and `GET /client-version-policy`.
  - Add unit tests verifying populated, empty, and unset `MJ_EXPLORER_URL` behavior.
- **`packages/DesktopApp`**:
  - Add `WorkspaceRegistry` backed by `NodeFsDesktopStateStore` storing saved workspaces (`Id`, `Name`, `ExplorerUrl`, `ApiUrl`, `PartitionId`, `BrandSnapshot`, `LastUsedAt`, `WindowBounds`).
  - Add `explorerUrl` optional field to `desktop-brand-config.ts` so branded builds boot straight into the customer's Explorer.
  - Validate workspace origins strictly (`https://` or loopback `http://`, honoring `allowServerSwitching` & optional `allowedExplorerOrigins`).
  - Allocate per-workspace isolated session partitions (`persist:ws-<sha256-8>`).
  - Bind exact `--mj-allowed-origins=<workspaceOrigin>` and `ipcMain` sender-origin allowlist per `BrowserWindow`.
  - Harden `setWindowOpenHandler` (external URLs → `shell.openExternal`) and `will-navigate` (block arbitrary top-level navigations outside the bound origin).
  - Add `Shell.Handshake()` IPC / bridge method and `1500ms` handshake fallback mechanism (switching to native/fallback titlebar when connected to an older Explorer that never calls `Handshake()`).
  - Unit tests covering `WorkspaceRegistry`, origin validation, partition hashing, navigation lockdown, and handshake fallback timer.

### Phase 2 — Unified Native Chrome, Titlebar & OS Menu Integration
- **`packages/Angular/Explorer/explorer-core`**:
  - Wire `DesktopShellIntegrationService` into `ShellComponent`:
    - Call `Handshake()` on init when `IsDesktopHost`.
    - Set `data-desktop-host="true"` and `data-desktop-platform` on `.shell-container`.
    - Set `--mj-desktop-titlebar-inset-left` (`84px` on macOS Electron, `0px` elsewhere) and `--mj-desktop-titlebar-inset-right` (`140px` on Windows/Linux overlay, `0px` elsewhere).
    - Apply `-webkit-app-region: drag` to `.shell-header` (and `.mj-desktop-drag-region` utility class) with `no-drag` on interactive controls.
    - Respect `BaseApplication.GetShellLayout()` custom top regions using the same CSS insets.
    - Sync light/dark theme changes from `ThemeService` to `titleBarOverlay` via `window.mjDesktopBridge` when on Windows/Linux.
    - Show a compact native `"Update ready · Restart"` pill in `.header-actions` when `IsDesktopHost` and an update is downloaded, flushing `WorkspaceStateManager.FlushPendingSave()` before invoking `QuitAndInstall()`.
- **`packages/Angular/Explorer/explorer-app`**:
  - Suppress web Service Worker `UpdateNotificationComponent` in `MJExplorerAppComponent` when `IsDesktopHost`.
- **`packages/DesktopApp`**:
  - macOS: `titleBarStyle: 'hiddenInset'`, `TrafficLightPosition: { X: 16, Y: 22 }`.
  - Windows/Linux: enable `titleBarOverlay` (`height: 60`, dynamically updated via IPC on theme change).
  - Upgrade `desktop-menu.ts` and IPC for Explorer-native actions:
    - `Cmd/Ctrl+N` (New Window)
    - `Cmd/Ctrl+W` (Close Active Tab)
    - `Cmd/Ctrl+Shift+T` (Reopen Closed Tab)
    - `Cmd/Ctrl+K` (Omnibar / Quick Search)
    - `Cmd+[` / `Cmd+]` (Back / Forward)
    - `"Tear Off Active Tab"`
    - `"Switch Workspace..."`
    - `"Check for Updates..."`
  - Add native right-click context menu (`context-menu` handler: Cut/Copy/Paste/Select All, spellcheck suggestions, Open Link in Browser, Inspect Element in dev).

### Phase 3 — Deep Links, Universal Tab Tear-Off & Live Companion Sync
- **`packages/DesktopApp`**:
  - Generalize `Shell.TearOffDashboard` → `Shell.TearOffUrl(relativePath, title)` opening a frameless secondary `BrowserWindow` at `<workspaceOrigin><validatedRelativePath>?mjWindowMode=tearoff` (strictly validating same-origin relative path to prevent open redirect / SSRF-like navigation).
  - Wire `DesktopNotificationManager` notification click events to `MainNavigate$` / `DeepLinkIntent$` so clicking an OS notification focuses the main window and navigates directly to the target tab/record.
  - Extend `DesktopDeepLinkRouter` to support `mj://open/<webPath>` pass-through in addition to `record`, `dashboard`, `chat`, `app`, `approval`, `notetaker`.
- **`packages/Angular/Explorer/explorer-core`**:
  - Subscribe to `DesktopShellIntegrationService.DeepLinkIntent$` and `MainNavigate$` in `ShellComponent.ngOnInit()`:
    - `record` → `NavigationService.OpenEntityRecord`
    - `dashboard` → `NavigationService.OpenDashboard`
    - `chat` → Chat app / conversation route
    - `app` → `OnAppSwitch`
    - `approval` / `notetaker` → target app/record route
    - `open` → validated relative web path via `Router` / `NavigationService`
    - Menu actions (`close-tab`, `reopen-tab`, `omnibar`, `back`, `forward`, `tear-off-active-tab`)
  - Add `"Open in New Window"` to `TabContainerComponent` context menu (visible only when `IsDesktopHost`).
  - Handle `?mjWindowMode=tearoff` in `ShellComponent` to mount a focused single-tab frameless view sharing the same `SharedWorker` (`mj-shared-tab-kernel`).
  - Add `DesktopCompanionSyncService` (active only when `IsDesktopHost`) mirroring theme, user display info, agents, recent threads, unread notifications count, and active `MeetActiveSessionService` call state to `window.mjDesktopBridge.Companion` (with clean unsubscribe on destroy).

### Phase 4 — Keychain Auth Bridge (`safeStorage`) & Multi-Workspace Polish
- **`packages/Angular/Generic/auth-services`**:
  - Add optional desktop keychain token hydration/storage hook (`DesktopKeychainAuthService` with `ResolveDesktopAuthStrategy`, `HydrateSession`, `PersistSession`, `ClearSession`, `StartOidcPkceLogin`) so OIDC/PKCE providers can adopt `KeychainAuthAdapter` (`safeStorage` + OS browser + `<scheme>://auth/callback`) incrementally per provider while non-OIDC providers (Magic Link, WorkOS, custom SAML) seamlessly use the isolated Electron session partition. *(Current PR ships the tested opt-in service hook; Auth0/MSAL/Okta SDK internals are intentionally left untouched pending live-IdP verification.)*
  - Ensure all tokens/secrets follow least privilege and clear cleanly on sign-out.
- **`packages/Angular/Explorer/explorer-core` / `BaseUserMenu`**:
  - Add `"Switch Workspace..."` and `"Manage Workspaces"` menu items to `BaseUserMenu` (visible only when `IsDesktopHost`).
  - Add `"Check for Updates..."` if not already present.
- **`packages/DesktopApp`**:
  - Persist per-workspace window bounds (and tear-off default size) in `WorkspaceRegistry` with multi-display clamping on restore (never spawn off-screen when external monitors disconnect).
  - Add Manage Workspaces / Switch Workspace IPC + connect-screen support (add, switch, remove workspace; clear partition + keychain on sign-out/remove).

### Phase 5 — Lean Local Shell Cleanup, Bundle Slimming & Playwright Electron E2E
- **`packages/DesktopApp`**:
  - Audit all imports across `renderer-app/` first to confirm nothing in companion overlays (`Quick Summon`, `Tray Popover`, `Mini-Bar`, `Pinned Widget`, `Control Consent`, `Control Border/HUD`, `Hard Update Modal`, `Connect Screen`) still imports heavy workspace packages.
  - Retire:
    - `renderer-app/app/desktop-workspace.component.ts`
    - `renderer-app/app/desktop-workspace-layout.ts`
    - `renderer-app/app/desktop-titlebar.component.ts`
    - `renderer-app/generated/class-registrations.ts`
    - Redundant L2 workspace deps from `packages/DesktopApp/package.json` (`ag-grid`, `golden-layout`, `ng-conversations`, `ng-dashboard-viewer`, `ng-entity-viewer`, `ng-artifacts`, `ng-mj-livekit-room` — retaining only what companion overlays genuinely require).
  - Trim `DesktopShellAppComponent` & `DesktopShellStateService` to serve only local `app://mj-shell` companion/connect/offline/security surfaces.
  - Measure and record exact before/after `dist/renderer` bundle size (`136M` → `17M` unminified / `2.02 MB` transfer; `optimization.scripts: false` retained intentionally to preserve `@RegisterClass` class names).
  - Retain optional `MJ_DESKTOP_BUNDLED_EXPLORER_DIR` hook in `prepare-package.mjs` for air-gapped / white-label single-binary builds.
- **Verification & Tests:**
  - Unit tests across `MJServer`, `ng-auth-services`, `ng-explorer-core`, `ng-explorer-app`, and `DesktopApp`.
  - Playwright Electron E2E suite verifying:
    1. Connected Explorer launch with `window.mjDesktopBridge` active on exact workspace origin
    2. Origin trust rejection (arbitrary external URL blocked, subframes/opaque origin get no bridge)
    3. Handshake timeout fallback titlebar for older Explorers
    4. Deep link routing (`mj://record/...`, `mj://open/...`)
    5. Universal tab tear-off (`?mjWindowMode=tearoff`) sharing `SharedWorker`
    6. Companion sync payload mirroring
    7. Standalone Screen Picker and Standalone ADR-6 Control Consent overlays remain local on `app://mj-shell`

---

## 5. Definition of Done & Verification Gates

- [ ] All 5 phases implemented cleanly on `feat/desktop-explorer-unification`
- [ ] `Gemini Neon (XHigh)` adversarial plan-adherence & security review returns `VERDICT: APPROVE`
- [ ] `.changeset/<slug>.md` added with `patch` bump for every modified publishable package (`npm run check:changeset` passes)
- [ ] All affected package builds & unit tests pass
- [ ] Playwright Electron E2E tests pass
- [ ] Repo-wide gates pass:
  - `npm run check:ui`
  - `npm run check:guards`
  - `NODE_OPTIONS=--max-old-space-size=8192 npm run check:standards`
  - `npm run check:esm`
  - `npm run check:changeset`
- [ ] All real GitHub Actions CI checks green
- [ ] Merged via standard merge commit (`gh pr merge --merge --delete-branch=true` — NEVER `--squash`)
