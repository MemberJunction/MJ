# `@memberjunction/browser-extension-core`

Framework-agnostic core engine for the **MemberJunction Browser Extension** architecture (`LocalBrowserChannel`, Dual-Mode + Adaptive Browser Control Adapters, Multi-App Context Braiding Engine, `SensitivePageGuard`, Seamless Session Handoff Coordinator, Guided Admin Playbooks, and Runtime Brand Kit Hydrator).

---

## Architecture Overview

```mermaid
flowchart TB
    subgraph ChannelLayer["Channels v2 Layer"]
        LBC["LocalBrowserChannel (@RegisterClass)"]
        VSA["VideoSourceArbiter (pixels exposure)"]
    end

    subgraph ControlLayer["Dual-Mode + Adaptive Browser Control"]
        EBA["ExtensionBrowserAdapter (Mode 1 / Mode 2 / Mode 3 Auto)"]
        CS["ContentScriptBrowserAdapter (Mode 1 Default — Zero Banner)"]
        CDP["ChromeDebuggerBrowserAdapter (Mode 2 Power — CDP 1.3 isTrusted)"]
        CMC["ControlModeCascade (4-Layer Cascade + AllowDebuggerCDP Ceiling)"]
        SPG["SensitivePageGuard (Password/CC/OTP Redaction + Blocked Domains)"]
    end

    subgraph BraidingLayer["Multi-App Context Braiding"]
        BCE["BrowserContextEngine (BaseSingleton — 2-Stage Batched RunViews)"]
        SPE["StandardPageExtractor"]
        LPE["LinkedInPageExtractor"]
    end

    subgraph HandoffPlaybooks["Session Handoff & Guided Playbooks"]
        SHC["ExtensionSessionHandoffCoordinator (Topology A 0ms + Topology B Warm Resume)"]
        GPR["GuidedPlaybookRunner (Coach-Marks + Target Healing)"]
        SVP["ModelBlindSecretVaultPipe (CopySecretToMJVault)"]
    end

    LBC --> EBA
    LBC --> VSA
    LBC --> BCE
    LBC --> GPR
    EBA --> CS
    EBA --> CDP
    EBA --> CMC
    CS --> SPG
    CDP --> SPG
    BCE --> SPE
    BCE --> LPE
    GPR --> SVP
```

---

## Key Capabilities

| Module | Class | Description |
| :--- | :--- | :--- |
| **Browser Control** | `ContentScriptBrowserAdapter` | **Mode 1 (`'content-script'`, Recommended Default):** Banner-free DOM grounding via `@memberjunction/computer-use/browser-probe`, synthetic clicks/fills, `captureVisibleTab`, and Shadow-DOM Coach-Mark Spotlight overlays. |
| **Browser Control** | `ChromeDebuggerBrowserAdapter` | **Mode 2 (`'debugger-cdp'`, Power Mode):** On-demand `chrome.debugger` (CDP 1.3) attachment for `isTrusted: true` mouse/key dispatch, closed Shadow DOM & cross-origin iframe piercing, and 15s idle auto-detach. |
| **Browser Control** | `ExtensionBrowserAdapter` | **Mode 3 (`'auto'`):** Starts in Mode 1 and escalates to Mode 2 for a single step when `RequireTrustedInput` is set or synthetic dispatch fails, detaching immediately after the step. |
| **Security & Privacy** | `SensitivePageGuard` | Masks `input[type="password"]`, credit-card (`cc-*`), and OTP (`one-time-code`) values before leaving the content script; enforces wildcard blocked domains (`*.bank.*`, `*://1password.com/*`); detects login/MFA screens to pause autonomous clicks. |
| **Channels v2** | `LocalBrowserChannel` | Extends `BaseRealtimeChannelClient` with 10 verbs (`Navigate`, `GetPageContext`, `GetPageText`, `DescribePage`, `ClickElement`, `FillInput`, `HighlightElement`, `ClearHighlights`, `WaitForUserAction`, `RunPlaybookStep`) and `EnableVisualPerception`. |
| **Context Braiding** | `BrowserContextEngine` | Two-stage batched `RunViews()` engine resolving Anchor Entities (`Organizations`, `People`) and cross-app Entity Facets (CRM, Recruiting, Assessments, Tasks, Portal) plus 1-click Page-to-Entity field diffing. |
| **Session Handoff** | `ExtensionSessionHandoffCoordinator` | Coordinates Topology A (0ms zero-blip shared daemon) and Topology B (warm resume via `LastSessionID`) across tab navigations. |
| **Guided Playbooks** | `GuidedPlaybookRunner` & `ModelBlindSecretVaultPipe` | Runs step-by-step OAuth/admin playbooks with Coach-Mark spotlights, `ReresolveTarget` healing, and model-blind secret vaulting (`CopySecretToMJVault`). |

---

## Usage Example

