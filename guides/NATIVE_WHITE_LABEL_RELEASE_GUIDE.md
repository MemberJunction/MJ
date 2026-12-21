# Native White-Label Release & Multi-Brand CI/CD Guide

This guide is the operator runbook for packaging, signing, notarizing, publishing, and rolling back white-label **MemberJunction MobileApp** (iOS & Android via Expo / React Native) and **MemberJunction DesktopApp** (macOS, Windows, and Linux via Electron) builds from a single declarative `brand-app.config.json` — with **zero edits to MJ Core** and **zero client configs committed to public `MemberJunction/MJ`**.

---

## Architecture Overview

White-label native releases compose three pieces:

1. **Build-time stamping (`@memberjunction/native-brand-builder` / `mj-native-brand`)** — Validates `brand-app.config.json`, optionally syncs palette/logos from `MJ: Brand Kits`, generates resized icons/splash/tray assets and fallback `@memberjunction/theme-engine` CSS, and emits `brand-stamped.json` consumed by [`packages/MobileApp/app.config.ts`](../packages/MobileApp/app.config.ts) and [`packages/DesktopApp/electron-builder.config.mjs`](../packages/DesktopApp/electron-builder.config.mjs).
2. **Runtime brand hydration & version gating** — Both native apps fetch `GET /auth/login-screen?appSlug=<slug>` and `GET /client-version-policy?platform=<os>&appSlug=<slug>&currentVersion=<semver>` on boot to apply live ThemeEngine tokens/logos and enforce `minSupportedVersion` when needed.
3. **Reusable multi-brand CI/CD pipeline (`.github/workflows/native-brand-release.yml`)** — Runs via `workflow_dispatch` (for in-repo dry runs and core releases) or reusable `workflow_call` from a **private downstream brand repository** so client configs, brand artwork, and store credentials stay strictly private.

```mermaid
flowchart LR
    Repo["Private Brand Repo<br/>(brand-app.config.json + SVGs + Secrets)"] -->|workflow_call| WF[".github/workflows/native-brand-release.yml"]
    WF --> Plan["1. validate-and-plan<br/>mj-native-brand validate + stamp preflight"]
    Plan --> Mobile["2. mobile-release (ubuntu-latest)<br/>expo config + <15 MB gate + EAS Update / Build & Submit"]
    Plan --> Desktop["3. desktop-release matrix<br/>macos-latest · windows-latest · ubuntu-latest<br/>electron-builder + sign/notarize + isolated feed"]
    Mobile --> Summary["4. release-summary"]
    Desktop --> Summary
```

---

## 1. Creating a New `brand-app.config.json`

Start from the brand-neutral reference example in [`packages/NativeBrandBuilder/examples/acme-member-hub/brand-app.config.json`](../packages/NativeBrandBuilder/examples/acme-member-hub/brand-app.config.json), validated against JSON Schema Draft 2020-12 ([`packages/NativeBrandBuilder/schemas/native-brand-app.v1.schema.json`](../packages/NativeBrandBuilder/schemas/native-brand-app.v1.schema.json)):

```json
{
  "$schema": "https://memberjunction.org/schemas/native-brand-app.v1.json",
  "slug": "acme-member-hub",
  "displayName": "Acme Member Hub",
  "brandKitId": null,
  "distributionTier": "client-store",
  "api": {
    "defaultServerUrl": "https://api.acme-assoc.org",
    "allowServerSwitching": false,
    "authDiscoveryMode": "catalog"
  },
  "identity": {
    "urlScheme": "acmemembers",
    "associatedDomains": ["app.acme-assoc.org"],
    "ios": {
      "bundleIdentifier": "org.acmeassoc.members",
      "appleTeamId": "ACME123456",
      "appStoreId": "1234567890"
    },
    "android": {
      "package": "org.acmeassoc.members"
    },
    "desktop": {
      "appId": "org.acmeassoc.desktop",
      "productName": "Acme Member Hub",
      "executableName": "acme-member-hub",
      "linuxDesktopName": "Acme Member Hub"
    }
  },
  "assets": {
    "iconSourceSvgOrPng": "./icon.svg",
    "adaptiveForeground": "./adaptive-fg.svg",
    "splashBackgroundColor": "#0F2A44",
    "trayTemplateIcon": "./trayTemplate.svg"
  },
  "themeFallback": {
    "primary": "#0F2A44",
    "accent": "#E86F3A",
    "neutralChroma": 0.025,
    "radius": 10
  },
  "capabilities": {
    "tabs": ["home", "chats", "apps", "you"],
    "desktopControlEnabled": false,
    "realtimeVoiceEnabled": true,
    "wearables": {
      "watchOS": false,
      "wearOS": false,
      "carPlay": false,
      "androidAuto": false
    }
  },
  "updates": {
    "mobileChannel": "acme-member-hub-prod",
    "easProjectId": "11111111-2222-4333-8444-555555555555",
    "desktopFeedUrl": "https://updates.acme-assoc.org/desktop",
    "desktopChannel": "latest"
  },
  "openApps": []
}
```

