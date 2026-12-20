# MemberJunction Browser Extension Guide

This guide covers the architecture, configuration, extensibility, and build pipeline for the **MemberJunction Browser Extension** across four packages:

- [`@memberjunction/browser-extension-core`](../packages/BrowserExtension/Core/README.md) — Dual-mode + Auto browser control adapters (`ContentScriptBrowserAdapter`, `ChromeDebuggerBrowserAdapter`, `ExtensionBrowserAdapter`), `LocalBrowserChannel` (Channels v2), `BrowserContextEngine` (2-stage batched `RunViews()` Multi-App Context Braiding), `ExtensionSessionHandoffCoordinator` (Topology A 0ms daemon & Topology B warm resume), `GuidedPlaybookRunner` + `ModelBlindSecretVaultPipe`, and `RuntimeBrandKitHydrator`.
- [`@memberjunction/ng-browser-extension`](../packages/Angular/Generic/browser-extension/README.md) — Standalone Angular 21 Side Panel UI components (`<mj-extension-side-panel>`, `<mj-extension-trust-bar>`, `<mj-braided-context-drawer>`, `<mj-extension-playbook-stepper>`) and `MJExtensionBridgeService`.
- [`@memberjunction/browser-extension-host`](../packages/BrowserExtension/Host/README.md) — Manifest V3 Chrome Extension entry points (`service-worker.ts`, `content-script.ts`, `offscreen-audio.ts`, `sidepanel-bootstrap.ts`, and `manifest.template.json`).
- [`@memberjunction/browser-extension-builder`](../packages/BrowserExtension/Builder/README.md) — White-Label Brand Stamping Factory (`mj-ext-build` CLI and `ExtensionBrandBuilder`) compiling metadata-driven brand profiles (`mj-copilot`, `acme-assist`, `northwind-portal`, `contoso-ops`).

---

## 1. Architecture Overview

```mermaid
flowchart TD
    subgraph WebApps["MJ Web Apps (MJ Central / MJ Explorer)"]
        BRIDGE["MJExtensionBridgeService (externally_connectable)"]
    end

    subgraph ExtensionHost["Manifest V3 Browser Extension Host"]
        SW["ExtensionServiceWorkerRuntime"]
        OA["ExtensionOffscreenAudioDaemon (0ms Topology A)"]
        SP["<mj-extension-side-panel> (Angular 21)"]
        CH["LocalBrowserChannel (Channels v2)"]
        BCE["BrowserContextEngine (2-Stage Batched RunViews)"]
        PB["GuidedPlaybookRunner + ModelBlindSecretVaultPipe"]
    end

    subgraph ActiveTab["Active Browser Tab (Wikipedia, LinkedIn, HubSpot, Azure, Amazon)"]
        CS["ContentScriptBrowserAdapter (Mode 1: Zero-Banner Default)"]
        CDP["ChromeDebuggerBrowserAdapter (Mode 2: CDP 1.3 Power Mode)"]
        CM["Shadow-DOM CoachMarkOverlayRenderer"]
        GUARD["SensitivePageGuard (Password/CC/OTP Redaction)"]
    end

    BRIDGE --> SW
    SW --> OA
    SW --> SP
    SP --> CH
    SP --> BCE
    SP --> PB
    CH --> CS
    CH --> CDP
    CS --> CM
    CS --> GUARD
```

---

## 2. Dual-Mode & Auto Browser Control (`ContentScript` vs. `Debugger CDP`)

Chrome displays a persistent top-of-window warning bar (`"Started debugging this browser"`) whenever an extension attaches `chrome.debugger`. To give everyday enterprise users a friction-free experience while retaining hardware-level automation power when required, the extension supports **three control modes** governed by a **4-Layer Configuration Cascade**:

| Mode | Class | Banner? | Capabilities |
| --- | --- | --- | --- |
| **`'content-script'`** *(Recommended Default)* | `ContentScriptBrowserAdapter` | **Zero Banner** | Grounded DOM perception via `@memberjunction/computer-use/browser-probe` (`INTERACTIVITYPROBE`), selector & element-index click/fill/scroll, `ReresolveTarget` healing, `captureVisibleTab` screenshots, and Shadow-DOM Coach-Mark Spotlights |
| **`'debugger-cdp'`** *(Power Mode)* | `ChromeDebuggerBrowserAdapter` | Shows Chrome Debugger Banner while attached (auto-detaches after 15s idle) | Attaches `chrome.debugger` (CDP 1.3) for `isTrusted: true` hardware mouse/keyboard dispatch (`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`), closed Shadow DOM piercing, and cross-origin `<iframe>` inspection |
| **`'auto'`** *(Adaptive Escalation)* | `ExtensionBrowserAdapter` | Zero banner 99% of the time; attaches transiently per step | Runs in `'content-script'` mode by default; escalates to `'debugger-cdp'` only for a single step when `RequireTrustedInput: true` or when a target resides inside a closed Shadow root / cross-origin iframe, then detaches immediately |

