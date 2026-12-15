# `@memberjunction/browser-extension-host`

Manifest V3 Chrome Extension Host entry points (`service-worker.ts`, `content-script.ts`, `offscreen-audio.ts`, `sidepanel-bootstrap.ts`, and `manifest.template.json`) for the MemberJunction Browser Extension architecture.

---

## Architecture Overview

```mermaid
flowchart LR
    WEB["MJ Central / MJ Explorer"] -- "externally_connectable" --> SW["ExtensionServiceWorkerRuntime"]
    SW --> OA["ExtensionOffscreenAudioDaemon (0ms Topology A)"]
    SW --> SP["ExtensionSidePanelController (Side Panel)"]
    SW -- "Mode 1 (content-script) / Mode 2 (debugger-cdp)" --> CS["ExtensionContentScriptRuntime"]
    CS --> CM["Shadow-DOM CoachMarkOverlayRenderer"]
```

---

## Manifest V3 Zero-Banner Permission Model

By default, `"debugger"` is placed in `"optional_permissions"` inside `manifest.template.json`:

```json
{
  "permissions": ["sidePanel", "activeTab", "scripting", "storage", "offscreen", "tabs", "identity"],
  "optional_permissions": ["debugger"]
}
```
> `"identity"` is included for Chromium builds when `BrandProfile.UseChromeIdentityRedirect !== false` and omitted when configured to use non-identity popup fallback (`UseChromeIdentityRedirect: false`).

- **Mode 1 (`'content-script'`, Recommended Default)** runs 100% cleanly on install with **zero Chrome debugger banner**.
- **Mode 2 (`'debugger-cdp'`, Power Mode)** and **Mode 3 (`'auto'`)** request `"debugger"` permission on-demand via `ChromeDebuggerServiceWorkerTransport` only when trusted hardware input or closed Shadow DOM piercing is required.

---

## Entry Points

| Module | Class / Function | Responsibility |
| --- | --- | --- |
| `src/content-script.ts` | `ExtensionContentScriptRuntime`, `BootstrapContentScript` | Bootstraps `InPageContentScriptExecutor` + `CoachMarkOverlayRenderer` + `SensitivePageGuard` in active tabs and watches SPA URL transitions |
| `src/service-worker.ts` | `ExtensionServiceWorkerRuntime`, `ChromeDebuggerServiceWorkerTransport` | Handles `externally_connectable` handoffs, Side Panel opening, Offscreen Audio lifecycle, and CDP 1.3 attachment |
| `src/offscreen-audio.ts` | `ExtensionOffscreenAudioDaemon` | Persistent Offscreen Document daemon for Topology A 0ms zero-blip voice & text transitions across tab navigations |
| `src/sidepanel-bootstrap.ts` | `ExtensionSidePanelController` | Hydrates brand theme (`mj-copilot`, `acme-assist`, `northwind-portal`, `contoso-ops`) and connects `LocalBrowserChannel`, MDM policy precedence, `SupportPermissionLadder`, `PreActSupervisorHook`, and `BrowserContextEngine` |

---

## White-Label Side Panel, OAuth Discovery & MDM Enforcement

### White-Label OAuth PKCE & MJAPI Discovery (`sidepanel-root.component.ts`)

- Authenticates using `BrandProfile.OAuthProviders`, `UseChromeIdentityRedirect` (`chrome.identity.getRedirectURL()` + `chrome.identity.launchWebAuthFlow()`), and runtime `/auth/providers` discovery against the active server URL with zero hardcoded development tenant domains or localhost client IDs; filters unusable or whitespace-only provider entries before rendering and invalidates displayed conversation state whenever the authentication generation changes, retrying lightweight conversation hydration until a matching parent conversation row is returned.
- Renders `BrandProfile.HeaderLogoUrl` inside `.mj-brand-mark` with an automatic uppercase initials fallback styled with `--mj-*` CSS design tokens.
- Parameterizes all UI portal and workspace references using `BrandProfile.PortalDisplayName` and `BrandProfile.PlatformDisplayName`.
- Persists per-domain control backend, exposure, and support permission preferences via `DomainPolicyPreferencesStore` (`UserInfoEngine.Instance`) without using `localStorage`, reconciling preferences on sign-in and invalidating cached scopes on sign-out.
- Preserves active guided playbook step progress during expected cross-site `Navigate` transitions while definitively resetting on unrelated navigations, playbook selection changes, unavailable tabs, and permission downgrades.

### Dynamic Brand Hydration (`service-worker.ts`)

`ExtensionServiceWorkerRuntime` imports `brand-config.js` (`HydrateFromBrandConfig()`) and reads `globalThis.__MJ_EXTENSION_BRAND_PROFILE__` and `chrome.runtime.getManifest().version`, ensuring zero hardcoded brand slugs or version constants. External session handoffs and `MJ_EXT_HOST_SYNC` updates are persisted exclusively by the service worker into `mj_ext_handoff_session` (`chrome.storage.local`) with monotonic `HandoffGeneration` tags and `RunPrivacyMode` normalized (`'EphemeralPayload'` by default); rejected writes do not replay stale cached sessions, `MJ_EXT_HANDOFF_COMMITTED` serves as the authoritative publication channel alongside generation-aware bootstrap ordering, and rollback cleanup (`MJ_EXT_HANDOFF_ROLLED_BACK`) is distinguished from genuine session removal (`MJ_EXT_SIGN_OUT`) so preexisting authenticated panels survive rolled-back handoffs while peer panels clear cleanly on sign-out.

### Enterprise MDM, Permission Ladder & Pre-Act Supervisor (`sidepanel-bootstrap.ts`)

- Reads Chromium `chrome.storage.managed` policies (`LockedServerUrl`, `AllowedServerUrls`, `LockedSupportPermissionCeiling`, `LockedExposureCeiling`, `TenantOrganizationID`) and monitors `chrome.storage.onChanged` for policy updates.
- Enforces `ControlModeCascade`, `SupportPermissionLadder`, zero-DOM `PreActSupervisorHook`, and window/active-tab-scoped originating page guards (`ExpectedTabId`, `ExpectedUrl`, intentional navigation completion checks) across all grounded UI actions, interactive tool bridges, playbook steps, and content-script reinjection retries on `LocalBrowserChannel.ApplyVerb()`.

