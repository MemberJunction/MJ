# @memberjunction/browser-extension-core

## 6.3.0-edge.7

### Minor Changes

- 66f3be5: Extract Section 3 client-side and realtime channel instruction strings into declarative `metadata/templates/` records (`Browser Extension - Side Panel Active/Suppressed Instructions`, `Realtime Channel - Local Browser Instructions`, `Realtime Channel - Interactive Components Instructions`, and `Realtime Channel - Identity Verification Instructions`) with optional server-template override hooks and byte-for-byte Vitest parity tests against the built-in fallbacks.

### Patch Changes

- 5e2c67a: Phase 0B shared ComputerUse contracts, controls, and data boundaries (PR #7982): export browser-safe @memberjunction/computer-use/contracts and @memberjunction/computer-use/controls subpaths with GuardedStepExecutor, InMemoryEffectStore, EvaluateCompletionEvidence, SafeEventProjector, and shared Core Conformance Fixtures; add Node-only SanitizedTrajectoryWriter; add host-owned PendingApprovalStore and synchronous lease Generation tracking in ControlSecurityCore; enforce PrivateMode/OmitResultAndMessagesInRunLog across MJComputerUse and RunAIPromptResolver; and block auto-resubmission of uncertain mutating actions in ExtensionBrowserAdapter and RemoteBrowserActionResolver.
- d892bfc: Add full v1 opt-in OS desktop control (ADR-6): extract platform-agnostic 5-tier `SupportPermissionLadder`, MDM `ControlPolicyCascade`, time-boxed `ControlLeaseManager`, browser + OS `SensitiveTargetGuard`, and redacted audit sanitization into L0 `@memberjunction/ai-control-security-core`; refactor `@memberjunction/browser-extension-core` and `@memberjunction/browser-extension-host` to delegate to it; implement DI-backed macOS/Windows/Linux native OS input and accessibility helpers, `DesktopControlHostManager`, frozen `window.mjDesktopBridge.Control` IPC surface, explicit time-boxed opt-in modal, full-monitor click-through safety border overlay, floating Pause/Stop HUD, global `CommandOrControl+Alt+Escape` kill-switch, human mouse-takeover auto-pause, and redacted audit logging with offline buffer in `@memberjunction/desktop-app`; and add optional `IDesktopControlBackend` / `DesktopControlBrowserAdapter` integration in `@memberjunction/computer-use`.
- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [5e2c67a]
- Updated dependencies [820e9c0]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [d892bfc]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [c4d4cf1]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [c514159]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/ai-control-security-core@6.3.0-edge.7
  - @memberjunction/computer-use@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ai-realtime-client@6.3.0-edge.7
  - @memberjunction/realtime-runtime@6.3.0-edge.7
  - @memberjunction/theme-engine@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 60404be: Implement the MemberJunction Browser Extension architecture across four phases:
  - **`@memberjunction/computer-use`**: Extract Playwright-free DOM grounding (`INTERACTIVITYPROBE`, `ProbeDomInteractiveElements`, `ResolveDomSelector`) and target-healing (`ReresolveTarget`, `ShouldAcceptHeal`) into `@memberjunction/computer-use/browser-probe` for shared use across `PlaywrightBrowserAdapter` and MV3 Content Scripts.
  - **`@memberjunction/ai-core-plus` & metadata**: Extend `IAgentSettings` in lockstep with `BrowserExtension` settings (`ContextRules`, `EntityFacets`, `DefaultControlBackend`, `AllowDebuggerCDP`, `BrandKitID`) and register the `LocalBrowser` AI Agent Channel.
  - **`@memberjunction/browser-extension-core`**: Implement Dual-Mode Browser Control (`ContentScriptBrowserAdapter`, `ChromeDebuggerBrowserAdapter`, `ExtensionBrowserAdapter`, 4-Layer `ControlModeCascade`, `SensitivePageGuard`, `CoachMarkOverlayRenderer`), `LocalBrowserChannel` (Channels v2 `BaseRealtimeChannelClient`), Multi-App Context Braiding (`BrowserContextEngine`, `StandardPageExtractor`, `LinkedInPageExtractor`), Session Handoff (`ExtensionSessionHandoffCoordinator`), Guided Playbooks & Model-Blind Secret Vault Pipe (`GuidedPlaybookRunner`, `ModelBlindSecretVaultPipe`), and Runtime Brand Kit Hydration (`RuntimeBrandKitHydrator`).
  - **`@memberjunction/ng-browser-extension`**: Add Angular 21 Side Panel components (`<mj-extension-side-panel>`, `<mj-trust-perception-bar>`, `<mj-braided-context-drawer>`, `<mj-playbook-stepper>`) and `MJExtensionBridgeService`.
  - **`@memberjunction/browser-extension-host`**: Add Manifest V3 `service-worker.ts`, `content-script.ts`, `offscreen-audio.ts`, and `sidepanel.html`.
  - **`@memberjunction/browser-extension-builder` & `Brands/`**: Add the White-Label Brand Stamping Factory (`ExtensionBrandBuilder`, `mj-ext-build` CLI) and reference brand profiles for `mj-copilot`, `betty`, and `sidecar`.

### Patch Changes

- 9a737b5: Implement white-label OAuth provider discovery and store metadata, real multi-size PNG icon rasterization, parameterized brand hydration, Chromium enterprise MDM policy precedence (`managed-schema.json`), org-enforced `SupportPermissionLadder` mutating-verb blocking, zero-DOM `PreActSupervisorHook`, and `EphemeralPayload` run privacy propagation across the Browser Extension packages.
- Align browser extension packages to `6.3.0-edge.4`, standardize `@memberjunction/browser-extension-builder` under `BUSL-1.1`, and preserve shared Playwright-free DOM probing (`ELEMENTATPOINTPROBE` and expanded ARIA interactive selectors) alongside `AppContextSnapshot` input support in `@memberjunction/ng-conversations`.
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [e3eb91a]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [0a6bfe6]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [e055a4f]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/theme-engine@6.3.0-edge.6
  - @memberjunction/computer-use@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ai-realtime-client@6.3.0-edge.6
  - @memberjunction/realtime-runtime@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