### Brand Isolation Rules

- **Unique bundle / package / app IDs** — Every Tier 2 and Tier 3 brand must own distinct `identity.ios.bundleIdentifier`, `identity.android.package`, `identity.desktop.appId`, and `identity.urlScheme` values.
- **Isolated update channels** — `updates.mobileChannel` defaults to `<slug>-prod` (e.g., `acme-member-hub-prod`). Never share an Expo Updates channel or a `desktopFeedUrl` prefix across two different brands.
- **Explicit EAS project binding** — Live `--non-interactive` EAS Update and EAS Build runs require `extra.eas.projectId`. Set `updates.easProjectId` in `brand-app.config.json` (or supply the `EAS_PROJECT_ID` secret mapped to `MJ_EAS_PROJECT_ID`). Only `ota-only` self-hosted Expo Updates runs (`EXPO_UPDATES_SELF_HOSTED_URL`) and `dry_run: true` runs may omit it.
- **Fingerprint runtime compatibility** — `packages/MobileApp/app.config.ts` locks `runtimeVersion: { policy: "fingerprint" }` so OTA JS updates only reach binaries whose native modules match the bundle's native fingerprint.
- **Keep client brand configs out of `MemberJunction/MJ`** — Store production brand configs and source artwork in a private brand repository (for example, `acme-org/acme-native-apps`) and invoke `MemberJunction/MJ/.github/workflows/native-brand-release.yml@<pinned-tag>` via `workflow_call`.

### Local Validation & Stamping Dry Run

Before dispatching CI, validate and stamp locally:

```bash
# 1. Build @memberjunction/native-brand-builder
pnpm --filter @memberjunction/native-brand-builder... --if-present run build

# 2. Validate brand-app.config.json against schema + asset checks
node packages/NativeBrandBuilder/dist/cli.js validate \
  packages/NativeBrandBuilder/examples/acme-member-hub/brand-app.config.json --json

# 3. Optional: preview live palette/logo sync from MJAPI
node packages/NativeBrandBuilder/dist/cli.js sync-brand-kit \
  packages/NativeBrandBuilder/examples/acme-member-hub/brand-app.config.json \
  --api https://api.acme-assoc.org --dry-run --json

# 4. Stamp mobile + desktop assets and brand-stamped.json
node packages/NativeBrandBuilder/dist/cli.js stamp \
  packages/NativeBrandBuilder/examples/acme-member-hub/brand-app.config.json \
  --target all --out /tmp/acme-stamp --json

# 5. Inspect resolved Expo config
MJ_BRAND_CONFIG=/tmp/acme-stamp/brand-stamped.json \
  pnpm --filter @memberjunction/mobile-app exec expo config --json

# 6. Verify unsigned DesktopApp directory packaging (dry run)
MJ_BRAND_CONFIG=/tmp/acme-stamp/brand-stamped.json \
  MJ_DESKTOP_SKIP_NOTARIZE=1 \
  pnpm --filter @memberjunction/desktop-app run dist:mac -- --dir --config.mac.identity=null
```

---

## 2. Three-Tier Distribution Model & Compliance Checklist

MemberJunction enforces a strict **3-tier distribution model** so organizations choose the lightest-weight path that fits their audience while staying 100% compliant with **Apple App Store Review Guidelines 4.2.6 (Commercialized Templates / App Generation Services) and 4.3 (Spam)**.

