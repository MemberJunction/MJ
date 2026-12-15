# `@memberjunction/browser-extension-builder`

White-Label Brand Stamping Factory (`mj-ext-build` CLI and `ExtensionBrandBuilder` API) for building MemberJunction Browser Extensions across **Chrome**, **Microsoft Edge**, **Firefox**, and **Safari** directly from `mj-sync` metadata rows (`MJ: Brand Kits` + `MJ: Applications.AgentSettings.BrowserExtension`) or brand profile JSON files.

Produces ready-to-load unpacked Manifest V3 directories and store-ready `.zip` packages for:
1. **`mj-copilot`** — *MemberJunction Co-Pilot* (canonical brand defined in MJ Core's `metadata/app-agent-settings/.data-explorer-agent-settings.json` + `metadata/brand-kits/.brand-kits.json`)
2. **Downstream Open App Brands** — *Acme Assist* (`acme-assist`), *Northwind Portal* (`northwind-portal`), *Contoso Ops* (`contoso-ops`), and custom enterprise brands defined in each downstream repository's own `metadata/` folder (`MJ: Brand Kits` + `MJ: Applications`)

---

## Architecture Pipeline

```mermaid
flowchart LR
    META["MJ Metadata Rows (MJ: Brand Kits + MJ: Applications.AgentSettings.BrowserExtension)"] --> ZOD["ExtensionBrandProfileSchema (Zod)"]
    ZOD --> TE["@memberjunction/theme-engine (Derive + EmitOverlayCss)"]
    ZOD --> MF["Multi-Browser Manifest V3 Stamping (chrome | edge | firefox | safari)"]
    TE --> OUT["dist/extensions/<brandSlug>/<browser>/ + .zip"]
    MF --> OUT
```

---

## CLI Usage

```bash
# Build MemberJunction Co-Pilot across Chrome, Edge, Firefox, and Safari from MJ Core metadata/
npx mj-ext-build \
  --metadata-dir ./metadata \
  --app-name "Data Explorer" \
  --browser all \
  --out dist/extensions
```

---

## Programmatic Usage

```typescript
import { ExtensionBrandBuilder } from '@memberjunction/browser-extension-builder';

const builder = new ExtensionBrandBuilder();
const result = builder.BuildFromMetadata({
    MetadataDir: './metadata',
    ApplicationName: 'Data Explorer',
    TargetBrowsers: ['chrome', 'edge', 'firefox', 'safari'],
    OutputRootDir: './dist/extensions',
});

console.log('Primary Unpacked MV3 Extension:', result.PrimaryResult.UnpackedDir);
console.log('Safari Metadata:', result.BrowserResults.safari?.SafariMetadataPath);
```

---

## Icon Rasterization, Chromium MDM Schema & White-Label Brand Stamping

### Multi-Size PNG Icon Rasterizer (`PngIconRasterizer.ts`)

`ExtensionBrandBuilder` rasterizes real uncompressed RGBA PNG assets at `16x16`, `32x32`, `48x48`, and `128x128` dimensions tinted with each brand's `ThemeSeeds.primary` palette (`icons/icon-{16,32,48,128}.png`) rather than writing minimal 1x1 stubs.

### Chromium Enterprise MDM Schema (`managed-schema.json`)

For Chromium targets (`chrome`, `edge`), `ExtensionBrandBuilder` emits a valid `managed-schema.json` and wires `"storage": { "managed_schema": "managed-schema.json" }` into `manifest.json`. The schema declares five managed enterprise policy properties:

- `LockedServerUrl` (`string`)
- `AllowedServerUrls` (`array` of `string`)
- `LockedSupportPermissionCeiling` (`Disabled | SeeOnly | CoBrowseHighlight | ActWithApproval | ActSupervised`)
- `LockedExposureCeiling` (`none | state | pixels`)
- `TenantOrganizationID` (`string`)

### Store Metadata, White-Label OAuth & `brand-config.js`

- Validates `PrivacyPolicyURL`, `SupportURL`, `HomepageURL`, `MinimumChromeVersion`, `HeaderLogoUrl`, `PortalDisplayName`, `PlatformDisplayName`, `OAuthProviders` (rejecting whitespace-only `ClientId` values and trimming OAuth identifiers identically to `@memberjunction/browser-extension-core`), and `UseChromeIdentityRedirect` via Zod `ExtensionBrandProfileSchema`.
- Copies validated extension-relative `HeaderLogoUrl` assets into unpacked builds and `.zip` archives (`BrandSourceDir`, defaulting to `MetadataDir` in `BuildFromMetadata()`), requiring configured source assets to exist on every build while allowing output-only fallback solely for icons rasterized during the current build, and preserving `https://`, `http://`, `data:`, and `chrome-extension://` URLs.
- Stamps `homepage_url` and `minimum_chrome_version` directly into `manifest.json` when configured.
- Emits `brand-config.js` setting `globalThis.__MJ_EXTENSION_BRAND_PROFILE__` and imports `./brand-config.js` from `service-worker.js` so runtime metadata, serialized handoff ordering across external handoffs and `MJ_EXT_HOST_SYNC`, storage-failure-safe durable generation recovery (including `chrome.runtime.lastError` handling and retry before committing), rollback-distinct cleanup (`MJ_EXT_HANDOFF_ROLLED_BACK`), durable handoff acknowledgments, and version values stay brand-agnostic and authoritative.

