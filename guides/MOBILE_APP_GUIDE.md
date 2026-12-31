# MemberJunction Mobile App Guide

Comprehensive architecture, L0 reuse, authentication, Hermes bundle budget, and local development guide for **`@memberjunction/mobile-app`** (`packages/MobileApp/`).

> Looking to surface your own MJ Application inside the mobile shell without forking? See the companion **[Building Applications Hosted in the MJ Mobile App](MOBILE_APP_HOSTING_GUIDE.md)** guide.
> For cross-layer UI boundaries (`L0`–`L5`), see **[UI Layering Guide](UI_LAYERING_GUIDE.md)**.

---

## 1. Architecture Overview

`packages/MobileApp` is a React Native companion app (**Expo SDK 54 / React Native 0.81.5 / React 19.1 / Expo Router 6**) running on **Hermes** with New Architecture enabled (`newArchEnabled: true`). Every screen talks directly to MJAPI over the shared `@memberjunction/*` TypeScript core (`Metadata`, `RunView`, `RunQuery`, `GetEntityObject`, `IRemoteOperationProvider`, `GraphQLDataProvider`).

```mermaid
flowchart TD
    Shell["L5 Mobile Shell (Expo Router 6 + MJProviderRoot)"]
    Inbox["Inbox | Calendar | Scheduling Switcher"]
    Stores["Reactive Stores (MobileInboxStore · MobileCalendarStore · MobileSchedulingStore)"]
    L0["Shared L0 Pure-TS Cores (@memberjunction/inbox-core · @memberjunction/calendar-core)"]
    Prefs["UserInfoEngine.Instance (MJ: User Settings / Inbox/UserSettings)"]
    API["MJAPI GraphQL + Remote Operations (Calendar.* · Inbox.*)"]

    Shell --> Inbox
    Inbox --> Stores
    Stores --> L0
    Stores --> Prefs
    Stores --> API
```

### Shared L0 Engines (Zero Duplication)

Following **[`UI_LAYERING_GUIDE.md`](UI_LAYERING_GUIDE.md)**, MobileApp never re-implements calendar math, conflict detection, caching, or user-settings parsing in React Native. Instead, it imports canonical L0 pure-TypeScript engines directly:

| Package | Shared L0 Primitives Consumed on Mobile |
|---|---|
| `@memberjunction/calendar-core` | `CalendarWindowCache`, `BuildCalendarCacheScopeKey`, `ComputeAdjacentPrefetchWindows`, `ComputeCalendarVisibleWindow`, `ComputeFetchWindowForMode`, `LayoutTimedEventsForDay`, `BuildAgendaDayGroups`, `BuildMiniMonthGrid`, `ComputeMyDaySummary`, `ComputeCurrentTimePercent`, `CalendarPlacementEngine`, `DetectEventConflicts`, `ComputeSuggestedTimeSlots`, `ValidateSafeMeetingJoinUrl`, `ResolveCalendarFeatureVisibility` |
| `@memberjunction/inbox-core` | `INBOX_USER_SETTINGS_KEY`, `ParseInboxUserSettings`, `SerializeInboxUserSettings`, `NormalizeMeetingInvite`, `InboxUserSettings`, `InboxDensity`, `InboxViewKey` |
| `@memberjunction/ui-primitives-core` | Native RN bindings (`@memberjunction/ui-primitives-core/react-native`) and semantic theme tokens |
| `@memberjunction/markdown-core` | Native AST markdown rendering without WebView overhead |
| `@memberjunction/conversations-runtime` | AI agent chat timeline, mentions, and streaming state |
| `@memberjunction/livekit-room-core` | Server-bridged realtime voice and room state controller |

---

## 2. Mobile Unified Inbox, Calendar & Scheduling

### Single 3-Way Switcher (`Inbox | Calendar | Scheduling`)

`MobileInboxScreen` (`packages/MobileApp/src/inbox/MobileInboxScreen.tsx`) presents **one clean top-level segmented switcher** across **Inbox**, **Calendar**, and **Scheduling** — with zero redundant stacked navigation strips:

- **Inbox (`MobileInboxScreen` + `MobileInboxStore`):**
  - Connects to real `'MJ: Inbox Threads'` + `'MJ: Inbox Messages'` when installed on the tenant, with transparent fallback to `'MJ: User Notifications'` (and an inline `Inbox | Alerts` toggle when both exist).
  - Native swipe trays (`MobileInboxSwipeRow`) for **Read/Snooze** (right swipe) and **Star/Archive** (left swipe), backed by a store-owned 10-second Undo timer (`SubscribeInboxBackgroundFlush` flushes armed commits when backgrounding).
  - Filter chips (`All`, `Unread`, `Outlook`, `Teams`, `Slack`, `Shared`, `External`), **Attachments** filter toggle (`HasAttachmentsOnly`), and **Compact / Comfortable** row density toggle (`Density`).
  - Collapsible **Today / Up Next** strip (`MobileInboxTodayStrip`) with strict `https:`-validated 1-tap meeting Join (`ValidateSafeMeetingJoinUrl`).
  - Pull-up **Connected Records** sheet (`MobileConnectedRecordsSheet`) and inline Meeting Invite RSVP + live cross-calendar conflict check (`MobileThreadInviteAndAttachments`).
  - **Zero-Agent-Coupling:** renders 0 px of AI chrome unless an optional AI extension is explicitly enabled.

- **Calendar (`MobileCalendarScreen` + `MobileCalendarStore`):**
  - Supports **Agenda, Day, Week, and Month** views powered by `@memberjunction/calendar-core`.
  - **Crisp 30-min / short event rendering:** On the 60 px/hr Day & Week time grid, timed blocks with `DurationMinutes <= 35` render on a **single crisp horizontal line** (`Subject` + compact start clock) with zero vertical clipping; longer blocks stack title and metadata cleanly.
  - Current-time indicator (`ComputeCurrentTimePercent`), 5-day workweek strip, per-source visibility filter chips, read-only Meeting Prep Dossier bottom sheet (`MobileCalendarEventSheet`), and lossless Create/Edit modal (`MobileCreateEventModal`).
  - Also available as an opt-in dedicated bottom tab via `MJCalendarMobilePlugin` (`BrandManifest.capabilities.enabledModules`).

- **Scheduling (`MobileSchedulingScreen` + `MobileSchedulingStore`):**
  - **100% live data (zero demo or mock fixtures):**
    - Queries **`'MJ: Scheduling Event Types'`** (`OwnerUserID = CurrentUser.ID AND Status = 'Published'`) via `RunView` and constructs public `/book/:profileSlug/:eventSlug` URLs with 1-tap **Copy Link** (`expo-clipboard`, primary action leftmost) and native **Share** (`Share.share`).
    - **Required public booking base URL (`EXPO_PUBLIC_MJ_API_BASE_URL`):** Public booking URLs are built strictly from `EXPO_PUBLIC_MJ_API_BASE_URL` (including any custom `MJAPI_BASE_PATH` prefix) and are **never** derived from `EXPO_PUBLIC_MJ_GRAPHQL_URL`. When `EXPO_PUBLIC_MJ_API_BASE_URL` is unset, MobileApp hides the **Copy Link** and **Share** buttons and displays a configuration hint so external invitees never receive a 404 link.
    - Calls **`Inbox.GetUnifiedAvailability`** (`InboxGetUnifiedAvailabilityOperation`) via `IRemoteOperationProvider.RouteOperation` with caller IANA timezone, selected date, and duration (`15m | 30m | 45m | 60m`) to display connected calendar health pills and tap-to-copy ranked open meeting slots.
  - Displays clear, honest empty states when the user has no published booking links or no connected calendars.

---

## 3. Smart Calendar Window Caching (`CalendarWindowCache`)

`MobileCalendarStore` (`packages/MobileApp/src/calendar/calendar-store.ts`) instantiates an **instance-scoped in-memory `CalendarWindowCache`** from `@memberjunction/calendar-core`:

1. **Per-user & per-source scope isolation:** Cache keys are built via `BuildCalendarCacheScopeKey({ UserID, AccountIDs, CalendarSourceIDs })` so toggling accounts or switching users can never serve mismatched events.
2. **Instant prev/next navigation:** Tapping previous/next day, week, or month checks `windowCache.GetCoveredEvents(scopeKey, startMs, endMs)` first. Warm hits publish immediately with zero network latency.
3. **Silent debounced adjacent prefetch:** After foreground loads (or cache hits), a short debounced background pass (`120 ms`) computes neighboring windows with `ComputeAdjacentPrefetchWindows(viewMode, startMs, endMs)` and warms them via `windowCache.PrefetchWindow(...)`. Rapid multi-week taps cancel intermediate speculative prefetches automatically.
4. **Mutation & refresh invalidation:**
   - `CreateEvent`, `UpdateEvent`, `CancelEvent`, and confirmed `RespondToEvent` call `windowCache.InvalidateEvent(scopeKey, event, previousEvent)`.
   - Explicit `Refresh()` invalidates the scope and reloads with `BypassCache: true`.
   - Partial/incomplete responses (`IncompleteSources.length > 0`) are never stored as authoritative coverage.
5. **Lifecycle clearing (strictly in-memory):**
   - Unmounting a standalone `MobileCalendarScreen` or top-level `MobileInboxScreen` calls `MobileCalendarStore.Instance.ClearWindowCache()`.
   - Sign-out and workspace/user switches in `MJProviderRoot` (`src/providers/mj-provider.tsx`) call `MobileCalendarStore.Instance.Reset()`, `MobileInboxStore.Instance.Reset()`, and `MobileSchedulingStore.Instance.Reset()`, clearing the cache and bumping monotonic session generations so late in-flight responses are discarded.

---

## 4. Cross-Device User Preferences (`UserInfoEngine`)

Mobile Inbox and Calendar user preferences are persisted exclusively in **`MJ: User Settings`** via **`UserInfoEngine.Instance`** under canonical `INBOX_USER_SETTINGS_KEY` (`'Inbox/UserSettings'`) — **never** `AsyncStorage` or `localStorage`:

- **Service:** `packages/MobileApp/src/data/services/mobile-inbox-user-settings.ts`
- **Synced fields:**
  - `Stream.UnreadOnly`
  - `Stream.HasAttachmentsOnly`
  - `Stream.ActiveView`
  - `Layout.Density` (`'comfortable' | 'compact'`)
  - `Layout.CalendarViewMode` & `Calendar.ViewMode` (`'agenda' | 'day' | 'week' | 'month'`)
  - `Calendar.HiddenCalendarSourceIDs`
  - `Calendar.SchedulingOpen`
- **Lossless merge & single-writer debounced sync with MJ Explorer:** Every UI preference toggle flows through a per-user single-writer queue (`QueueMobileInboxUserSettingsPatch`) that coalesces rapid toggles and saves via `UserInfoEngine.Instance.SetSettingDebounced(INBOX_USER_SETTINGS_KEY, ...)` (flushed on backgrounding and sign-out) so rapid first-time toggles can never create duplicate `MJ: User Settings` rows. Writes read the latest persisted JSON from `UserInfoEngine.Instance`, parse through `ParseInboxUserSettings`, merge only changed mobile fields via `MergeMobileInboxCalendarPrefs`, and serialize via `SerializeInboxUserSettings`. Desktop-only settings (pane widths, triage steering, undo-send delay, auto-mark-read dwell) and desktop folder views (`sent`, `archive`, `starred`, etc.) remain completely intact.

---

## 5. Authentication & OAuth Model

Three authentication paths are supported in `src/providers/mj-provider.tsx` (zero hardcoded tenant IDs, client IDs, or private hosts):

1. **Auth0 Native OAuth + PKCE** (`EXPO_PUBLIC_AUTH0_DOMAIN`, `EXPO_PUBLIC_AUTH0_CLIENT_ID`) — redirect URI `memberjunction://auth`, rotating refresh tokens stored in hardware-backed `expo-secure-store`.
2. **Microsoft Entra ID / MSAL PKCE** (`EXPO_PUBLIC_MSAL_TENANT_ID`, `EXPO_PUBLIC_MSAL_CLIENT_ID`) — redirect URI `memberjunction://auth`, `offline_access` + `openid` + `profile` always unioned.
3. **Dev JWT fallback** (`EXPO_PUBLIC_MJ_DEV_JWT` or Developer Options on login screen) — local development only, unset in CI and production.