> [!IMPORTANT]
> **Apple Guidelines 4.2.6 & 4.3 Compliance Rule:** Never publish multiple external clients' white-label apps to the public Apple App Store under a single shared vendor Apple Developer account. Public white-label apps MUST be published under each client's **own** Apple Developer account (Tier 3), or distributed privately via Apple Business Manager Custom Apps (Tier 2).

| Tier | `distributionTier` Value | Target Audience | Mobile Distribution | Desktop Distribution | Store Account Ownership |
|---|---|---|---|---|---|
| **Tier 1** | `container` | Rapid onboarding, internal teams, low-overhead portals | Shared multi-tenant MJ container app + installable branded PWA (`manifest.webmanifest`) | Shared MJ Desktop App or brand-specific installer | Platform vendor (shared container); zero per-client store review |
| **Tier 2** | `abm-private` | Enterprise staff, B2B members, managed devices | **Apple Business Manager (ABM) Custom Apps** + **Managed Google Play Private Apps** | Signed installers hosted on brand's isolated `desktopFeedUrl` (or MDM deployment) | Platform vendor or client org enrolled in ABM / Managed Google Play |
| **Tier 3** | `client-store` | Public consumer / association member apps | Public Apple App Store + Public Google Play Store | Signed & notarized installers on brand's isolated `desktopFeedUrl` | **Client-owned** Apple Developer & Google Play accounts (CI granted scoped API key / service account) |

### Tier 1 Checklist (`container` — Container App + Branded PWA)

- [ ] Configure the organization's `MJ: Brand Kits` record and verify `GET /auth/login-screen?appSlug=<slug>` returns the expected palette seeds, logos, and auth providers.
- [ ] Verify the installable responsive web PWA manifest (`manifest.webmanifest`) and safe-area layout on iOS Safari and Android Chrome.
- [ ] Users install the standard MemberJunction container app, enter their organization domain (or deep-link with server URL), and receive runtime brand hydration automatically.
- [ ] In `native-brand-release.yml`, running with `distribution_tier: container` for a non-core bundle ID automatically skips dedicated store binary submission.

### Tier 2 Checklist (`abm-private` — ABM Custom Apps & Managed Google Play Private)

- [ ] **Apple Business Manager (iOS):**
  - [ ] Obtain the client organization's **Apple Business Manager Organization ID** (found under *Settings → Organization Information* in ABM).
  - [ ] In App Store Connect under *Pricing and Availability → App Distribution Methods*, set the app to **Private — Available for private distribution to specific organizations on Apple Business Manager or Apple School Manager** and add the client's ABM Org ID.
  - [ ] Confirm `identity.ios.bundleIdentifier` and `identity.ios.appStoreId` in `brand-app.config.json` match the private App Store Connect record.
  - [ ] Mint an App Store Connect API Key with the **App Manager** role (`ASC_API_KEY_ID`, `ASC_API_KEY_ISSUER_ID`, `.p8`).
  - [ ] Client IT deploys via MDM (Jamf, Intune, Kandji) or distributes ABM redemption codes.
- [ ] **Managed Google Play Private (Android):**
  - [ ] Obtain the client's **Google Workspace / Managed Google Play Organization ID**.
  - [ ] In Google Play Console under *Setup → Advanced Settings → Managed Google Play*, enable **Privately target this app to a list of organizations** and add the client's Organization ID.
  - [ ] Create a Google Cloud service account linked in Play Console with **Release Manager** permissions for this app only; export JSON key (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_B64`).
  - [ ] By default, `native-brand-release.yml` submits `abm-private` Android builds to the `internal` track (override with `google_play_track` if publishing directly to the private `production` track).

### Tier 3 Checklist (`client-store` — Client-Owned App Store & Google Play Accounts)

- [ ] **Client-Owned Apple Developer Account (iOS):**
  - [ ] Client enrolls in the Apple Developer Program under their own legal entity (D-U-N-S number) — complying with Apple Guidelines 4.2.6 and 4.3.
  - [ ] Client creates the App Store Connect app record matching `identity.ios.bundleIdentifier` and records `identity.ios.appleTeamId` and `identity.ios.appStoreId` in `brand-app.config.json`.
  - [ ] Client invites CI automation via an **App Store Connect API Key** (`App Manager` role) — never share a personal Apple ID password or 2FA device.
  - [ ] Client configures privacy policy URL, support URL, App Privacy nutrition labels, and initial store listing metadata in App Store Connect.
- [ ] **Client-Owned Google Play Console Account (Android):**
  - [ ] Client registers their own Google Play Developer Organization account and creates the app matching `identity.android.package`.
  - [ ] Client creates a scoped Google Play Developer API service account (app-level **Release Manager** permission only) and shares the JSON key securely into GitHub Actions Secrets (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_B64`).
  - [ ] Client completes Play Console Data Safety, Content Rating, and Target Audience declarations before the first production rollout.
