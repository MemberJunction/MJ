# MemberJunction Notifications & Unified Inbox Guide

> **The authoritative architecture and developer reference for MemberJunction's end-to-end Notifications platform** — from server-side `NotificationEngine` multi-channel delivery and Brand Kit email wrapping to the Unified Inbox `Needs you` contract, custom L0/Angular notification cards, pluggable `bizapps-tasks` approval detail plugins, and native OS notifications across Web Push, Electron Desktop, and Mobile (APNs/FCM).

Read this guide before creating a new notification type, emitting user alerts from server code, building a custom Unified Inbox notification card, plugging domain approval context into `bizapps-tasks`, or wiring OS-level push notifications.

---

## Table of Contents

1. [Overview & Architecture](#1-overview--architecture)
2. [Database Schema & Entities](#2-database-schema--entities)
3. [All 14 Core MJ Notification Types — Complete Reference](#3-all-14-core-mj-notification-types--complete-reference)
4. [Unified Inbox Integration & Provider-Agnostic `Needs you`](#4-unified-inbox-integration--provider-agnostic-needs-you)
5. [Building Custom Notification Cards & Pluggable Approval Plugins](#5-building-custom-notification-cards--pluggable-approval-plugins)
6. [Standout Downstream BizApp Examples (Live MJ Explorer Proofs)](#6-standout-downstream-bizapp-examples-live-mj-explorer-proofs)
7. [Internal `NotificationEngine` vs. External `CommunicationEngine` Boundary & Anti-Patterns](#7-internal-notificationengine-vs-external-communicationengine-boundary--anti-patterns)
8. [Native OS Notifications (Web Push, Electron Tray, Mobile APNs/FCM), Privacy Floors & Quiet Hours](#8-native-os-notifications-web-push-electron-tray-mobile-apnsfcm-privacy-floors--quiet-hours)
9. [Admin Notification Channels & Outbound Setup](#9-admin-notification-channels--outbound-setup)

---

## 1. Overview & Architecture

MemberJunction treats notifications as a **single, metadata-driven, multi-channel pipeline** anchored by [`NotificationEngine`](../packages/Communication/notifications/src/NotificationEngine.ts) (`@memberjunction/notifications`) on the server and **Unified Inbox** (`@memberjunction/notifications-core`, `@memberjunction/ng-notifications`, `@memberjunction/inbox-core`, `@memberjunction/ng-inbox-workspace`) in the client.

Every internal alert — whether raised by an AI agent awaiting human sign-off, a scheduled job failure, a resource share, a task approval in `bizapps-tasks`, or a domain workflow in any Open App — flows through the same engine, respects the same channel precedence cascade, renders through the same provider-agnostic `Needs you` contract, and settles cleanly when resolved via `ActionCompletedAt`.

```mermaid
flowchart LR
  subgraph Producers["Producers (Server-Side Only)"]
    CORE["MJ Core Services<br/>(Agents, Shares, Mentions, Jobs, Routines, Canon)"]
    BIZ["Downstream BizApps & Open Apps<br/>(Tasks, Planning, Credentialing, Marketplace, ...)"]
  end

  subgraph Engine["NotificationEngine (@memberjunction/notifications)"]
    RES["Channel Resolution Cascade<br/>Locked Scoped Deny → User Pref → Scoped Config → Type Default → Caller Ceiling"]
    TGT["Scoped Channel Targets<br/>(MJ: Scoped Notification Targets)"]
  end

  subgraph Channels["Multi-Channel Delivery"]
    INAPP["In-App Row<br/>MJ: User Notifications<br/>+ UserNotificationPushBridge WS"]
    EMAIL["Branded Email<br/>BrandKitEngine + 600px HTML<br/>+ X-MJ-Notification-ID / HMAC"]
    CHAT["Chat Apps<br/>Teams & Slack DMs / Channels<br/>(RegisterMessagingSender)"]
    SMS["SMS Failover Chain<br/>(e.g., Telnyx → Twilio)"]
    PUSH["Mobile & Web Push<br/>MJ: User Push Devices<br/>(Expo APNs/FCM, WebPush SW)"]
    DESK["Desktop OS & Tray<br/>Electron Notification + Badge<br/>(OSNotificationService / forced desktopOS)"]
  end

  subgraph Inbox["Unified Inbox & Settlement Loop"]
    FEED["Unified Inbox Feed<br/>PartitionNeedsYouThreads:<br/>NeedsAction && !ActionCompletedAt"]
    CARD["Reading Pane Card Host<br/>BaseNotificationCardComponent<br/>or L0/L1 DefaultNotificationCardRegistry"]
    SETTLE["ActionCompletedAt Settlement<br/>(Domain mutation / inline card action<br/>stamps ActionCompletedAt → leaves Needs you)"]
  end

  CORE --> RES
  BIZ --> RES
  CORE --> TGT
  BIZ --> TGT
  TGT --> CHAT
  RES --> INAPP
  RES --> EMAIL
  RES --> CHAT
  RES --> SMS
  RES --> PUSH
  RES --> DESK
  INAPP --> FEED
  EMAIL -. "HMAC-verified dedup<br/>(when MessageCount === 1)" .-> FEED
  FEED --> CARD --> SETTLE
  SETTLE -. "Clears Needs you across<br/>all open recipient rows" .-> INAPP
```

### Channel Resolution Precedence

For every personal delivery (`SendNotificationParams.userId` present), [`NotificationEngine.SendNotification`](../packages/Communication/notifications/src/NotificationEngine.ts) evaluates each preference-backed channel (`inApp`, `email`, `sms`, `messaging`, `push`) independently using [`ResolveChannel`](../packages/Communication/notifications/src/scoped-notification-config-resolver.ts):

1. **`forceDeliveryChannels`** (when explicitly supplied by the caller): bypasses user preferences and scoped configs (still subject to `allowedDeliveryChannels`). Note that `desktopOS` currently defaults to `false` in normal resolution and only dispatches via server-side `RegisterDesktopOSDispatcher` when enabled under `forceDeliveryChannels`.
2. **Master Opt-Out (`MJ: User Notification Preferences.Enabled = false`)**: disables all personal channels for that notification type.
3. **Locked Scoped Deny (`MJ: Scoped Notification Configs.IsLocked = true` + `'Deny'`)**: hard organizational cap that **cannot** be overridden by user preferences or lower-specificity allows.
4. **User Preference (`InAppEnabled`, `EmailEnabled`, `SMSEnabled`, `MessagingEnabled`, `PushEnabled`)**: honored when `MJ: User Notification Types.AllowUserPreference !== false` and the user saved a non-null preference.
5. **Scoped Notification Configs (`MJ: Scoped Notification Configs`)**: resolved from highest specificity down (`+4` matching secondary scopes, `+2` matching primary scope record — caller scope, recipient user, or any role held by the recipient — and `+1` global). At equal specificity, **`Deny` always beats `Allow`**.
6. **Type Defaults (`DefaultInApp`, `DefaultEmail`, `DefaultSMS`, `DefaultMessaging`, `DefaultPush`)**: fallback from `MJ: User Notification Types`.
7. **Caller Ceiling (`allowedDeliveryChannels`)**: subtractive-only intersection applied last (for example, a Scheduled Job's `NotifyViaEmail = false` can suppress email without ever turning on a channel the recipient declined).

### Real-Time Delivery & Cross-User RLS Safety

- **Real-Time Browser Push**: [`UserNotificationPushBridge`](../packages/MJServer/src/generic/UserNotificationPushBridge.ts) listens for `BaseEntity` create events on `MJ: User Notifications` and publishes `{ type: 'notification', action: 'create', ... }` onto `PUSH_STATUS_UPDATES` with `sessionId: '*'` and `ownerUserId: notification.UserID`. Every open browser tab for that user updates immediately across MJAPI replicas via Redis fan-out while `StatusUpdatesFilter` strictly enforces per-user isolation.
- **Cross-User Delivery under Native RLS**: When user A triggers a notification for user B (for example, sharing a dashboard or offering a handoff), `NotificationEngine` resolves the recipient's preferences and writes the `MJ: User Notifications` row under the MJ System user (`UserCache.Instance.GetSystemUser()`) so native database RLS stays locked down for regular `UI`-role callers while authorized server-side cross-user delivery succeeds cleanly.

---

## 2. Database Schema & Entities

MemberJunction's notification subsystem spans **eight core entities** across notifications, scoping, push devices, and Brand Kits.

### 2.1 `MJ: User Notifications`

One row per delivered in-app notification for one recipient user (`__mj.UserNotification`).

| Column | Type | Purpose |
| --- | --- | --- |
| `UserID` | `uniqueidentifier` (FK → `MJ: Users`) | Recipient user (enforced by native DB RLS). |
| `NotificationTypeID` | `uniqueidentifier` (FK → `MJ: User Notification Types`) | Links to type defaults, icon, color, and `CardDriverClass`. |
| `Title` / `Message` | `nvarchar` | Short heading and body text (plain text, Markdown, or structured message). |
| `Priority` | `'Low' \| 'Normal' \| 'High'` | Base semantic priority (`params.priority ?? type.DefaultPriority ?? 'Normal'`). Per-user `UserPriority` overrides are applied live at read time without erasing base priority. |
| `NeedsAction` | `bit` | Whether this item requires explicit user action (`params.needsAction ?? type.DefaultNeedsAction ?? false`). |
| `ActionCompletedAt` | `datetimeoffset` (nullable) | **Settlement timestamp.** While `NeedsAction = 1` and `ActionCompletedAt IS NULL`, the item is pinned in Unified Inbox's **Needs you** section; stamping `ActionCompletedAt` moves it out immediately. |
| `Unread` / `ReadAt` | `bit` / `datetimeoffset` | Read-state tracking independent of `ActionCompletedAt`. |
| `ResourceTypeID` / `ResourceRecordID` / `ResourceConfiguration` | `uniqueidentifier` / `nvarchar` / JSON | Structured deep-link target and card context payload (e.g. `conversationId`, `requestId`, `taskId`, `appName`). |
| `SourceApplicationID` | `uniqueidentifier` (nullable) | Originating `MJ: Applications` record (drives app chips & filtering in Unified Inbox). |
| `SourceAgentID` | `uniqueidentifier` (nullable) | Originating `MJ: AI Agents` record when raised by an agent. |
| `SourceConversationDetailID` / `SourceInboxMessageID` | `uniqueidentifier` (nullable) | Provenance links back to a conversation turn or inbox message. |

### 2.2 `MJ: User Notification Types`

Metadata catalog of notification categories (`__mj.UserNotificationType`), authored as version-controlled JSON in [`metadata/notifications/`](../metadata/notifications/) (Core) or `metadata/notification-types/` / `metadata/user-notification-types/` (Open Apps).

| Column | Purpose |
| --- | --- |
| `Name`, `Description`, `Icon`, `Color` | Unique lookup name (used as `typeNameOrId`), description, **Font Awesome Free 6.5.2** icon class (always with explicit `fa-solid ` / `fa-regular ` / `fa-brands ` prefix — never Pro-only icons or Pro styles like `fa-light`/`fa-duotone`), and a distinct accessible `#RRGGBB` accent hex color. |
| `DefaultInApp`, `DefaultEmail`, `DefaultSMS`, `DefaultMessaging`, `DefaultPush` | Per-channel default booleans when neither user preferences nor scoped configs speak. |
| `AllowUserPreference` | When `false`, ignores per-user preference rows (admin/policy-enforced types). |
| `DefaultPriority`, `DefaultNeedsAction` | Default Unified Inbox triage priority (`Low` / `Normal` / `High`) and `Needs you` action flag. |
| `Priority` (numeric), `AutoExpireDays` | Sort weight in preferences/lists and retention window in days. |
| `CardDriverClass` | Optional plugin key resolving to a custom `BaseNotificationCardComponent` (Angular) or `BaseNotificationCardDriver` (L0). When `null`, Unified Inbox uses `StandardFallbackNotificationCardDriver`. |
| `EmailTemplateID`, `SMSTemplateID` | Optional `MJ: Templates` links for rich email/SMS bodies. Types without `EmailTemplateID` remain no-ops for email unless `params.allowFallbackEmail = true` or `NOTIFICATION_ALLOW_FALLBACK_EMAIL=true` / `mj.config.cjs` `notifications.allowFallbackEmailWithoutTemplate` is explicitly enabled. |
| `WrapInBrandKit`, `BrandKitID` | Enables the 600px table-based Brand Kit HTML email wrapper (DB column defaults to `1` / `true`) and optionally pins a specific `MJ: Brand Kits` record. |

### 2.3 `MJ: User Notification Preferences`

Per-user overrides (`__mj.UserNotificationPreference`), keyed by `(UserID, NotificationTypeID)`:

- **`Enabled`**: Master switch for that notification type (`false` silences every personal channel).
- **`InAppEnabled`**, **`EmailEnabled`**, **`SMSEnabled`**, **`MessagingEnabled`**, **`PushEnabled`**: Nullable tri-state booleans (`null` inherits scoped configs / type default; `true` or `false` overrides unless capped by a locked scoped `Deny`).
- **`UserPriority`**: Optional live read-time priority override (`Low` / `Normal` / `High`) allowing users to promote or demote specific notification types in Unified Inbox without mutating stored rows.

### 2.4 `MJ: Scoped Notification Configs` & `MJ: Scoped Notification Targets`

Polymorphic policy & broadcast routing (`__mj.ScopedNotificationConfig` and `__mj.ScopedNotificationTarget`), resolved by [`ScopedNotificationConfigResolver`](../packages/Communication/notifications/src/scoped-notification-config-resolver.ts):

- **`MJ: Scoped Notification Configs`**: Applies `Allow` / `Deny` / `null` channel decisions for a `NotificationTypeID` scoped to any `PrimaryScopeEntityID` + `PrimaryScopeRecordID` (e.g. an Application, Role, or User) and optional JSON `SecondaryScopes` (such as `{"origin":"System"}` to silence system-generated share grants). Setting `IsLocked = true` on a `Deny` turns it into an unbypassable ceiling across all lower specificity levels and user preferences. If a recipient is missing from `UserCache` and the DB role lookup fails, `NotificationEngine.ResolveRecipientRoleIds` **fails closed** by applying every role-scoped locked `Deny` for that type.
- **`MJ: Scoped Notification Targets`**: Maps a `(NotificationTypeID, PrimaryScope, SecondaryScopes)` match to an external chat channel destination (`MessagingAppID`, `ExternalTargetID`, `DisplayName`), allowing notifications (including channel-only notices with no `userId`) to post directly to Microsoft Teams or Slack channels independent of individual user preferences.

### 2.5 `MJ: User Push Devices`

First-class multi-device push token registry (`__mj.UserPushDevice`):

- Stores one row per `(UserID, Provider, DeviceToken)` with `Platform` (`'iOS' | 'Android' | 'Web' | 'Desktop'`), `Provider` (`'Expo' | 'APNs' | 'FCM' | 'WebPush'`), `DeviceToken` (Expo token or Web Push endpoint URL, up to 400 chars), `SubscriptionData` (Web Push VAPID JSON keys), `InstallationID`, `DeviceName`, `AppSlug`, `IsActive`, `LastSeenAt`, `LastError`, and `LastErrorAt`.
- `NotificationEngine.DispatchPushNotifications` strictly scopes queries to `UserID`, dispatches via the configured push provider (default `Expo Push`), clears stale `LastError` on success, and automatically sets `IsActive = false` with `LastError` / `LastErrorAt` whenever a provider receipt returns `DeviceNotRegistered`.

### 2.6 `MJ: Brand Kits` & `MJ: Brand Kit Assets`

When `MJ: User Notification Types.WrapInBrandKit = true`, [`brandedEmailWrapper.ts`](../packages/Communication/notifications/src/brandedEmailWrapper.ts) wraps either the rendered `EmailTemplateID` HTML or fallback body in a 600px, table-based, 100% inline-CSS, dark-mode-safe email shell with an Outlook VML + modern HTML `"Open in Inbox"` CTA button.

- **Brand Kit Resolution Cascade (`ResolveNotificationBrandKit`)**:
  1. Explicit `params.brandKitId` override
  2. `MJ: User Notification Types.BrandKitID`
  3. Company default Brand Kit (`IsDefault = 1` for the company)
  4. Org-wide default Brand Kit (`IsDefault = 1 AND CompanyID IS NULL`)
  5. Neutral accessible fallback (`#2563EB` primary, `#FFFFFF` surface, `#111827` ink)
- **Logo & SVG Guard**: Resolves `WebTokens` (`WordmarkExternalURL`, `LightMarkExternalURL`, `DarkMarkExternalURL`, `FaviconExternalURL`) or primary `MJ: Brand Kit Assets` (`AssetType = 'Logo'`). Because Outlook, Gmail, and Apple Mail block SVG images, `IsSvgImageUrlOrMime` detects SVG logos, emits a structured warning, and falls back to clean typographic brand text until a PNG/WebP logo asset is configured.
- **Admin Live Preview**: Administrators can inspect rendered Brand Kit notification emails before enabling them in **Communication → Notification Email Preview** ([`notification-email-preview.component.ts`](../packages/Angular/Explorer/dashboards/src/Communication/notification-email-preview.component.ts)).

---

## 3. All 14 Core MJ Notification Types — Complete Reference

Every core MemberJunction notification type is version-controlled in [`metadata/notifications/`](../metadata/notifications/) and verified directly against the server emitters in `packages/`. Where a metadata JSON omits `WrapInBrandKit`, the database column default `DEFAULT (1)` (`true`) applies.

| # | Notification Type | Metadata JSON | Server Emitter Code | Default Channels (In-App / Email / SMS) | Default Priority / NeedsAction | `CardDriverClass` | Brand Kit / Expire |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Agent Completion** | [`.agent-completion-type.json`](../metadata/notifications/.agent-completion-type.json) | [`RunAIAgentResolver.ts`](../packages/MJServer/src/resolvers/RunAIAgentResolver.ts) | `true` / `false` / `false` | `Normal` / `false` | Standard | `true` *(DB default)* / 7d |
| 2 | **Agent Feedback Request** | [`.agent-feedback-request-type.json`](../metadata/notifications/.agent-feedback-request-type.json) | [`RunAIAgentResolver.ts`](../packages/MJServer/src/resolvers/RunAIAgentResolver.ts) & [`agentRequestNotificationHandler.ts`](../packages/Communication/notifications/src/agentRequestNotificationHandler.ts) | `true` / `false` / `false` | `High` / `true` | `AgentRequestNotificationCard` | `true` / 30d |
| 3 | **Canon Embedding Configuration Required** | [`.canon-embedding-config-required-type.json`](../metadata/notifications/.canon-embedding-config-required-type.json) | [`CanonEmbeddingConfig.ts`](../packages/ContentPipeline/engine/src/graph/CanonEmbeddingConfig.ts) | `true` / `true` / `false` | `High` / `true` | Standard | `true` / 14d |
| 4 | **Canon Metric Trigger** | [`.canon-metric-trigger-type.json`](../metadata/notifications/.canon-metric-trigger-type.json) | [`canon-metric-trigger.service.ts`](../packages/Actions/CoreActions/src/custom/data/canon-metric-trigger.service.ts) | `true` / `false` / `false` | `Normal` / `false` | Standard | `true` *(DB default)* / 14d |
| 5 | **Comment Mention** | [`.comment-mention-type.json`](../metadata/notifications/.comment-mention-type.json) | [`mentionNotification.ts`](../packages/MJCoreEntities/src/custom/Permissions/mentionNotification.ts) → [`mentionNotificationHandler.ts`](../packages/Communication/notifications/src/mentionNotificationHandler.ts) | `true` / `true` / `false` | `Normal` / `false` | Standard | `true` *(DB default)* / 30d |
| 6 | **Conversation Handoff Offer** | [`.conversation-handoff-offer-type.json`](../metadata/notifications/.conversation-handoff-offer-type.json) | [`HumanHandoffResolver.ts`](../packages/MJServer/src/resolvers/HumanHandoffResolver.ts) | `true` / `false` / `false` | `High` / `true` | Standard | `true` / 1d |
| 7 | **Inbox Reauth Required** | [`.inbox-reauth-required-type.json`](../metadata/notifications/.inbox-reauth-required-type.json) | [`inbox-background-sync-policy.ts`](../packages/Communication/inbox-server/src/engine/inbox-background-sync-policy.ts) | `true` / `false` / `false` | `High` / `true` | Standard | `true` / 30d |
| 8 | **Live Room Invite** | [`.live-room-invite-type.json`](../metadata/notifications/.live-room-invite-type.json) | [`RealtimeBridgeResolver.ts`](../packages/MJServer/src/resolvers/RealtimeBridgeResolver.ts) | `true` / `false` / `false` | `High` / `true` | Standard | `true` / 7d |
| 9 | **Meeting Invitation** | [`.meeting-invitation-type.json`](../metadata/notifications/.meeting-invitation-type.json) | [`meetingHelpers.ts`](../packages/MJServer/src/resolvers/meetings/meetingHelpers.ts) | `true` / `true` / `false` | `Normal` / `true` | Standard | `true` / 14d |
| 10 | **Metadata Override Alert** | [`.metadata-override-alert-type.json`](../metadata/notifications/.metadata-override-alert-type.json) | [`MetadataOverrideApplierService.ts`](../packages/MJCoreEntitiesServer/src/custom/MetadataOverrideApplierService.ts) | `true` / `true` / `false` | `High` / `true` | Standard | `true` / 30d |
| 11 | **Resource Shared** | [`.resource-shared-type.json`](../metadata/notifications/.resource-shared-type.json) | [`shareNotification.ts`](../packages/MJCoreEntities/src/custom/Permissions/shareNotification.ts) → [`shareNotificationHandler.ts`](../packages/Communication/notifications/src/shareNotificationHandler.ts) | `true` / `true` / `false` | `Normal` / `false` | `ShareNotificationCard` | `true` / 30d |
| 12 | **Scheduled Job** | [`.scheduled-job-type.json`](../metadata/notifications/.scheduled-job-type.json) | [`NotificationManager.ts`](../packages/Scheduling/engine/src/NotificationManager.ts) | `true` / `false` / `false` | `Normal` / `false` | Standard | `true` *(DB default)* / 14d |
| 13 | **Task Assignment** | [`.task-assignment-type.json`](../metadata/notifications/.task-assignment-type.json) | [`TaskGraphDispatcher.ts`](../packages/TaskGraph/src/TaskGraphDispatcher.ts) | `true` / `false` / `false` | `High` / `true` | Standard | `true` / 30d |
| 14 | **User Routine** | [`.user-routine-type.json`](../metadata/notifications/.user-routine-type.json) | [`UserRoutineDispatcherDriver.ts`](../packages/Scheduling/engine/src/drivers/UserRoutineDispatcherDriver.ts) | `true` / `false` / `false` | `Normal` / `false` | Standard | `true` *(DB default)* / 14d |

> [!NOTE]
> **Entity-level `MJ: AI Agent Requests` lifecycle delivery:** Both interactive agent runs ([`RunAIAgentResolver.ts`](../packages/MJServer/src/resolvers/RunAIAgentResolver.ts)) and entity-level lifecycle transitions ([`MJAIAgentRequestEntityServer.ts`](../packages/AI/Agents/src/MJAIAgentRequestEntityServer.ts) → [`AgentRequestNotificationBridge.ts`](../packages/AI/Agents/src/helpers/AgentRequestNotificationBridge.ts) → [`agentRequestNotificationHandler.ts`](../packages/Communication/notifications/src/agentRequestNotificationHandler.ts)) emit **`Agent Feedback Request`**, matching `.agent-feedback-request-type.json` and `CardDriverClass: 'AgentRequestNotificationCard'`, and stamp `ActionCompletedAt` automatically on reassignment and resolution.

---

## 4. Unified Inbox Integration & Provider-Agnostic `Needs you`

Notifications are no longer isolated in a legacy header dropdown popover. In MJ Explorer, **Unified Inbox** is the single home for Email, Teams, Slack, Collaboration Spaces, and **Notifications**.

### 4.1 Left Rail, Middle List & Bell Cutover

1. **Header Bell Cutover**: Clicking the top-bar notification bell ([`shell.component.ts`](../packages/Angular/Explorer/explorer-core/src/lib/shell/shell.component.ts), `OnNotificationsBellClick`) auto-adopts the Inbox app for the session if needed and jumps straight to `/app/inbox?view=notifications` — no intermediate dropdown popover and no duplicate legacy notifications page.
2. **First-Party Left-Rail Channel**: **Notifications** appears under **Accounts & Channels** (`INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID`) alongside connected Email/Teams/Slack accounts, and is always available even before any external mail account is connected.
3. **Unified Middle-List Row Grammar**: [`MapNotificationFeedItemToInboxThread`](../packages/Angular/Generic/inbox-workspace/src/lib/inbox-notification-detail-renderer.ts) projects each `InboxNotificationFeedItem` (fetched via `Inbox.ListFeed` / `Inbox.GetNotification` Remotable Operations in [`inbox-notification-adapter.ts`](../packages/Angular/Generic/inbox-workspace/src/lib/inbox-notification-adapter.ts)) into the exact `InboxThreadModel` row shape used by Email and Chat threads, including source-app chips (`Tasks`, `Planning`, `Accounting`, `Marketplace`, etc.) and `High` priority badges.

### 4.2 Provider-Agnostic `Needs you` Partitioning

Unified Inbox pins actionable items at the top of the list under **`NEEDS YOU (N)`** via [`PartitionNeedsYouThreads`](../packages/UI/inbox-core/src/engines/stream-state.engine.ts) (simplified excerpt; see [`stream-state.engine.ts`](../packages/UI/inbox-core/src/engines/stream-state.engine.ts) for the full `Pick<InboxThreadModel, ...>` signature):

```ts
export function IsThreadNeedsYou(
  thread: Pick<InboxThreadModel, 'ItemKind' | 'ChannelDriverClass' | 'NeedsAction' | 'ActionCompletedAt' | 'Status'> | null | undefined,
): boolean {
  if (!thread) return false;
  if (IsNotificationThread(thread)) {
    return Boolean(thread.NeedsAction && !thread.ActionCompletedAt);
  }
  return thread.Status === 'Open' && Boolean(thread.NeedsAction && !thread.ActionCompletedAt);
}
```

- **Zero provider coupling**: Whether an item came from MJ Core, an AI agent, a BizApp, or an external workflow, the contract is purely `NeedsAction === true && ActionCompletedAt === null`.
- **Deterministic ordering**: `NeedsYou` items sort by priority weight (`Urgent` from thread `TriagePriority`, then `High` → `Normal` → `Low` across both thread `TriagePriority` and notification `Priority`), then newest `LastActivityAt`. Everything else flows chronologically under **`ALL MESSAGES`** / **`JUST SO YOU KNOW`**.
- **Immediate clearing**: As soon as the user completes the action inline (or resolves the underlying record elsewhere and the server stamps `ActionCompletedAt`), the item leaves `Needs you`, the badge decrements, and when the count hits `0` the `NEEDS YOU` divider disappears cleanly.

### 4.3 Right Reading Pane Card Host, Colored Icon Badges & Unified `Open <Target>` Jump Button

[`InboxNotificationDetailRenderer`](../packages/Angular/Generic/inbox-workspace/src/lib/inbox-notification-detail-renderer.ts) renders the selected notification inside the standard reading pane toolbar (`Open <Target>` / `Mark Read` / `Mark Done` / Preferences sliders):

1. **Consistent Type Icons & Accent Colors (Middle List + Right-Pane Header)**:
   - `MJ: User Notification Types.Icon` and `Color` flow end-to-end from `UnifiedFeedService` (`NotificationTypeIcon` / `NotificationTypeColor` → `IconClass` / `AccentColor`) into `InboxThreadModel.NotificationIconClass` / `NotificationColor`.
   - [`NormalizeNotificationIconClass`](../packages/UI/notifications-core/src/deep-link.ts) sanitizes icon strings, upgrades bare `fa-*` or Pro style prefixes (`fa-light`, `fa-duotone`, `fa-sharp-duotone-solid`, etc.) to `fa-solid`, and falls back to `fa-solid fa-bell`. Always author **Font Awesome Free 6.5.2** icons (matching `packages/MJExplorer/src/index.html`) with explicit `fa-solid fa-...` prefixes and distinct, WCAG 3:1+ `#RRGGBB` hex colors in metadata so solid/regular/brands icons render reliably in both light and dark themes.
   - [`SanitizeNotificationHexColor`](../packages/UI/notifications-core/src/deep-link.ts) validates `#RGB`/`#RRGGBB` hex strings before binding `--mj-notif-type-color` on both the middle-column `.mj-inbox-notification-avatar` and the top-left right-pane header badge (`[data-testid="inbox-notification-header-badge"]`), with dedicated dark-mode `color-mix` contrast rules. The selected row keeps its colored icon badge visible (the bulk-selection checkbox only reveals on explicit avatar hover or when multi-select mode has `>= 1` checked item).
2. **Unified `Open <Target>` Jump Button (Standard & Custom Cards Alike)**:
   - Every notification with a navigable target renders a consistent primary jump button (`[data-testid="inbox-notif-action-open"]`) in the exact same first top-right header action slot right next to `Mark Read` / `Mark Done`.
   - The target is resolved by the shared L0 helper [`ResolvePrimaryNotificationNavigationIntent`](../packages/UI/notifications-core/src/deep-link.ts) in deterministic priority order:
     1. `ResourceConfiguration` + `ResourceTypeName` + `ResourceRecordID` (`Entity`/`EntityName`/`linkedEntityName` + `RecordID`/`linkedRecordId`, `conversationId`, `DashboardID`, `ViewID`, `QueryID`, `ScheduledJob` runs/jobs, `tourKey`, `AppName`/`AppID`, HTTPS `ResourceUrl`/`URL`)
     2. `SourceConversationDetailID` → `Open Conversation`
     3. `SourceInboxMessageID` → `Open Message`
     4. `SourceApplicationID` / `SourceApplicationName` → `Open in <App>`
   - Custom Angular cards that store navigation metadata under an app-private `ResourceConfiguration` schema can optionally implement `GetPrimaryNavigationTarget()` or emit `PrimaryNavigationTargetChange` on [`BaseNotificationCardComponent`](../packages/Angular/Generic/notifications/src/lib/base-notification-card.component.ts) to supply a domain-specific header jump target (or return/emit `false` to explicitly suppress the header button).
   - Clicking the header button emits `OnNavigateIntent` → [`InboxDashboardResourceComponent.OnNotificationNavigateRequested`](../packages/Angular/Explorer/dashboards/src/Inbox/inbox-dashboard-resource.component.ts) → MJ Explorer `NavigationService` (`OpenEntityRecord`, `OpenArtifact`, `OpenDashboard`, `OpenView`, `OpenQuery`, `SwitchToApp` with `CheckAppAccess`-gated session app adoption, or in-place Inbox thread selection).
3. **Pluggable Card Body Host**:
   - Looks up `record.CardDriverClass` in `MJGlobal.Instance.ClassFactory.GetRegistration(BaseNotificationCardComponent, driverKey)`.
   - If an Angular override is registered, mounts it imperatively via `createComponent(...)` and wires `Navigate`, `MarkReadChange`, `MarkDone`, and `ActionCompleted` outputs directly back into Unified Inbox.
   - Otherwise falls back cleanly to the framework-agnostic L0/L1 [`DefaultNotificationCardRegistry`](../packages/UI/notifications-core/src/card-driver.ts) + [`MJNotificationCardController`](../packages/UI/notifications-core/src/dom/notification-card-controller.ts) (which ships built-in drivers for `AgentRequestNotificationCard`, `ShareNotificationCard`, and `StandardNotificationCard`).

#### Core `AgentRequestNotificationCard` — Inline Approve & `Needs you` Settlement

Before approving (`Needs you` = 7, inline decision note & **Approve** / **Reject** form live in Unified Inbox):

![Core AgentRequestNotificationCard before approval in MJ Explorer Unified Inbox](assets/notifications/01_core_agent_request_before.png)

After clicking **Approve** (`MJ: AI Agent Requests.Status` → `Approved`, `ActionCompletedAt` stamped, item moves out of `Needs you` (`7 → 6`) into `JUST SO YOU KNOW` with a persistent green **Approved** badge):

![Core AgentRequestNotificationCard after approval showing settlement and Needs you decrement](assets/notifications/01b_core_agent_request_after.png)

#### Core `ShareNotificationCard` — Resource Shared (`NeedsAction = false`)

Built-in `ShareNotificationCardDriver` surfaces grantor, resource type badge (`Conversation`), permission chip (`Can Edit`), and a one-click **Open Conversation** deep link without cluttering `Needs you`:

![Core ShareNotificationCard showing grantor, permission badge, and direct deep-link action](assets/notifications/02_core_share_card.png)

#### Standard Fallback Card, Cleared `Needs you` (`0`), and User Channel Toggles

Any notification type without a custom `CardDriverClass` (such as `Accounting: Finance Exception Raised`) renders automatically via `StandardFallbackNotificationCardDriver`. Once all actionable items are resolved, the `NEEDS YOU` section disappears completely:

![Standard high-priority notification card with Needs you cleared to zero](assets/notifications/09_standard_notification_and_needs_you_clear.png)

Opening the **My Profile** modal exposes quick per-channel notification toggles (`In-app`, `Email`, `SMS`, `Push`), while per-type preferences (including `Chat Apps` when an active messaging app is configured) are managed via `MJ: User Notification Preferences`:

![My Profile modal in MJ Explorer showing In-app, Email, SMS, and Push notification toggles](assets/notifications/10_notification_preferences.png)

### 4.4 Cryptographically Verified Email Deduplication (`X-MJ-Notification-ID`)

When a user receives both an in-app notification **and** an email copy in a connected Outlook/Gmail account, showing both rows in Unified Inbox creates duplicate noise. MemberJunction eliminates duplicates safely without ever hiding real human email threads:

1. **Outbound Signing** ([`notificationEmailHmac.ts`](../packages/Communication/notifications/src/notificationEmailHmac.ts)): `NotificationEngine` attaches three allowlisted headers to every notification email:
   - `Auto-Submitted: auto-generated` (RFC 3834 loop prevention)
   - `X-MJ-Notification-ID: <inAppNotificationId>`
   - `X-MJ-Notification-HMAC: <HMAC-SHA256("mj-notification-email-v1:" + lowerId, INBOX_HMAC_SECRET)>`
2. **Inbound Verification & Read-Time Suppression** ([`notification-email-dedup.ts`](../packages/Communication/inbox-server/src/feed/notification-email-dedup.ts)):
   - During email sync, `ExtractVerifiedNotificationDedupFromHeaders` verifies the HMAC in constant time (`crypto.timingSafeEqual`) before storing `MetadataJSON.mjNotification`.
   - At feed read time, `ShouldSuppressEmailThreadForNotification` suppresses the synced email thread **if and only if all three conditions hold**:
     1. **`MessageCount === 1`**: As soon as *any* human replies (`MessageCount > 1`), the email thread immediately reappears in the feed.
     2. **Valid HMAC**: Re-verified at read time so forged JSON cannot suppress legitimate mail.
     3. **Owner-scoped**: The calling user owns the referenced `MJ: User Notifications` row.

---

## 5. Building Custom Notification Cards & Pluggable Approval Plugins

MemberJunction separates notification card rendering into **two composable layers** so cards work across Angular Explorer, React, Desktop, and Mobile, while still allowing rich interactive Angular forms when needed.

### 5.1 Layer 0: Framework-Agnostic `BaseNotificationCardDriver`

Start in your app's browser-safe core package (`@my-app/core`) by extending [`BaseNotificationCardDriver`](../packages/UI/notifications-core/src/card-driver.ts):

```ts
import {
  BaseNotificationCardDriver,
  DefaultNotificationCardRegistry,
  type NotificationCardContext,
  type NotificationCardModel,
  type NotificationFeedRecord,
} from '@memberjunction/notifications-core';

export class ContractRenewalCardDriver extends BaseNotificationCardDriver {
  public readonly DriverKey = 'ContractRenewalCard';

  public BuildCardModel(
    notification: NotificationFeedRecord,
    context?: NotificationCardContext,
  ): NotificationCardModel {
    // Return pure badges, metadata rows, and declarative NavigationIntent actions
    // — zero DOM, Angular, or network dependencies.
    ...
  }
}

export function RegisterContractRenewalCardDriver(): void {
  DefaultNotificationCardRegistry.Register(new ContractRenewalCardDriver());
}
```

When you only need custom badges, metadata rows, and deep-link navigation (no custom inline mutation UI), an L0 driver is **all you need** — `MJNotificationCardController` renders it identically in Explorer, React, Desktop, and Mobile.

### 5.2 Layer 3A: Custom Angular Notification Card

When users should complete a domain decision **inline** inside Unified Inbox (approve/reject, moderate a listing, accept a referral with conflict-check attestation), register an Angular card component under the exact `CardDriverClass` string stored on `MJ: User Notification Types`.

#### Pattern A: Decoupled Open App Card via `StampClassName` Anchor (Recommended for BizApps)

Open Apps that want zero hard compile-time coupling to `@memberjunction/ng-notifications` implement the exact `BaseNotificationCardComponent` input/output surface with **setter-backed `@Input()` accessors** and register synchronously against a stamped local anchor class (the exact pattern used by `TaskApprovalNotificationCardComponent`, `CredentialingActionNotificationCardComponent`, and `ReferralAssignmentCardComponent`):

```ts
import { ChangeDetectorRef, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { MJGlobal, StampClassName } from '@memberjunction/global';
import type {
  NotificationFeedRecord,
  NotificationNavigationIntent,
  NotificationResolvedBanner,
} from '@memberjunction/notifications-core';

// Local runtime anchor matching BaseNotificationCardComponent by unminified class name
abstract class BaseNotificationCardComponentAnchor {}
StampClassName(BaseNotificationCardComponentAnchor, 'BaseNotificationCardComponent');

@Component({
  selector: 'my-contract-renewal-card',
  standalone: true,
  template: `...`,
})
export class ContractRenewalCardComponent {
  private readonly cdr = inject(ChangeDetectorRef);
  private _notification!: NotificationFeedRecord;
  private _resolvedBanner: NotificationResolvedBanner | null = null;
  private _busy = false;

  @Input()
  public get Notification(): NotificationFeedRecord { return this._notification; }
  public set Notification(value: NotificationFeedRecord) {
    this._notification = value;
    this.rebuildViewModel();
    this.cdr.markForCheck();
  }

  @Input()
  public get ResolvedBanner(): NotificationResolvedBanner | null { return this._resolvedBanner; }
  public set ResolvedBanner(value: NotificationResolvedBanner | null) {
    this._resolvedBanner = value;
    this.cdr.markForCheck();
  }

  @Input()
  public get Busy(): boolean { return this._busy; }
  public set Busy(value: boolean) {
    this._busy = value;
    this.cdr.markForCheck();
  }

  @Output() public Navigate = new EventEmitter<NotificationNavigationIntent>();
  @Output() public MarkReadChange = new EventEmitter<{ NotificationID: string; Unread: boolean }>();
  @Output() public MarkDone = new EventEmitter<{ NotificationID: string }>();
  @Output() public ActionCompleted = new EventEmitter<{ NotificationID: string }>();

  public async OnApproveClick(): Promise<void> {
    // 1. Execute typed Remote Operation or server-validated entity mutation
    //    (server stamps MJ: User Notifications.ActionCompletedAt).
    // 2. Notify Unified Inbox so the item leaves `Needs you` immediately:
    this.ActionCompleted.emit({ NotificationID: this.Notification.ID });
  }

  private rebuildViewModel(): void {
    // Derive template view model from this._notification
  }
}

export function RegisterContractRenewalCard(): void {
  MJGlobal.Instance.ClassFactory.Register(
    BaseNotificationCardComponentAnchor,
    ContractRenewalCardComponent,
    'ContractRenewalCard',
  );
}
```

#### Pattern B: Direct `extends BaseNotificationCardComponent` Subclass (In-Repo / Coupled Packages)

When extending [`BaseNotificationCardComponent`](../packages/Angular/Generic/notifications/src/lib/base-notification-card.component.ts) directly with `@RegisterClass(BaseNotificationCardComponent, 'MyCard')`, note that `BaseNotificationCardComponent` declares `Notification`, `ResolvedBanner`, and `Busy` as **plain class fields**. Under TypeScript (`target: ES2022`), overriding a base-class property with a getter/setter accessor fails compilation with **`TS2611`**. Instead, implement Angular's `DoCheck` hook (a deliberate, narrow exception to `packages/Angular/CLAUDE.md`'s general "avoid `ngDoCheck`" guidance, required here because imperative `ref.instance.*` assignment skips `ngOnChanges()` while `TS2611` forbids accessor overrides — `ngDoCheck()` runs on every `ref.changeDetectorRef.detectChanges()` call made by `InboxNotificationDetailRenderer`) or read `this.Notification` lazily in getters:

```ts
import { Component, DoCheck } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseNotificationCardComponent } from '@memberjunction/ng-notifications';
import type { NotificationFeedRecord, NotificationResolvedBanner } from '@memberjunction/notifications-core';

@Component({
  selector: 'my-coupled-card',
  standalone: true,
  template: `...`,
})
@RegisterClass(BaseNotificationCardComponent, 'MyCoupledCard')
export class MyCoupledCardComponent extends BaseNotificationCardComponent implements DoCheck {
  private lastNotification: NotificationFeedRecord | undefined;
  private lastBanner: NotificationResolvedBanner | null = null;
  private lastBusy = false;

  public ngDoCheck(): void {
    if (
      this.Notification !== this.lastNotification ||
      this.ResolvedBanner !== this.lastBanner ||
      this.Busy !== this.lastBusy
    ) {
      this.lastNotification = this.Notification;
      this.lastBanner = this.ResolvedBanner;
      this.lastBusy = this.Busy;
      this.rebuildViewModel();
    }
  }

  private rebuildViewModel(): void {
    // Rebuild view model whenever Unified Inbox updates inputs imperatively
  }
}
```

### 5.3 CRITICAL: `StampClassName` Cross-Chunk Anchor Requirement

In production Angular 21 / esbuild builds with lazy-loaded route chunks, esbuild frequently emits duplicate renamed copies of a shared abstract base class across chunks (for example, `BaseNotificationCardComponent` in `app.module` and `BaseNotificationCardComponent2` in the lazy Unified Inbox chunk). Without an explicit class-name stamp, `MJGlobal.Instance.ClassFactory.GetRegistration(BaseNotificationCardComponent, driverKey)` isolates unstamped duplicate bases by constructor identity in minified builds and **silently falls back to the generic Standard card**.

- **Core guarantee**: [`base-notification-card.component.ts`](../packages/Angular/Generic/notifications/src/lib/base-notification-card.component.ts) explicitly calls:
  ```ts
  StampClassName(BaseNotificationCardComponent, 'BaseNotificationCardComponent');
  ```
- **Decoupled Open App rule (never use non-literal dynamic `import()`!)**: Never register a card via `import(variablePkgName)` — esbuild fails at runtime on non-literal bare specifiers. Use Pattern A's synchronous `StampClassName(BaseNotificationCardComponentAnchor, 'BaseNotificationCardComponent')` anchor instead. Because both the host's `BaseNotificationCardComponent` and the plugin's anchor carry the exact stamp `'BaseNotificationCardComponent'`, `ClassFactory` resolves the registration deterministically across any bundler chunk boundary.

### 5.4 CRITICAL: Imperative Host Mounting Input Lifecycle (`ngOnChanges` Does Not Fire)

[`InboxNotificationDetailRenderer.mountOrUpdateCustomCard`](../packages/Angular/Generic/inbox-workspace/src/lib/inbox-notification-detail-renderer.ts) mounts custom notification cards imperatively via Angular's `createComponent(...)` and assigns `ref.instance.Notification = record`, `ref.instance.ResolvedBanner = ...`, and `ref.instance.Busy = ...`, followed by `ref.changeDetectorRef.detectChanges()`. Direct property assignment on a component instance does **not** invoke Angular's `ngOnChanges()` lifecycle hook.

**Rule:** Never rely solely on `ngOnChanges()` to initialize or update a custom notification card's view model:
- For **Pattern A** (decoupled anchor cards), use **setter-backed `@Input()` accessors** (`Notification`, `ResolvedBanner`, `Busy`) calling your rebuild helper + `cdr.markForCheck()`.
- For **Pattern B** (direct `extends BaseNotificationCardComponent` subclasses), use **`ngDoCheck()`** (comparing previous references) or reactive getters rather than `ngOnChanges()` or overriding base properties with accessors (`TS2611`).

### 5.5 Pluggable Approval Detail Plugins (`bizapps-tasks`)

When your BizApp delegates approvals to **`bizapps-tasks`** (the canonical pattern for CFO journal entry batches, order concessions, collaboration space approvals, and timesheets), **do not** build a competing notification type or custom top-level card. Instead, plug your domain preview directly into `TaskApprovalNotificationCard`:

1. **L0 Summary Plugin (`BaseTaskApprovalDetailPlugin`)** — register via `@RegisterClass` or stamped anchor `'BaseTaskApprovalDetailPlugin'` keyed by `LinkedEntityName` (e.g. `'MJ_BizApps_Accounting: Journal Entry Batches'`) or `TaskTypeCode`. Implement `BuildSummary(context)` (synchronous, works in L0/L1, React, Mobile) and optional `LoadEnrichedSummary(context, provider, user)` for live database metrics (e.g. debits, credits, entry count, ERP target, balance status).
2. **Optional Angular Detail Component (`BaseTaskApprovalDetailComponent`)** — register for rich custom Angular sub-panels inside the approval card; `bizapps-tasks` also falls back automatically to existing `BaseApprovalSubjectPanel` registrations (so timesheet approval grids work inside Unified Inbox with zero extra code).
3. **Resolution Priority**: `LinkedEntityName` → secondary `Links[].EntityName` → `TaskTypeCode` → `CanHandle(context)` predicate scan → `DefaultTaskApprovalDetailPlugin`.

---

## 6. Standout Downstream BizApp Examples (Live MJ Explorer Proofs)

All screenshots below were captured against a live **MJ Explorer + MJAPI + SQL Server 2022 (native DB RLS enforced)** instance exercising real inline button clicks, database state transitions, and `ActionCompletedAt` settlement using synthetic fixture personas (`Jordan Vance`, `Alex Rivera`, `Northstar Industrial Holdings`, `proof.admin@memberjunction.local`).

### 6.1 `bizapps-tasks` + `bizapps-accounting`: Pluggable `TaskApprovalNotificationCard` + `JournalEntryBatchApprovalDetailPlugin`

`bizapps-accounting` delegates Journal Entry Batch approvals to `bizapps-tasks` (emitting zero duplicate notifications) and registers `JournalEntryBatchApprovalDetailPlugin` via `StampClassName` anchor so `TaskApprovalNotificationCard` renders live batch KPIs (`$482,950.00` Total Debits/Credits, `18` Entries, `NetSuite`, `Balanced`) plus **Approve Batch** / **Approve w/ Conditions** / **Return Batch**:

Before clicking **Approve Batch** (`Needs you` = 6):

![Pluggable TaskApprovalNotificationCard with Accounting JournalEntryBatchApprovalDetailPlugin before approval](assets/notifications/03_tasks_pluggable_accounting_je_before.png)

After clicking **Approve Batch** (`TaskDecision` persisted as `Approved`, `ActionCompletedAt` stamped, inline decision buttons removed, item leaves `Needs you` (`6 → 5`) into the chronological list, and a live WebSocket `Task Completed` FYI notification toast arrives at top-right):

![Pluggable TaskApprovalNotificationCard after approval with live Task Completed notification](assets/notifications/03b_tasks_pluggable_accounting_je_after.png)

### 6.2 `bizapps-marketing`: Zero-Duplicate Agent Feedback Request Architecture

`bizapps-marketing` *(internal BizApp)* demonstrates the clean split between **domain operational alerts** and **AI HITL approvals**:
- Ships **3** domain notification types (`Marketing: Autopilot Recommendations`, `Marketing: Scheduled Publish Failed`, `Marketing: Integration Health Degraded`) routed strictly via `NotificationEngine` with parent-child publish failure suppression (`SuppressFailureNotification`) and per-cycle batching.
- Ships **zero** custom notification types or direct `MJ: User Notifications` writes for Content Reviews, Program Proposals, Early-Serving Pause Reviews, or Strategy Approvals — they simply create `MJ: AI Agent Requests` rows so core Agent Request delivery and settlement own the HITL notification lifecycle *(see the type-name alignment note in §3)*.

### 6.3 `bizapps-planning`: `PlanVersionApprovalCard` + Bridged Alerts Inbox

`bizapps-planning` *(internal BizApp)* bridges plan health alerts and strategic version governance into Unified Inbox. Its custom `PlanVersionApprovalCard` lets approvers review plan version metadata, enter rationale, and approve/reject inline with SHA-256 `ContentHash` verification:

Before clicking **Approve** (`Needs you` = 5):

![PlanVersionApprovalCard before approval in MJ Explorer Unified Inbox](assets/notifications/04_planning_version_approval_before.png)

After clicking **Approve** (`PlanVersionApproval.Decision` → `Approved`, `PlanVersion.Status` → `Published`, `ActionCompletedAt` stamped, green **Approved — Decision recorded — Plan Version published** banner rendered with action buttons disabled, and `Needs you` decrements `5 → 4`):

![PlanVersionApprovalCard after approval showing Plan Version published banner](assets/notifications/04b_planning_version_approval_after.png)

### 6.4 `bizapps-credentialing`: `CredentialingActionNotificationCard` + Transactional Outbox

[`bizapps-credentialing`](https://github.com/MemberJunction/bizapps-credentialing) pairs a transactional outbox (`EventKey` idempotency, actor/conflict filtering, applicant-facing reviewer anonymity) across **23** notification types with `CredentialingActionNotificationCard` — which emits strict allowlist-validated `app-nav` deep links (zero redirect-tab flash) and settles via owner-scoped `Credentialing.AcknowledgeNotification`:

Before clicking **Mark done** (`Needs you` = 4):

![CredentialingActionNotificationCard before acknowledgement](assets/notifications/05_credentialing_action_before.png)

After clicking **Mark done** (`ActionCompletedAt` stamped server-side, **Completed** badge and **Action completed** banner active, `Needs you` `4 → 3`):

![CredentialingActionNotificationCard after acknowledgement showing Completed state](assets/notifications/05b_credentialing_action_after.png)

### 6.5 `bizapps-marketplace` & `bizapps-community`: Inline Moderation Cards

- **`bizapps-marketplace`** *(internal BizApp)* ships `MarketplaceModerationCard` with inline **Approve**, **Request Changes**, and **Reject** controls backed by `Marketplace.ModerateListing`:

Before clicking **Approve** (`Needs you` = 3):

![MarketplaceModerationCard before approving held equipment listing](assets/notifications/06_marketplace_moderation_before.png)

After clicking **Approve** (`Listings.Status` → `Published`, `ActionCompletedAt` stamped, green **Resolved** badge and **Listing approved · Moderation decision saved** banner shown with moderation buttons disabled, `Needs you` `3 → 2`):

![MarketplaceModerationCard after approving listing showing Resolved badge](assets/notifications/06b_marketplace_moderation_after.png)

- **`bizapps-community`** ([`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-community/blob/next/docs/NOTIFICATIONS.md)) ships `CommunityModerationCard` enforcing server-side `CanModerateQueue` authorization, `Team`-band / private-forum privacy checks, and `Needs Redaction` excerpt withholding so leaked secrets never escape the moderation queue:

Before clicking **Dismiss Flag** (`Needs you` = 2):

![CommunityModerationCard before dismissing Needs Redaction flag](assets/notifications/07_community_moderation_before.png)

After clicking **Dismiss Flag** (`ForumPostFlag.Status` → `Dismissed`, `ActionCompletedAt` stamped, green **Flag Dismissed** banner shown with moderation buttons disabled, `Needs you` `2 → 1`):

![CommunityModerationCard after dismissing flag](assets/notifications/07b_community_moderation_after.png)

### 6.6 `bizapps-referrals`: `ReferralAssignmentCard` with Conflict-Check Attestation

[`bizapps-referrals`](https://github.com/MemberJunction/bizapps-referrals/blob/next/docs/NOTIFICATIONS.md) protects seeker contact PII (`SeekerEmail`, `SeekerPhone` strictly withheld prior to acceptance) and requires an explicit conflict-of-interest attestation checkbox before enabling **Accept** on `ReferralAssignmentCard` (`Referrals.RespondToReferral`, validating bar standing & capacity server-side):

Before accepting (`Needs you` = 1, conflict-of-interest attestation checked):

![ReferralAssignmentCard with conflict-of-interest attestation checked before accepting](assets/notifications/08_referrals_assignment_before.png)

After clicking **Accept** (`ReferralAssignment.Status` → `Accepted`, `ActionCompletedAt` stamped, green **Referral assignment accepted** banner shown, `Needs you` `1 → 0`):

![ReferralAssignmentCard after accepting referral assignment](assets/notifications/08b_referrals_assignment_after.png)

### 6.7 Complete Catalog of All 25 BizApps

Across the MemberJunction ecosystem (**18 public Open App repositories** + **7 private/internal BizApp repositories**), every app integrates with `NotificationEngine`:

| # | BizApp Repository | Visibility | Custom Notification Types | Custom Card / Task-Approval Plugin | Highlights | Guide |
| --- | --- | :---: | :---: | --- | --- | --- |
| 1 | `bizapps-accounting` | Public | 2 | `JournalEntryBatchApprovalDetailPlugin` | Finance Exception SoD reviewer routing, ERP sync/dispatch alerts, delegated CFO JE Batch approvals | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-accounting/blob/next/docs/NOTIFICATIONS.md) |
| 2 | `bizapps-ats` | Private | 3 | Standard | New applications, interview assignments, stale candidate follow-ups | `docs/NOTIFICATIONS.md` *(private repo)* |
| 3 | `bizapps-caliber` | Internal | 2 | Standard | Operational & AI health alerts | `docs/NOTIFICATIONS.md` *(internal repo)* |
| 4 | `bizapps-collaboration` | Public | 9 | `CollaborationSpaceApprovalDetailPlugin` | Dual-band (`Team` vs. `Shared`) reach/privacy gate, NT-1/NT-2 digests, Space-task dedup suppressor | [`bizapps-collaboration`](https://github.com/MemberJunction/bizapps-collaboration) *(Wave 4 doc pending merge to `next`)* |
| 5 | `bizapps-committees` | Public | 3 | Standard | Meeting scheduled, comment & mention, certified motion tallies | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-committees/blob/next/docs/NOTIFICATIONS.md) |
| 6 | `bizapps-common` | Public | 1 | Standard | Activity Sync failure classification, open-notification dedup, auto-recovery completion | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-common/blob/next/docs/NOTIFICATIONS.md) |
| 7 | `bizapps-community` | Public | 4 | `CommunityModerationCard` | Reply-vs-mention dedup, private-forum & `Team`-band checks, `Needs Redaction` secret withholding | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-community/blob/next/docs/NOTIFICATIONS.md) |
| 8 | `bizapps-contact-center` | Internal | 3 | Standard | Queue SLA escalations, callbacks due, compliance review required | `docs/NOTIFICATIONS.md` *(internal repo)* |
| 9 | `bizapps-contracts` | Public | 3 | Standard | Renewal windows, sweep failures, non-renewal recorded | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-contracts/blob/next/docs/NOTIFICATIONS.md) |
| 10 | `bizapps-credentialing` | Public | 23 | `CredentialingActionNotificationCard` | Transactional outbox (`EventKey` dedup), reviewer anonymity, allowlisted `app-nav` deep links | [`bizapps-credentialing`](https://github.com/MemberJunction/bizapps-credentialing) *(Wave 4 doc pending merge to `next`)* |
| 11 | `bizapps-forms` | Public | 3 | Standard | Automation failures, publish review settled, response received | [`bizapps-forms`](https://github.com/MemberJunction/bizapps-forms) *(Wave 4 doc pending merge to `next`)* |
| 12 | `bizapps-fpna` | Private | 2 | Standard | Cash/stress threshold alerts, distribution batch completion/failure | `docs/NOTIFICATIONS.md` *(private repo)* |
| 13 | `bizapps-issues` | Public | 4 | Standard | Issue assigned, SLA breaching/breached, comment & mention, status changed | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-issues/blob/next/docs/NOTIFICATIONS.md) |
| 14 | `bizapps-marketing` | Internal | 3 | Standard (+ Core `AgentRequestNotificationCard`) | Zero-duplicate `MJ: AI Agent Requests` HITL pattern, batched autopilot & publish-failure suppression | `docs/NOTIFICATIONS.md` *(internal repo)* |
| 15 | `bizapps-marketplace` | Internal | 5 | `MarketplaceModerationCard` | Inline Approve/Request Changes/Reject listing moderation, saved listing alerts, contact requests | `docs/NOTIFICATIONS.md` *(internal repo)* |
| 16 | `bizapps-orders` | Public | 2 | `OrdersApprovalDetailPlugin` | Payment review alerts, approval outcomes, delegated concession approval plugin | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-orders/blob/next/docs/NOTIFICATIONS.md) |
| 17 | `bizapps-planning` | Internal | 3 | `PlanVersionApprovalCard` | Inline SHA-256-verified plan version approvals, bridged Alerts Inbox, huddle roadblock resolutions | `docs/NOTIFICATIONS.md` *(internal repo)* |
| 18 | `bizapps-referrals` | Public | 3 | `ReferralAssignmentCard` | Conflict-check attestation, pre-acceptance PII redaction, SLA escalation auto-completion | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-referrals/blob/next/docs/NOTIFICATIONS.md) |
| 19 | `bizapps-sales` | Public | 3 | Standard | Lapsed close-date digests, deal assigned/closed, won deal missing order | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-sales/blob/next/docs/NOTIFICATIONS.md) |
| 20 | `bizapps-secure-messaging` | Public | 2 | Standard | New inbound secure message, file request fulfilled | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-secure-messaging/blob/next/docs/NOTIFICATIONS.md) |
| 21 | `bizapps-sonar` | Public | 2 | Standard | Score band transition, recompute run failed | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-sonar/blob/next/docs/NOTIFICATIONS.md) |
| 22 | `bizapps-tasks` | Public | 5 (+ Core `Task Assignment`) | `TaskApprovalNotificationCard` + `BaseTaskApprovalDetailPlugin` host | Post-commit `RunAfterCommit`, cross-app suppressors, pluggable approval host, auto `ActionCompletedAt` | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-tasks/blob/next/docs/NOTIFICATIONS.md) |
| 23 | `bizapps-tasks-github` | Public | 1 | Standard | GitHub sync failure notifications | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-tasks-github/blob/next/docs/NOTIFICATIONS.md) |
| 24 | `bizapps-voting` | Public | 3 | Standard | Ballot open/reminder (24h escalation), high-assurance trustee key ceremony & certification | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/bizapps-voting/blob/next/docs/NOTIFICATIONS.md) |
| 25 | `more-cheese` | Public | 2 | Standard | Public More Cheese reference app: member certification expiring & competition entry judged | [`docs/NOTIFICATIONS.md`](https://github.com/MemberJunction/more-cheese/blob/next/docs/NOTIFICATIONS.md) |

---

## 7. Internal `NotificationEngine` vs. External `CommunicationEngine` Boundary & Anti-Patterns

Choosing the right delivery engine is an architectural invariant across MemberJunction:

| Concern | Correct Mechanism | Why |
| --- | --- | --- |
| **Internal alerts to authenticated MJ Users** (approvals, mentions, job failures, assignments, digests) | **`NotificationEngine`** (`@memberjunction/notifications`) | Enforces `MJ: User Notification Preferences`, `MJ: Scoped Notification Configs`, Unified Inbox `Needs you`, `UserPriority`, Brand Kit email wrapping, `X-MJ-Notification-ID` dedup, Teams/Slack DMs, and Mobile/Web Push. |
| **External communications to customers, members, prospects, or anonymous recipients** (receipts, marketing campaigns, magic-link invitations, external verification links) | **`CommunicationEngine`** (`@memberjunction/communication-engine` — see [Communications Guide](COMMUNICATIONS_GUIDE.md)) | Enforces external jurisdiction regimes, GDPR/CAN-SPAM/TCPA compliance gates, public `/comms/unsubscribe` & preference centers, double opt-in, suppression lists, and webhook bounces. *(Note: `NotificationEngine` internally calls `CommunicationEngine.SendSingleMessage` as its transport for email/SMS/push channels.)* |
| **Ephemeral UI feedback** ("Saved successfully", "Copied to clipboard") | **`SharedService.Instance.CreateSimpleNotification`** | Transient browser toast only — never persisted to `MJ: User Notifications`. |

### Anti-Patterns & Mandatory Guardrails

1. **NEVER write directly to `MJ: User Notifications` (`GetEntityObject('MJ: User Notifications')`)**
   - Direct writes silently bypass user preferences, scoped denies, Brand Kit emails, Teams/Slack DMs, push devices, and provenance fields.
   - **CI-enforced:** [`NotificationWriterCompliance.test.ts`](../packages/MJGlobal/src/__tests__/NotificationWriterCompliance.test.ts) (run by `npm run check:guards`) allows direct instantiation only in the two canonical server writers (`NotificationEngine.ts` and `shareNotification.ts`), reviewed client read-state toggle files (`CLIENT_READ_STATE_TOGGLE_FILES` with `// notification-writer-ok:`), and a frozen pre-Wave-3 ratchet baseline (`KNOWN_LEGACY_WRITER_COUNTS` that may only shrink). Any new direct writer fails CI.
2. **NEVER duplicate delegated `bizapps-tasks` approval notifications**
   - If your app creates an approval task in `bizapps-tasks`, `TaskNotificationHandler` already emits `Task Approval Requested` and settles `ActionCompletedAt` on decision. Register a `BaseTaskApprovalDetailPlugin` instead of emitting a second notification.
3. **NEVER duplicate `MJ: AI Agent Requests` notifications**
   - Interactive agent requests emit `Agent Feedback Request` via `RunAIAgentResolver`, and entity-level lifecycle transitions (reassignment, resolution, and Canon steward fan-out) route through `MJAIAgentRequestEntityServer` → `AgentRequestNotificationBridge` → `agentRequestNotificationHandler.ts` using the same `Agent Feedback Request` type. Do not emit a parallel app-specific notification for the same `MJ: AI Agent Requests` row.
4. **ALWAYS stamp `ActionCompletedAt` on server-side domain resolution**
   - Every notification type with `DefaultNeedsAction: true` MUST have a matching server-side settlement hook that queries open rows (`ResourceRecordID = '<ID>' AND NotificationTypeID = '<TypeID>' AND ActionCompletedAt IS NULL`) under the MJ System user and stamps `ActionCompletedAt = new Date()`. Never leave multi-recipient alerts stranded in other reviewers' `Needs you` queues after one person resolves the underlying item.
5. **ALWAYS emit notifications post-commit and best-effort**
   - Use `RunAfterCommit` / transactional outbox patterns so rolled-back domain writes never send phantom alerts, and wrap `SendNotification()` in `try/catch` + `LogError` so a downstream mail/push hiccup never aborts a committed business transaction.
6. **NEVER use non-literal dynamic `import()` for card registration or rely solely on `ngOnChanges()`**
   - Use `StampClassName` anchors (§5.3) and either setter-backed `@Input()` accessors (Pattern A) or `ngDoCheck()` (Pattern B, §5.4).

---

## 8. Native OS Notifications (Web Push, Electron Tray, Mobile APNs/FCM), Privacy Floors & Quiet Hours

MemberJunction unifies native OS notifications across **Browser**, **Electron Desktop**, and **Mobile (iOS/Android)** behind a single framework-free L0 contract: [`IOSNotificationHostAdapter`](../packages/InteractiveComponents/src/os-notification-host-adapter.ts) (`@memberjunction/interactive-component-types`).

### 8.1 Unified L0 Contract & Smart Unfocused Dispatch

[`OSNotificationService`](../packages/Angular/Generic/notifications/src/lib/os-notification.service.ts) (`@memberjunction/ng-notifications`) auto-selects the active host adapter (**Electron → Browser → Unsupported/SSR**) and enforces three UX invariants:

- **Zero Page-Load Permission Prompts**: `RequestPermission()` is strictly triggered by explicit user gestures (such as the standalone `<mj-os-notification-permission-banner>` component).
- **Unfocused-Only Smart Dispatch**: `Dispatch()` checks `IsWindowUnfocused()` (`document.hidden || !document.hasFocus()`) and returns `{ Delivered: false, SuppressedReason: 'window-focused' }` while the user is actively looking at MJ Explorer (unless `{ ForceOS: true }` for test notifications) — preventing duplicate in-app toast + OS banner spam.
- **Server-Persisted Preferences**: Opt-in/pause state and banner dismissal persist via `UserInfoEngine.Instance` (`MJ: User Settings` key `mj.osNotifications.preferences.v1`) — never browser `localStorage`.

### 8.2 Browser Web Push (`mj-push-sw.js`)

For background delivery when all MJ Explorer tabs are closed:

1. **Subscription**: `OSNotificationService.SubscribeWebPush(vapidPublicKey)` registers the browser's `PushManager` subscription and upserts an `MJ: User Push Devices` row with `Platform = 'Web'`, `Provider = 'WebPush'`, `DeviceToken = endpoint`, and `SubscriptionData = JSON.stringify(subscription.toJSON())`.
2. **Composable Service Worker**: [`mj-push-sw.js`](../packages/Angular/Explorer/service-worker/mj-push-sw.js) layers `push` and `notificationclick` listeners cleanly on top of Angular's `ngsw-worker.js`, focusing an existing same-origin tab (posting `mj:os-notification-click` for SPA deep linking) or opening a validated same-origin URL when no tab is open.

### 8.3 Electron Desktop & Resident Menu-Bar Tray

The Electron shell (`@memberjunction/desktop-app`) provides first-class desktop OS integration:

- **Native Notifications & Badges**: [`DesktopNotificationManager`](../packages/DesktopApp/src/main/notifications-and-deeplinks.ts) displays OS banners with interactive action buttons, maintains dock/taskbar unread badge counts (`SetBadgeCount` / `ClearBadgeCount`), and parses strict `mj://` deep-link routes (`mj://inbox/:threadKey`, `mj://approval/:id`, `mj://chat/:id`, `mj://record/:entity/:id`, `mj://open/<webPath>`).
- **Resident Tray Card Grid**: [`DesktopTrayController`](../packages/DesktopApp/src/main/tray-and-pinned-widgets.ts) hosts a compact 380×480 menu-bar/system-tray popover (`surfaceKind: 'tray'`) pre-wired with **My Day**, **Approvals waiting on me**, and **Quick add**, mirroring recent unread notifications and routing clicks directly into the main shell.
- **Server Hook vs. Real-Time Bridge**: Standard in-app notifications reach Electron desktop banners automatically via `UserNotificationPushBridge` → `MJNotificationService` → `OSNotificationService` (`window.mjDesktopBridge.Notifications`). For explicit server-side pushes, hosts can also register a dispatcher via `NotificationEngine.Instance.RegisterDesktopOSDispatcher(...)`; note that `resolvePreferredChannels` currently returns `desktopOS: false`, so server-side `desktopOS` dispatchers fire only when explicitly requested via `forceDeliveryChannels: { ..., desktopOS: true }`.

### 8.4 Mobile Push (Expo → APNs & FCM)

The React Native / Expo mobile app (`@memberjunction/mobile-app`) wires native iOS APNs and Android FCM delivery end to end:

- **Multi-Device Registration**: [`notifications.ts`](../packages/MobileApp/src/data/services/notifications.ts) and [`push-token-store.ts`](../packages/MobileApp/src/data/services/push-token-store.ts) mint an Expo push token (supporting iOS provisional quiet authorization and degrading cleanly on simulators) and upsert an `MJ: User Push Devices` row keyed by stable per-installation ID (`Platform = 'iOS' | 'Android'`, `Provider = 'Expo'`), so a user's phone and tablet coexist without overwriting each other. Signing out or toggling Push off deactivates only that installation's row (`IsActive = false`).
- **Server Dispatch & Automatic Stale-Token Cleanup**: `NotificationEngine.DispatchPushNotifications` dispatches via [`ExpoPushProvider`](../packages/Communication/providers/expo-push/src/ExpoPushProvider.ts) (`Provider = 'Expo Push'`) with safe deep-link `pushData` (`notificationType`, `notificationId`, `resourceEntityName`, `resourceRecordId`, `resourceConfiguration`) and automatically deactivates any device returning `DeviceNotRegistered` from APNs/FCM.

### 8.5 Privacy Floors & Quiet Hours

Notifications cross sensitive trust boundaries (lock screens, OS notification centers, shared email inboxes, mobile push gateways). MemberJunction enforces defense-in-depth across every surface:

- **Privacy Floors**:
  - **Zero Secrets in Push Payloads**: `NotificationEngine.buildPushMessage` includes only opaque deep-link identifiers (`notificationId`, `resourceEntityName`, `resourceRecordId`) in `pushData` — never auth tokens, credentials, or session secrets.
  - **Strict Deep-Link Sanitization**: Both [`os-notification-host-adapter.ts`](../packages/InteractiveComponents/src/os-notification-host-adapter.ts) and [`mj-push-sw.js`](../packages/Angular/Explorer/service-worker/mj-push-sw.js) reject ASCII control characters, protocol-relative URLs (`//`), and dangerous schemes (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`); `mj-push-sw.js` enforces same-origin navigation on click.
  - **Per-User WebSocket & RLS Isolation**: `UserNotificationPushBridge` tags every real-time event with `ownerUserId`, enforced server-side by `StatusUpdatesFilter`; `MJ: User Notifications` and `MJ: User Push Devices` are protected by native DB RLS.
  - **Domain Content Redaction**: Sensitive apps withhold restricted content from notification bodies and outbound emails — for example, `bizapps-community` strips post excerpts on `Needs Redaction` flags, `bizapps-referrals` withholds seeker contact PII and free-text matter details until conflict clearance, and `bizapps-collaboration` enforces `Team`-band vs. `Shared`-band reach checks before dispatch.
- **Quiet Hours & Do Not Disturb (DND)**:
  - **Desktop OS DND**: `DesktopNotificationManager` honors OS-level Do Not Disturb and manual DND overrides, suppressing non-urgent banners (`SuppressedReason: 'do-not-disturb'`) while optionally letting `Urgent: true` alerts break through (`AllowUrgentDuringDnd`).
  - **Browser Pause & Foreground Quiet**: `OSNotificationService.SetEnabledPreference(false)` pauses OS banners (`do-not-disturb`), and Mobile's `ConfigureNotificationHandler` keeps foreground banners quiet (`shouldPlaySound: false`, `shouldSetBadge: false`) while supporting iOS provisional quiet authorization.
  - **Server-Side Outbound Quiet Hours**: Outbound email and SMS communications flowing through `CommunicationEngine`'s compliance pipeline evaluate [`QuietHoursRuleDriver`](../packages/Communication/engine/src/compliance/rules/QuietHoursRuleDriver.ts) against the recipient's IANA timezone, deferring non-exempt sends until the quiet window closes; org admins can also lock off noisy channels per scope/origin via `MJ: Scoped Notification Configs` (`IsLocked = true`).

---

## 9. Admin Notification Channels & Outbound Setup

Administrators can inspect live outbound configuration readiness, manage per-type channel defaults, and verify end-to-end delivery from a single screen in **Communication → Compliance & Admin → Notification Channels** (and in the embedded Communication Dashboard right alongside **Branded Email Preview**), powered by [`NotificationAdminChannelsComponent`](../packages/Angular/Explorer/dashboards/src/Communication/notification-admin-channels.component.ts) and the admin-guarded GraphQL operations on [`NotificationClientConfigResolver`](../packages/MJServer/src/resolvers/NotificationClientConfigResolver.ts).

### 9.1 Live Outbound Channel Readiness & `APP_BASE_URL` Health Check

`GetNotificationAdminChannelsStatus` (strictly restricted to `Owner` users or callers holding `CanUpdate` on `MJ: User Notification Types`, and guaranteed secret-free) reports real-time readiness across all six outbound channels:

- **Public Link Health (`APP_BASE_URL`)**: Displays a prominent warning whenever `APP_BASE_URL` (and `notifications.appBaseUrl` / `MJ_MAGIC_LINK_EXPLORER_URL`) is unset, alerting admins that outbound emails and Teams/Slack DMs will omit `"Open in Inbox"` deep-link buttons.
- **Email**: Shows the active notification provider (`SendGrid`, `Microsoft Graph`, `Postmark`, `Gmail`, `SMTP`), configured `From` address, template-fallback setting, and an **Agent Inbox / Mailbox Sender** dropdown populated from active agent `MJ: Inbox Accounts` so outbound notification replies route back into an agent mailbox.
- **Microsoft Teams & Slack**: Reports live bot adapter registration on MJAPI, active `MJ: Messaging Apps` and webhook counts, reachable DM users out of active users, and `MJ: Scoped Notification Targets` channel targets.
- **Browser Web Push (VAPID)**: Reports VAPID keypair readiness, a compact copyable public-key preview (private keys are never returned), `Web Push` provider status, and active browser subscription count.
- **Mobile Push (Expo APNs/FCM)**: Reports `Expo Push` provider status, `EXPO_ACCESS_TOKEN` presence, active iOS & Android device counts, and the org-wide lock-screen privacy floor (`MinPrivacyMode`).
- **SMS (Twilio / Carrier Chain)**: Reports the ordered failover carrier chain (`Twilio`, `Telnyx`, `SignalWire`), active send-capable carriers, message type, and carrier credential readiness.

![Admin Notification Channels & Outbound Setup overview showing APP_BASE_URL health banner and live channel status cards](assets/notifications/11_admin_notification_channels_overview.png)

### 9.2 One-Click Live Test Send & Per-Type Channel Defaults Matrix

- **One-Click Live Test Send** (`SendNotificationChannelTest`): Dispatches a real test notification strictly to the authenticated admin's own `UserID` across any combination of **In-App**, **Email** (including optional Agent Inbox sender routing), **Teams / Slack**, **Push (Web + Mobile)**, and **SMS**, returning a structured per-channel delivery receipt and live diagnostic messages.
- **Per-Type Channel Defaults Matrix**: Searchable, filterable matrix over all `MJ: User Notification Types` records with inline toggles for `DefaultInApp`, `DefaultEmail`, `DefaultSMS`, `DefaultMessaging`, `DefaultPush`, `DefaultDesktopOS`, `DefaultPriority` (`Low` / `Normal` / `High`), and `DefaultNeedsAction` — persisted immediately through `BaseEntity` (`MJUserNotificationTypeEntity`).

![One-Click Live Test Send delivery receipt and Per-Type Channel Defaults Matrix persisted via BaseEntity](assets/notifications/12_admin_notification_channels_test_and_matrix.png)

---

## Related Guides

- [Unified Inbox Guide](UNIFIED_INBOX_GUIDE.md) — Multi-channel Email/Teams/Slack/Spaces workspace, Front Door Context Panel, and triage workflows.
- [Communications Guide](COMMUNICATIONS_GUIDE.md) — External messaging, compliance regimes, quiet hours, suppressions, and public `/comms` routes.
- [Brand Kits and Brands Guide](BRAND_KITS_AND_BRANDS_GUIDE.md) — Authoring and publishing Brand Kits, color palettes, and raster logos used by branded notification emails.
- [Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md) — Native SQL Server and PostgreSQL RLS enforcement covering `MJ: User Notifications` and `MJ: User Push Devices`.