When MJAPI exposes `GET /auth/providers`, `ResolveLoginAuthOptions` prefers the build-time native `clientId` when the catalog entry matches the build-time tenant (so mobile uses the Native app with `memberjunction://auth` rather than Explorer's web SPA client) and falls back to catalog values for third-party discovered workspaces.

---

## 6. Hermes Bundle Budget (`< 15 MB` Hard Gate)

MobileApp enforces a strict Hermes bytecode (`.hbc`) bundle size budget (ADR-3):

- **Target:** `< 12.0 MB` per platform (iOS & Android)
- **Warn:** `12.0 MB – 15.0 MB`
- **Hard fail:** `>= 15.0 MB`

How the budget is maintained:
- **`src/config/metro-bundle-diet.cjs`** declares a documented `STUB_MANIFEST` stripping server-only and desktop-only transitive modules (Zod entity schemas, spreadsheet/deck/office engines, generated server remote-operation classes, server AI provider bases) while preserving all generated entity subclasses and runtime engines.
- Because `generated/remote_operations.js` is excluded from Hermes, mobile data services (`mobile-calendar.ts`, `mobile-scheduling.ts`, `mobile-inbox-context.ts`, `unified-inbox.ts`) invoke MJAPI Remote Operations directly via `IRemoteOperationProvider.RouteOperation('<OperationName>', payload)`.
- Heavy interactive `ComponentSpec` artifacts execute lazily inside the sandboxed `DomComponentHost` WebView (`src/interactive/dom-host/`), keeping Babel Standalone and large chart/spreadsheet libraries out of Hermes.

Verify bundle size locally or in CI:

```bash
cd packages/MobileApp
npx expo export --platform ios --platform android
pnpm run check:bundle-budget
node scripts/verify-mobile-preview.mjs --json --require-bundle
```

---

## 7. Local Development & Testing with Expo Metro

### Prerequisites
- Node 22+ and `pnpm` (always run `pnpm install` at the repository root)
- Running MJAPI (default `http://localhost:4000/graphql` on iOS Simulator, `http://10.0.2.2:4000/graphql` on Android Emulator)
- Copy `packages/MobileApp/.env.example` to `packages/MobileApp/.env` and configure your MJAPI URL, OAuth provider, and (if using Mobile Scheduling Copy/Share booking links) `EXPO_PUBLIC_MJ_API_BASE_URL` (including any `MJAPI_BASE_PATH` prefix)

### Daily Commands

```bash
# 1. Install dependencies & build workspace upstream packages (from repo root)
pnpm install
npx turbo run build --filter=@memberjunction/mobile-app^...

# 2. Launch Expo Metro dev server
cd packages/MobileApp
pnpm run start       # Metro bundler (press 'i' for iOS Simulator, 'a' for Android Emulator)
pnpm run ios         # Native iOS Simulator build + launch
pnpm run android     # Native Android Emulator build + launch

# 3. Verification suites
pnpm test            # Vitest unit & component suite
pnpm run typecheck   # tsc --noEmit (0 errors required)
pnpm run lint        # expo lint
```

### E2E & Integration Suites
- **Maestro E2E flows:** `packages/MobileApp/.maestro/01-boot-smoke.yaml` through `09-dashboard-composer.yaml`
- **Live integration tests:** `MJ_TEST_JWT=<token> pnpm run test:integration`

---

## Related Guides

- [Building Applications Hosted in the MJ Mobile App](MOBILE_APP_HOSTING_GUIDE.md)
- [UI Layering Guide (`L0`–`L5`)](UI_LAYERING_GUIDE.md)
- [Unified Inbox Guide](UNIFIED_INBOX_GUIDE.md)
- [Remote Operations Guide](REMOTE_OPERATIONS_GUIDE.md)
- [`packages/MobileApp/README.md`](../packages/MobileApp/README.md)