- [ ] **Universal Links & App Links:**
  - [ ] Host `https://<associatedDomain>/.well-known/apple-app-site-association` (with `<appleTeamId>.<bundleIdentifier>`) and `https://<associatedDomain>/.well-known/assetlinks.json` (with the Play App Signing SHA-256 certificate fingerprint).

---

## 3. Required GitHub Secrets Per Tier

> [!CAUTION]
> **Never commit secrets, `.p8` keys, `.p12` certificates, or Google Play service account JSON files to git.** Store all credentials in **GitHub Repository Secrets** or per-brand **GitHub Environment Secrets** inside the private brand repository.

### Mobile OTA & Expo / EAS Secrets

| Secret | Required For | Notes |
|---|---|---|
| `EXPO_TOKEN` | EAS Update OTA, Tier 2 & Tier 3 EAS Build/Submit | Scoped Expo robot access token (`eas login` → Access Tokens). Not required when `dry_run: true` or when using self-hosted Expo Updates without EAS Build. |
| `EAS_PROJECT_ID` | Optional override for live EAS Update / EAS Build | Mapped to `MJ_EAS_PROJECT_ID`. Overrides `updates.easProjectId` in `brand-app.config.json`; one of the two is required for live `--non-interactive` `eas update` or `eas build` runs. |
| `EXPO_UPDATES_SELF_HOSTED_URL` | Optional self-hosted OTA (ADR-4, `> 10` brands) | Swaps `updates.url` away from `u.expo.dev` to your self-hosted Expo Updates endpoint and activates the static export hook. Can alternatively be passed via the `self_hosted_updates_url` workflow input. |
| `EXPO_UPDATES_S3_URI` | Optional self-hosted OTA upload | Destination bucket/prefix (e.g., `s3://acme-ota/updates`). Uploads `<slug>/<channel>/<sha>/`. |
| `EXPO_UPDATES_S3_ENDPOINT` | Optional Cloudflare R2 / S3-compatible OTA | Omit for AWS S3. |
| `EXPO_UPDATES_AWS_ACCESS_KEY_ID` | Optional self-hosted OTA upload | Scoped strictly to `EXPO_UPDATES_S3_URI`. |
| `EXPO_UPDATES_AWS_SECRET_ACCESS_KEY` | Optional self-hosted OTA upload | Paired with `EXPO_UPDATES_AWS_ACCESS_KEY_ID`. |
| `EXPO_UPDATES_AWS_REGION` | Optional self-hosted OTA upload | Defaults to `us-east-1` (`auto` for R2). |

### Mobile Native Store Submission Secrets (Tier 2 & Tier 3)