### The 4-Layer Control Mode Cascade

`ControlModeCascade.Resolve()` evaluates precedence in this order:
1. **Layer 1 — Code Default:** `'content-script'` (Zero-Banner Mode).
2. **Layer 2 — Brand / App Default:** `mj-extension-brand.json` (`DefaultControlBackend`).
3. **Layer 3 — Agent / Playbook / Domain Policy:** `IAgentSettings.BrowserExtension.DefaultControlBackend` or `GuidedPlaybookSpec.PreferredBackend`.
4. **Layer 4 — User Per-Domain Runtime Toggle:** Stored via `DomainPolicyPreferencesStore` using `UserInfoEngine.Instance` (`MJ: User Settings` key `'mj.browserExtension.domainPolicy.v1'`).

> **Enterprise Safety Ceiling:** When `IAgentSettings.BrowserExtension.AllowDebuggerCDP === false` (or `IncludeDebuggerPermission === false` in `mj-extension-brand.json`), Layers 3 and 4 are strictly clamped to `'content-script'`.

---

## 3. Multi-App Context "Braiding" (`BrowserContextEngine`)

When a user views a web page (e.g., a LinkedIn profile or company website), `BrowserContextEngine.Instance.ResolveBraidedContext(snapshot)` executes a **two-stage batched `RunViews()` pipeline**:

1. **Stage 1 — Anchor Entity Resolution (`BrowserContextRuleSpec`):**
   - Evaluates URL patterns (`UrlPattern`) against registered `BrowserContextRuleSpec` rules.
   - Runs `@RegisterClass`-registered `BaseBrowserPageExtractor` plugins (`StandardPageExtractor` for URL, hostname root, OpenGraph, Schema.org JSON-LD, meta tags, and CSS/XPath selectors; `LinkedInPageExtractor` for canonicalized `/in/<slug>` and `/company/<slug>` URLs).
   - Executes **one batched `RunViews()` call** across all matching rules to resolve Anchor Entities (e.g., `People`, `Organizations`).
2. **Stage 2 — Cross-App Facet Braiding (`BrowserEntityFacetSpec`):**
   - Collects all `BrowserEntityFacetSpec` declarations targeting each matched `AnchorEntityName` across installed Open Apps (Sales, Recruiting/ATS, Assessments, Tasks, and Association Memberships & Events).
   - Executes **one second batched `RunViews()` call** in parallel so every Open App's context renders in a single unified drawer (`<mj-braided-context-drawer>`).
3. **Page-to-Entity Field Diffing & 1-Click Capture:**
   - Compares extracted page signals against the matched MJ record to produce `BrowserEntityFieldDiff[]` (`'add' | 'update' | 'unchanged'`), or surfaces an `UnmatchedPageEntityCandidate` when no record exists yet (`AllowCreateIfUnmatched: true`).

### Authoring `BrowserContextRules` & `BrowserEntityFacets` in `IAgentSettings`

Both `metadata/entities/JSONType-interfaces/IAgentSettings.ts` and `@memberjunction/ai-core-plus` define `IAgentSettings.BrowserExtension` in lockstep:

```json
{
  "BrowserExtension": {
    "DefaultControlBackend": "content-script",
    "AllowDebuggerCDP": true,
    "ContextRules": [
      {
        "Name": "LinkedIn Person Profile Match",
        "UrlPattern": "*://*.linkedin.com/in/*",
        "TargetEntityName": "People",
        "LookupFilterTemplate": "LinkedInURL = '{{LinkedInCanonicalUrl}}' OR Email = '{{Email}}'",
        "CustomExtractorClass": "LinkedInPageExtractor",
        "AllowCreateIfUnmatched": true,
        "Signals": [
          { "Source": "FullUrl", "Normalize": "StripTrailingSlash" },
          { "Source": "OpenGraph", "SelectorOrPattern": "og:title" }
        ]
      }
    ],
    "EntityFacets": [
      {
        "AnchorEntityName": "People",
        "FacetEntityName": "Memberships",
        "ForeignKeyField": "MemberID",
        "CardTemplate": {
          "HeaderTitle": "Association Memberships",
          "TitleField": "MembershipTier",
          "SubtitleField": "ChapterName",
          "BadgeField": "Status",
          "SummaryFields": ["MembershipTier", "ChapterName", "Status"]
        }
      }
    ]
  }
}
```

