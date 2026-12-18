# @memberjunction/browser-extension-builder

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