| Secret | Tier 1 (`container`) | Tier 2 (`abm-private`) | Tier 3 (`client-store`) | Notes |
|---|---|---|---|---|
| `ASC_API_KEY_ID` | Not used | Required (iOS) | Required (iOS) | 10-character App Store Connect API Key ID. |
| `ASC_API_KEY_ISSUER_ID` | Not used | Required (iOS) | Required (iOS) | App Store Connect Issuer UUID. |
| `ASC_API_KEY_P8_B64` | Not used | Required (iOS) | Required (iOS) | Base64-encoded `.p8` key (`base64 -i AuthKey_XXXX.p8 \| tr -d '\n'`). Decoded to `$RUNNER_TEMP` with `chmod 600` and scrubbed `if: always()`. |
| `ASC_APP_ID` | Not used | Optional | Optional | Overrides `identity.ios.appStoreId` in `brand-app.config.json`. |
| `APPLE_TEAM_ID` | Not used | Optional | Optional | Overrides `identity.ios.appleTeamId`; also used by macOS notarization. |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_B64` | Not used | Required (Android) | Required (Android) | Base64-encoded Play Developer API service account JSON (`base64 -i play-sa.json \| tr -d '\n'`). Scrubbed `if: always()`. |

### Desktop Signing, Notarization & Isolated Update Feed Secrets

| Secret | Platform | Required For | Notes |
|---|---|---|---|
| `MAC_CSC_LINK` | macOS | Live signed builds | Base64-encoded Developer ID Application `.p12` certificate (mapped to `CSC_LINK`). |
| `MAC_CSC_KEY_PASSWORD` | macOS | Live signed builds | Password for `MAC_CSC_LINK` (mapped to `CSC_KEY_PASSWORD`). |
| `APPLE_ID` | macOS | Notarization | Apple ID email consumed by `packages/DesktopApp/build/notarize.mjs`. |
| `APPLE_APP_SPECIFIC_PASSWORD` | macOS | Notarization | App-specific password generated at `appleid.apple.com`. |
| `APPLE_TEAM_ID` | macOS | Notarization | 10-character Apple Developer Team ID. |
| `AZURE_TRUSTED_SIGNING_ENDPOINT` | Windows | Live signed builds | e.g., `https://eus.codesigning.azure.net/`. |
| `AZURE_TRUSTED_SIGNING_ACCOUNT` | Windows | Live signed builds | Azure Trusted Signing account name. |
| `AZURE_TRUSTED_SIGNING_CERT_PROFILE` | Windows | Live signed builds | Certificate profile name. |
| `AZURE_TRUSTED_SIGNING_PUBLISHER` | Windows | Live signed builds | Publisher subject name matching the certificate. |
| `AZURE_TENANT_ID` | Windows | Live signed builds | Microsoft Entra tenant ID. |
| `AZURE_CLIENT_ID` | Windows | Live signed builds | Service principal application ID with `Trusted Signing Certificate Profile Signer` role. |
| `AZURE_CLIENT_SECRET` | Windows | Live signed builds | Service principal client secret. |
| `DESKTOP_FEED_S3_URI` | macOS / Win / Linux | Live publish when `updates.desktopFeedUrl` is set | Brand-isolated S3/R2 destination (e.g., `s3://acme-updates/desktop`). Installers upload first (`immutable`), `*.yml` manifests upload last (`no-cache, max-age=60`). |
| `DESKTOP_FEED_S3_ENDPOINT` | macOS / Win / Linux | Optional Cloudflare R2 / S3-compatible feed | Omit for AWS S3. |
| `DESKTOP_FEED_AWS_ACCESS_KEY_ID` | macOS / Win / Linux | Live publish to `desktopFeedUrl` | Scoped strictly to that brand's bucket prefix. |
| `DESKTOP_FEED_AWS_SECRET_ACCESS_KEY` | macOS / Win / Linux | Live publish to `desktopFeedUrl` | Paired with `DESKTOP_FEED_AWS_ACCESS_KEY_ID`. |
| `DESKTOP_FEED_AWS_REGION` | macOS / Win / Linux | Live publish to `desktopFeedUrl` | Defaults to `us-east-1`. |
| `RELEASE_GH_TOKEN` | macOS / Win / Linux | Live GitHub Releases target (when `updates.desktopFeedUrl` is omitted) | Required (`contents: write`) only when publishing live desktop installers to GitHub Releases instead of `updates.desktopFeedUrl`, because `native-brand-release.yml` runs with least-privilege `permissions: contents: read` so downstream callers work without permission escalation. |
| `MJ_API_TOKEN` | All | Optional `sync_brand_kit: true` | Only needed if syncing private `MJ: Brand Kits` data via authenticated MJAPI endpoint. |

---

## 4. Calling the Reusable Workflow from a Private Brand Repository

Create `.github/workflows/release-acme.yml` inside your **private** brand repository (for example, `acme-org/acme-native-apps`):

