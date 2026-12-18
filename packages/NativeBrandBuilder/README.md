# `@memberjunction/native-brand-builder` (`mj-native-brand`)

White-label native app build factory CLI for stamping **MemberJunction MobileApp** (Expo / React Native) and **MemberJunction DesktopApp** (Electron) from a single declarative `brand-app.config.json` with **zero edits to MJ Core**.

## Commands

### 1. Validate a brand config

```bash
mj-native-brand validate examples/acme-member-hub/brand-app.config.json
```

### 2. Optionally sync palette, radius, typography & logos from MJAPI (`MJ: Brand Kits` / `GET /auth/login-screen`)

```bash
mj-native-brand sync-brand-kit examples/acme-member-hub/brand-app.config.json --api https://api.acme-assoc.org
```

### 3. Stamp icons, splash screens, desktop `.icns`/`.ico`/tray templates, OpenApp L3 manifests, and `brand-stamped.json`

```bash
mj-native-brand stamp examples/acme-member-hub/brand-app.config.json --target all --out /tmp/acme-stamp
```

### 4. Consume in `MobileApp` and `DesktopApp`

```bash
# Expo / React Native (MobileApp)
MJ_BRAND_CONFIG=/tmp/acme-stamp/brand-stamped.json npx expo config --json

# Electron (DesktopApp)
MJ_BRAND_CONFIG=/tmp/acme-stamp/brand-stamped.json pnpm --filter @memberjunction/desktop-app run dist:mac -- --dir
```

## Schema

JSON Schema Draft 2020-12: [`schemas/native-brand-app.v1.schema.json`](./schemas/native-brand-app.v1.schema.json).

## 3-Tier Distribution Model (ADR-5)

- `container`: Default multi-tenant MJ container app + runtime `GET /auth/login-screen` hydration.
- `abm-private`: Apple Business Manager Custom Apps + Managed Google Play Private Apps.
- `client-store`: Dedicated public listings published under the client's own Apple Developer / Google Play accounts.