---

## 4. Seamless Session Handoff (Topology A & Topology B) & Guided Playbooks

When a user is conversing with an agent (via voice or text) in **MJ Central** or **MJ Explorer** and needs to complete a multi-site workflow (such as registering an OAuth app in **HubSpot** or **Microsoft Entra ID**):

- **Topology A (`'topology-a-shared-daemon'`, Recommended Default):** The live WebRTC audio stream and WebSocket session run inside the extension's persistent `ExtensionOffscreenAudioDaemon` (`offscreen.html`). Navigating across tabs or OAuth redirects produces a **0ms zero-blip transition**.
- **Topology B (`'topology-b-warm-resume'`, Fallback):** `MJExtensionBridgeService.RequestSessionHandoff()` sends `ExtensionSessionHandoffPayload` over `externally_connectable`, opening the Side Panel and resuming the session with `LastSessionID` continuity.

### Model-Blind Secret Vault Pipe (`CopySecretToMJVault`)

During OAuth app setup playbooks (`HUBSPOT_OAUTH_PLAYBOOK`, `ENTRA_ID_OAUTH_PLAYBOOK`), `ModelBlindSecretVaultPipe.CopySecretToMJVault()` reads generated client secrets directly from the page DOM in the content script and writes them straight into the MemberJunction Credential Vault (`MJ: Credentials`), returning only a redacted receipt (`REDACTED_SENTINEL`, `'••••••••'`) so plaintext secrets **never** enter LLM prompts, context windows, or conversation transcripts.

---

## 5. Metadata-Row-Driven Extension Brands (`MJ: Brand Kits` + `MJ: Applications`)

Extension brands are defined natively as `mj-sync` metadata rows rather than static brand folders:
1. **`MJ: Brand Kits` (`metadata/brand-kits/`):** Stores the brand's color palette (`Style.Palette`: `Primary`, `Navy`, `Accent`, `Cyan`, `White`) and typography (`Style.Typography`: `Headline`, `Body`, `Data`).
2. **`MJ: Applications` (`metadata/app-agent-settings/`):** Stores `AgentSettings.BrowserExtension`, linking `"BrandKitID": "@lookup:MJ: Brand Kits.Name=MemberJunction"` alongside package metadata (`BrandSlug`, `ExtensionName`, `ShortName`, `Description`, `Version`, `AssistantDisplayName`, `SidePanelHeaderTitle`, `DefaultServerUrl`, `DefaultAuthProvider`, `FirefoxExtensionID`, `SafariBundleIdentifier`, `SupportedBrowsers`, `DefaultControlBackend`, `AllowDebuggerCDP`, `ContextRules`, and `EntityFacets`).

- **In MJ Core (`metadata/`):** Ships the canonical **MemberJunction Co-Pilot** (`mj-copilot`) configuration in `metadata/app-agent-settings/.data-explorer-agent-settings.json` linked to the `MemberJunction` brand kit (`ID: DBBE8BC2-8FEF-4DA9-B24A-C6038129B696`).
- **In Downstream Repositories (`acme-assist`, `northwind-portal`, `contoso-ops`, custom Open Apps):** Each downstream repository defines its own `MJ: Brand Kits` row and `MJ: Applications` (`AgentSettings.BrowserExtension`) row in its own `metadata/` directory and invokes `mj-ext-build --metadata-dir ./metadata --app-name "Acme Assist"`.

---

## 6. Multi-Browser Compilation (`chrome`, `edge`, `firefox`, `safari`)

Use `@memberjunction/browser-extension-builder` (`mj-ext-build`) to compile unpacked WebExtensions directories and store-ready `.zip` archives directly from `metadata/` across **Chrome**, **Microsoft Edge**, **Firefox**, and **Safari**:

```bash
# Build MemberJunction Co-Pilot across all 4 browser targets from MJ Core metadata/
npx mj-ext-build \
  --metadata-dir ./metadata \
  --app-name "Data Explorer" \
  --browser all \
  --out dist/extensions
```