```yaml
name: Release Acme Member Hub

on:
  workflow_dispatch:
    inputs:
      release_mode:
        type: choice
        options: [ota-only, native-binary, both]
        default: ota-only
      platforms:
        type: string
        default: ios,android,macos,windows,linux
      dry_run:
        type: boolean
        default: true

jobs:
  release:
    # native-brand-release.yml stays at least-privilege contents:read so private brand repos
    # work out of the box (even with read-only default GITHUB_TOKEN org policies).
    permissions:
      contents: read
    uses: MemberJunction/MJ/.github/workflows/native-brand-release.yml@v6.4.0
    with:
      brand_config_path: brands/acme-member-hub/brand-app.config.json
      platforms: ${{ inputs.platforms }}
      release_mode: ${{ inputs.release_mode }}
      channel: acme-member-hub-prod
      distribution_tier: client-store
      dry_run: ${{ inputs.dry_run }}
      mj_ref: v6.4.0
    secrets:
      EXPO_TOKEN: ${{ secrets.ACME_EXPO_TOKEN }}
      # Optional if updates.easProjectId is already set in brand-app.config.json:
      EAS_PROJECT_ID: ${{ secrets.ACME_EAS_PROJECT_ID }}
      ASC_API_KEY_ID: ${{ secrets.ACME_ASC_API_KEY_ID }}
      ASC_API_KEY_ISSUER_ID: ${{ secrets.ACME_ASC_API_KEY_ISSUER_ID }}
      ASC_API_KEY_P8_B64: ${{ secrets.ACME_ASC_API_KEY_P8_B64 }}
      APPLE_TEAM_ID: ${{ secrets.ACME_APPLE_TEAM_ID }}
      GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_B64: ${{ secrets.ACME_GOOGLE_PLAY_SA_B64 }}
      MAC_CSC_LINK: ${{ secrets.ACME_MAC_CSC_LINK }}
      MAC_CSC_KEY_PASSWORD: ${{ secrets.ACME_MAC_CSC_KEY_PASSWORD }}
      APPLE_ID: ${{ secrets.ACME_APPLE_ID }}
      APPLE_APP_SPECIFIC_PASSWORD: ${{ secrets.ACME_APPLE_APP_SPECIFIC_PASSWORD }}
      AZURE_TRUSTED_SIGNING_ENDPOINT: ${{ secrets.ACME_AZURE_TS_ENDPOINT }}
      AZURE_TRUSTED_SIGNING_ACCOUNT: ${{ secrets.ACME_AZURE_TS_ACCOUNT }}
      AZURE_TRUSTED_SIGNING_CERT_PROFILE: ${{ secrets.ACME_AZURE_TS_PROFILE }}
      AZURE_TRUSTED_SIGNING_PUBLISHER: ${{ secrets.ACME_AZURE_TS_PUBLISHER }}
      AZURE_TENANT_ID: ${{ secrets.ACME_AZURE_TENANT_ID }}
      AZURE_CLIENT_ID: ${{ secrets.ACME_AZURE_CLIENT_ID }}
      AZURE_CLIENT_SECRET: ${{ secrets.ACME_AZURE_CLIENT_SECRET }}
      DESKTOP_FEED_S3_URI: ${{ secrets.ACME_DESKTOP_FEED_S3_URI }}
      DESKTOP_FEED_AWS_ACCESS_KEY_ID: ${{ secrets.ACME_DESKTOP_FEED_AWS_KEY_ID }}
      DESKTOP_FEED_AWS_SECRET_ACCESS_KEY: ${{ secrets.ACME_DESKTOP_FEED_AWS_SECRET }}
```

### What `dry_run: true` Guarantees

When `dry_run` is `true` (the default):
1. Runs `mj-native-brand validate` and `mj-native-brand stamp` for all requested targets.
2. Runs `npx expo config --json` and asserts exact `slug`, `ios.bundleIdentifier`, `android.package`, `runtimeVersion.policy === "fingerprint"`, and `updates.requestHeaders['expo-channel-name']`.
3. Runs `MobileApp` typecheck, Vitest unit tests, and `npx expo export` with the **ADR-3 `< 15 MB` Hermes `.hbc` bundle gate**.
4. Runs `DesktopApp` build, typecheck, Vitest unit tests, and **unsigned `electron-builder --dir`** across the selected OS matrix (`macos-latest`, `windows-latest`, `ubuntu-latest`), verifying `brand-config.json` is stamped into the packaged app stage.
5. **Performs zero publishing** — never invokes `eas update`, `eas build`, `eas submit`, `aws s3 cp`, or GitHub Releases upload.

