# @memberjunction/browser-extension-builder

## 6.3.0-edge.9

### Patch Changes

- @memberjunction/browser-extension-core@6.3.0-edge.9
- @memberjunction/browser-extension-host@6.3.0-edge.9
- @memberjunction/native-brand-builder@6.3.0-edge.9
- @memberjunction/theme-engine@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 1fb69a3: Upgrade white-label `BrandManifest` and `NativeBrandBuilder` to v2 (`--target mobile|desktop|extension|all`) with backward-compatible Option C Desktop `api.explorerUrl`/`api.allowedExplorerOrigins` support, legal/support `links` propagation, Decisions D1–D3 enforcement (desktop control default OFF, dual-tier mobile distribution with Apple PrivacyInfo.xcprivacy manifest and Apple Sign In toggle, and public-CWS vs enterprise-MDM browser extension stamping), and a single shared `@resvg/resvg-js` SVG-to-PNG rasterizer wired into `ExtensionBrandBuilder`.
- 8e6aea1: Add the extensible `BaseExtensionContextProvider` registry and four reference context providers (`LinkedInPersonContextProvider`, `CompanyWebsiteOrgProvider`, `CoachMarkPlaybookProvider`, `InboxCaptureProvider`), ship the 3-level progressive-disclosure Side Panel UX (`Overview`, `Chat`, `Inbox`, `Guide`) with Dark/Light theme sync, Connected Apps drawer, opt-in Under the Hood technical inspector, live `/auth/login-screen` runtime BrandKit hydration, Chrome Web Store DOM/dependency compliance cleanup, and the `browser-extension-ci` workflow.
- Updated dependencies [d5e82a0]
- Updated dependencies [ff18a0e]
- Updated dependencies [1fb69a3]
- Updated dependencies [8e6aea1]
- Updated dependencies [93c0d06]
- Updated dependencies [c31fdd7]
  - @memberjunction/browser-extension-host@6.3.0-edge.8
  - @memberjunction/native-brand-builder@6.3.0-edge.8
  - @memberjunction/browser-extension-core@6.3.0-edge.8
  - @memberjunction/theme-engine@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 8e9e19c: Fix two MV3 content-script bugs and simplify the Side Panel default UX for end users:
  - Add a per-brand idempotency guard (`window.__MJ_EXT_CONTENT_SCRIPT_LOADED__`) so injecting `content-script.js` via both `manifest.json` `content_scripts` and `chrome.scripting.executeScript` never attaches duplicate `chrome.runtime.onMessage` listeners (which caused `MJ_CS_CLICK_ELEMENT` to fire twice and undo toggle switches).
  - Filter password/OTP detection in `isCurrentPageAuthOrMfa()` through `isElementRenderedVisible()` so hidden inputs (e.g. inside inactive `display: none` tabs) do not trigger `auth_screen_paused` across unrelated sections of a page.
  - Open the Side Panel directly on the Agent chat/voice tab, replace technical jargon (`Exposure: DOM State`, `Mode 1/2/3`, `Grounded Elements`, `Extracted Page Signals`) with plain-English labels (`Read this page`, `Paused`, `This Page`, `Quick Help`, `Viewing: ...`), and tuck developer backend/element-count controls under a collapsed `Advanced (Developers)` section while preserving all existing DOM IDs and bindings.

- Updated dependencies [5e2c67a]
- Updated dependencies [d892bfc]
- Updated dependencies [66f3be5]
- Updated dependencies [8e9e19c]
  - @memberjunction/browser-extension-core@6.3.0-edge.7
  - @memberjunction/browser-extension-host@6.3.0-edge.7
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
- ec4d5ee: Use the canonical MemberJunction repository URL in the Browser Extension Builder and Host package manifests so both pass npm provenance validation.
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [9a737b5]
- Updated dependencies
- Updated dependencies [ec4d5ee]
  - @memberjunction/theme-engine@6.3.0-edge.6
  - @memberjunction/browser-extension-core@6.3.0-edge.6
  - @memberjunction/browser-extension-host@6.3.0-edge.6
