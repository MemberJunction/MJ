# @memberjunction/browser-extension-host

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
- Updated dependencies [12e668d]
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [1131671]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [9a737b5]
- Updated dependencies
- Updated dependencies [b7c2a8a]
- Updated dependencies [849fbd7]
- Updated dependencies [9bbe710]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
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
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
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
  - @memberjunction/ng-conversations@6.3.0-edge.6
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/graphql-dataprovider@6.3.0-edge.6
  - @memberjunction/ai-engine-base@6.3.0-edge.6
  - @memberjunction/ng-artifacts@6.3.0-edge.6
  - @memberjunction/theme-engine@6.3.0-edge.6
  - @memberjunction/computer-use@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/browser-extension-core@6.3.0-edge.6
  - @memberjunction/ng-browser-extension@6.3.0-edge.6
  - @memberjunction/conversations-runtime@6.3.0-edge.6
  - @memberjunction/ai-vectors-memory@6.3.0-edge.6
  - @memberjunction/ai-realtime-client@6.3.0-edge.6
  - @memberjunction/realtime-runtime@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/ng-notifications@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ai-agent-client@6.3.0-edge.6
  - @memberjunction/ng-agent-client@6.3.0-edge.6
  - @memberjunction/ng-base-types@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