---

## 5. Self-Update Rollback Runbook

When a released build exhibits a regression in production, follow the platform-specific rollback steps below in order. Because every brand uses isolated channels and feeds, rolling back one brand has **zero blast radius** on any other brand.

### 5.1 Mobile OTA Rollback (EAS Update)

Use this for JS/asset regressions shipped via `release_mode: ota-only` or `both` (takes effect on next app launch, typically `< 60` seconds):

```bash
cd packages/MobileApp

# 1. Inspect recent update groups published to the brand's isolated channel
MJ_BRAND_CONFIG=/path/to/brand-stamped.json \
  npx eas-cli update:list --branch acme-member-hub-prod --limit 10

# 2. Identify the last known-good update group UUID (<KNOWN_GOOD_GROUP_ID>), then republish it
MJ_BRAND_CONFIG=/path/to/brand-stamped.json \
  npx eas-cli update:republish \
    --group <KNOWN_GOOD_GROUP_ID> \
    --destination-channel acme-member-hub-prod \
    --message "Rollback acme-member-hub-prod to known-good group <KNOWN_GOOD_GROUP_ID>" \
    --non-interactive
```

If you need to roll back all devices on that channel back to the embedded binary bundle (zero OTA override):

```bash
MJ_BRAND_CONFIG=/path/to/brand-stamped.json \
  npx eas-cli update:rollback-to-embedded \
    --channel acme-member-hub-prod \
    --platform all \
    --non-interactive
```

**Self-hosted Expo Updates (`EXPO_UPDATES_SELF_HOSTED_URL`) rollback:** Point your manifest server's active release pointer for `(slug, channel, runtimeVersion)` back to the previous immutable `<S3_URI>/<slug>/<channel>/<prev-sha>/` prefix and purge the manifest URL CDN cache.

### 5.2 Desktop Auto-Updater Rollback (`electron-updater` `latest*.yml`)

`native-brand-release.yml` uploads immutable installers (`*.dmg`, `*.zip`, `*.exe`, `*.blockmap`, `*.AppImage`, `*.deb`) with `Cache-Control: public, max-age=31536000, immutable` and mutable channel manifests (`latest-mac.yml`, `latest.yml`, `latest-linux.yml`, `latest-linux-arm64.yml`, and `alpha*.yml`/`beta*.yml` channel manifests generated by `generateUpdatesFilesForAllChannels: true`) with `Cache-Control: no-cache, max-age=60`.

1. **Halt further upgrades immediately** by restoring all previous known-good `*.yml` manifest files from your S3/R2 object version history (or previous GitHub Actions release artifact):

   ```bash
   # Example: restore all known-good channel manifests (latest-mac.yml, latest.yml,
   # latest-linux.yml, latest-linux-arm64.yml, and any alpha*.yml / beta*.yml manifests)
   S3_DEST="s3://acme-updates/desktop"
   shopt -s nullglob
   for manifest_path in ./known-good-manifests/*.yml; do
     manifest="$(basename "${manifest_path}")"
     aws s3 cp "${manifest_path}" "${S3_DEST}/${manifest}" \
       --cache-control "no-cache, max-age=60"
   done
   ```

2. **Purge CDN cache** for `https://updates.acme-assoc.org/desktop/*.yml` (CloudFront / Cloudflare) so checking clients stop downloading the faulty version within seconds.
3. **Remediate clients that already upgraded to the bad version:**
   - By default, `electron-updater` only installs versions strictly newer than the running SemVer (`allowDowngrade = false`).
   - Ship a **hotfix roll-forward** with the next patch version (e.g., `desktop_version: 6.4.2`) containing the reverted commit via `native-brand-release.yml` (`release_mode: native-binary`, `dry_run: false`). Clients already on `6.4.1` immediately auto-update to `6.4.2`.

### 5.3 Emergency Hard-Update Gating (`GET /client-version-policy`)