| Browser Target (`BrowserTarget`) | Manifest Surface | Background Runtime | Debugger / Offscreen |
|---|---|---|---|
| **`chrome` & `edge`** | `side_panel: { default_path: "sidepanel.html" }` | `background: { service_worker: "service-worker.js", type: "module" }` | `offscreen` enabled; `"debugger"` in `optional_permissions` when `AllowDebuggerCDP: true` |
| **`firefox`** | `sidebar_action: { default_panel: "sidepanel.html", ... }` + `browser_specific_settings.gecko` | `background: { scripts: ["service-worker.js"], type: "module" }` | `RuntimeSupportsDebuggerCDP: false` locks `ControlModeCascade` to `'content-script'`; inline audio fallback |
| **`safari`** | `action: { default_popup: "sidepanel.html", ... }` + emits `safari-extension-metadata.json` (`xcrun safari-web-extension-converter .`) | `background: { service_worker: "service-worker.js", type: "module" }` | `RuntimeSupportsDebuggerCDP: false` locks `ControlModeCascade` to `'content-script'`; inline audio fallback |

At runtime, `WebExtensionBrowserBridge` (`@memberjunction/browser-extension-host`) normalizes `globalThis.browser ?? globalThis.chrome`, and `RuntimeBrandKitHydrator` hydrates tenant-specific `MJ: Brand Kits` records via `@memberjunction/theme-engine` (`Derive` + `EmitOverlayCss`), updating `--mj-*` CSS design tokens dynamically without rebuilding the extension binary.

---

## 7. White-Label Brandability, Enterprise MDM, Permission Ladder & Pre-Act Supervision

### White-Label Store Metadata, Icon Rasterization & OAuth Discovery
- `BrandProfileSchema` and `ExtensionBrandProfile` support white-label branding (`PortalDisplayName`, `PlatformDisplayName`, `HeaderLogoUrl`), browser-store compliance fields (`PrivacyPolicyURL`, `SupportURL`, `HomepageURL`, `MinimumChromeVersion`), and typed PKCE OAuth (`OAuthProviders`, `UseChromeIdentityRedirect` via `chrome.identity.getRedirectURL()`, and runtime `/auth/providers` discovery).
- `ExtensionBrandBuilder` rasterizes real `16x16`, `32x32`, `48x48`, and `128x128` RGBA PNG icons via `RasterizeBrandIconPng` and emits `brand-config.js` imported by `service-worker.js` so runtime metadata and package versions are hydrated without hardcoded slugs.

### Chromium Enterprise MDM (`managed-schema.json`) & `SupportPermissionLadder`
- For Chromium targets (`chrome`, `edge`), `ExtensionBrandBuilder` emits `managed-schema.json` (wired via `manifest.storage.managed_schema`) declaring `LockedServerUrl`, `AllowedServerUrls`, `LockedSupportPermissionCeiling`, `LockedExposureCeiling`, and `TenantOrganizationID`.
- `ControlModeCascade` and the Side Panel host read `chrome.storage.managed` and override user/brand defaults while persisting per-domain user preferences through `DomainPolicyPreferencesStore` (`UserInfoEngine.Instance`).
- `SupportPermissionLadder` enforces five ascending tiers (`Disabled` < `SeeOnly` < `CoBrowseHighlight` < `ActWithApproval` < `ActSupervised`) and deterministically blocks all mutating verbs (`ClickElement`, `FillInput`, `Navigate`, `RunPlaybookStep`) in `SeeOnly` and `CoBrowseHighlight` modes regardless of user toggles.

### Zero-DOM `PreActSupervisorHook` & `EphemeralPayload` Privacy Mode
- Before dispatching any verb on `LocalBrowserChannel.ApplyVerb()`, `BuildPreActSupervisorContext()` constructs a strictly sanitized `PreActSupervisorContext` containing only verb, actor, target URL/hostname, boolean selector/index flags, active permission/control metadata, redaction markers for inputs, `RunPrivacyMode`, and `TenantOrganizationID` — zero raw DOM nodes, HTML excerpts, or screenshot pixels ever cross the supervisor hook.
- Session handoffs (`MJExtensionBridgeService` and `ExtensionSessionHandoffCoordinator`) and Side Panel agent contexts propagate `RunPrivacyMode: 'EphemeralPayload'` by default.

---

## Related Guides & Package References

- [Agent-Aware UI Guide](AGENT_AWARE_UI_GUIDE.md) — In-page client tool dispatch and stale-target rejection in Explorer
- [Chat Extensibility Guide](CHAT_EXTENSIBILITY_GUIDE.md) — Side-panel chat slots and session handoffs
- [Remote Browser Guide](REMOTE_BROWSER_GUIDE.md) — Server-side remote browser alternative for headless automation
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — Data minimization and privacy constraints for agent contexts
- [Public-Facing Architecture Guide](PUBLIC_FACING_ARCHITECTURE_GUIDE.md) — Edge and client trust boundaries
- [`packages/Angular/Generic/agent-client/README.md`](../packages/Angular/Generic/agent-client/README.md) — Shared client-side agent SDK