```typescript
import {
    BrowserContextEngine,
    ContentScriptBrowserAdapter,
    ExtensionBrowserAdapter,
    LocalBrowserChannel,
    LoadLocalBrowserChannel,
    SensitivePageGuard,
} from '@memberjunction/browser-extension-core';

LoadLocalBrowserChannel();

const guard = new SensitivePageGuard({
    ExtraBlockedDomains: ['*.internal-payroll.company.com'],
});

const contentScriptAdapter = new ContentScriptBrowserAdapter({
    DomBridge: myContentScriptBridge,
    Guard: guard,
});

const adapter = new ExtensionBrowserAdapter({
    ContentScriptAdapter: contentScriptAdapter,
});

const channel = new LocalBrowserChannel();
channel.SetAdapter(adapter);

// Resolve braided multi-app context for the active tab
const pageState = await adapter.GetPageState();
if (pageState.Success && pageState.Data) {
    const braided = await BrowserContextEngine.Instance.ResolveBraidedContext(pageState.Data);
    channel.UpdateBraidedContext(braided);
}
```

---

## White-Label Brand Schema, Enterprise MDM, Permission Ladder & Pre-Act Supervision

### `BrandProfileSchema` & Store / White-Label Metadata

`ExtensionBrandProfile` and `BrandProfileSchema` define strongly typed white-label and browser-store metadata fields (with isomorphic runtime validation via `ValidateBrandProfileSchema`):

- **Store Metadata**: `PrivacyPolicyURL`, `SupportURL`, `HomepageURL`, `MinimumChromeVersion`
- **White-Label Branding & OAuth**: `PortalDisplayName`, `PlatformDisplayName`, `HeaderLogoUrl`, `UseChromeIdentityRedirect`, `OAuthProviders` (`ExtensionOAuthProviderConfig[]`)
- **Privacy Mode**: `RunPrivacyMode` (`'Standard' | 'EphemeralPayload'`, defaulting to `'EphemeralPayload'`)

### Enterprise MDM Policy Precedence (`ControlModeCascade`)

`ControlModeCascade.Resolve()` enforces `EnterpriseManagedPolicy` settings sourced from Chromium `chrome.storage.managed` (`managed-schema.json`) above brand defaults and per-domain user preferences persisted via `DomainPolicyPreferencesStore` (`UserInfoEngine.Instance`, key `mj.browserExtension.domainPolicy.v1`), scoping cached domain preferences by user and provider, reconciling deleted/replaced authoritative entries, and preserving active pending debounced writes (`InvalidateSession()`, `ReconcileFromEngine()`):

- `LockedServerUrl`: Overrides user and brand server URL defaults and rejects unapproved endpoints.
- `AllowedServerUrls`: Allowlists permitted server URLs when `LockedServerUrl` is unset.
- `LockedSupportPermissionCeiling`: Clamps `SupportPermissionLevel` so user toggles can never exceed organizational limits.
- `LockedExposureCeiling`: Clamps Channels v2 exposure (`none | state | pixels`).
- `TenantOrganizationID`: Binds enterprise tenant metadata to supervised channel operations.

### Organization-Enforced `SupportPermissionLadder`

`SupportPermissionLadder` enforces a 5-tier ascending permission model:

1. `Disabled`: Refuses all verbs.
2. `SeeOnly`: Permits read-only observation (`GetPageContext`, `GetPageText`, `DescribePage`); refuses highlights and all mutating verbs.
3. `CoBrowseHighlight`: Permits read-only observation and non-mutating Coach-Mark highlights (`HighlightElement`, `ClearHighlights`, `WaitForUserAction`); **deterministically refuses all mutating verbs (`ClickElement`, `FillInput`, `Navigate`, `RunPlaybookStep`) regardless of any user toggle**.
4. `ActWithApproval`: Permits mutating verbs when explicitly approved by the user (`ApprovedByUser: true`).
5. `ActSupervised`: Permits supervised agent execution subject to `PreActSupervisorHook` evaluation.

### Zero-DOM `PreActSupervisorHook` on `LocalBrowserChannel.ApplyVerb`

Before executing any verb adapter, `LocalBrowserChannel.ApplyVerb()` constructs a strictly sanitized `PreActSupervisorContext` via `BuildPreActSupervisorContext()` containing only the verb name, actor (`user | agent`), target URL/hostname, boolean selector/index presence indicators, active `ControlBackend`, `EffectiveSupportPermission`, `RunPrivacyMode` (`'EphemeralPayload'`), `TenantOrganizationID`, and redaction markers for sensitive input fields (`FillInput` values are never forwarded). Raw DOM nodes, HTML excerpts, and screenshot pixel buffers never cross the supervisor boundary. `LocalBrowserChannel` captures the authorization epoch before supervision, tracks page-read supersession across `GetPageContext`, `GetPageText`, and `DescribePage` (rejecting stale completions after snapshot clear, newer page commit, or adapter swap), passes a downgrade-aware `BrowserExecutionGuard` to adapters, revalidates `SupportPermissionLadder`, exposure restrictions, and originating tab/page identity (`ExpectedTabId`, normalized `ExpectedUrl`, `IsCancelled`, `IsCompletionCancelled`), and both `ChromeDebuggerBrowserAdapter` and `ContentScriptBrowserAdapter` enforce page identity via `IsExecutionIdentityBlocked` (`ExecutionGuardHelper`) while preserving `mouseReleased` and `keyUp` cleanup for already-dispatched CDP presses.

## Related Guides

- [Browser Extension Guide](../../../guides/BROWSER_EXTENSION_GUIDE.md)
- [Remote Browser Guide](../../../guides/REMOTE_BROWSER_GUIDE.md)