When a bad native binary has a security issue, broken API contract, or crash that cannot be fixed by OTA alone, use MJAPI's unauthenticated **`GET /client-version-policy`** endpoint to enforce a non-dismissible upgrade modal (`forceUpdate: true`) once the patched binary is live in the App Store / Google Play / desktop feed.

Clients query:

```text
GET /client-version-policy?platform=<ios|android|macos|windows|linux>&appSlug=<slug>&currentVersion=<semver>
```

#### Option A — Zero-Redeploy Environment Override (Fastest Incident Response)

Set `MJ_CLIENT_VERSION_POLICY_JSON` on the brand's MJAPI deployment (scoped per `appSlug` and `platform`) and reload the API service:

```json
{
  "apps": {
    "acme-member-hub": {
      "platforms": {
        "ios": {
          "minSupportedVersion": "6.4.2",
          "updateUrl": "https://apps.apple.com/app/id1234567890",
          "message": "A critical update (6.4.2) is required to continue using Acme Member Hub."
        },
        "android": {
          "minSupportedVersion": "6.4.2",
          "updateUrl": "https://play.google.com/store/apps/details?id=org.acmeassoc.members",
          "message": "A critical update (6.4.2) is required to continue using Acme Member Hub."
        },
        "macos": {
          "minSupportedVersion": "6.4.2",
          "updateUrl": "https://updates.acme-assoc.org/desktop",
          "message": "Please install Acme Member Hub 6.4.2 or newer to continue."
        }
      }
    }
  }
}
```

For single-tenant deployments, flat per-platform environment variables also work immediately:

```bash
MJ_CLIENT_MIN_VERSION_IOS=6.4.2
MJ_CLIENT_UPDATE_URL_IOS=https://apps.apple.com/app/id1234567890
MJ_CLIENT_UPDATE_MESSAGE_IOS="Please update Acme Member Hub to 6.4.2 or newer."
```

#### Option B — Persistent `mj.config.cjs` Policy

```js
module.exports = {
  clientVersionPolicy: {
    apps: {
      'acme-member-hub': {
        default: {
          minSupportedVersion: '6.4.2',
          recommendedVersion: '6.4.2',
          releaseNotesUrl: 'https://docs.acme-assoc.org/releases/6.4.2',
        },
        platforms: {
          ios: { updateUrl: 'https://apps.apple.com/app/id1234567890' },
          android: { updateUrl: 'https://play.google.com/store/apps/details?id=org.acmeassoc.members' },
        },
      },
    },
  },
};
```

#### Verification Before Raising `minSupportedVersion`

Always confirm the target binary is live and downloadable before enforcing `forceUpdate: true`, then smoke-test the live endpoint:

```bash
curl -sS "https://api.acme-assoc.org/client-version-policy?platform=ios&appSlug=acme-member-hub&currentVersion=6.4.1"
# Expected: {"minSupportedVersion":"6.4.2","recommendedVersion":null,"updateUrl":"https://apps.apple.com/app/id1234567890","releaseNotesUrl":null,"forceUpdate":true,"message":"..."}
```

> [!TIP]
> `GET /client-version-policy` fails safe (`forceUpdate: false`) on unknown platforms, malformed SemVer strings, or invalid `MJ_CLIENT_VERSION_POLICY_JSON`, and strips non-`https:`/`itms-apps:`/`market:` URL schemes so a typo cannot lock out users or inject unsafe links.

---

## Related Guides & Package References

- [Mobile App Hosting Guide](MOBILE_APP_HOSTING_GUIDE.md) — React Native host architecture, app slots, and Maestro testing
- [Public-Facing Architecture Guide](PUBLIC_FACING_ARCHITECTURE_GUIDE.md) — Serving `/client-version-policy` behind edge/CDN infrastructure
- [Brand Kits and Brands Guide](BRAND_KITS_AND_BRANDS_GUIDE.md) — Shared branding tokens for white-label clients
- [Chat Extensibility Guide](CHAT_EXTENSIBILITY_GUIDE.md) — Customizing native chat experiences per tenant/app
- [`packages/MobileApp/README.md`](../packages/MobileApp/README.md) — Mobile host package and build scripts
- [`packages/MJAPI/CLAUDE.md`](../packages/MJAPI/CLAUDE.md) — `ApiRoute()` rules for server policy endpoints
