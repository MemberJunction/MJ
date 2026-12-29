# `@memberjunction/inbox-core`

Framework-agnostic **L0 headless engines & models** (`@memberjunction/inbox-core`) and **L1 Vanilla DOM controllers** (`@memberjunction/inbox-core/dom`) powering MemberJunction's Unified Inbox across Angular (`@memberjunction/ng-inbox`, `@memberjunction/ng-inbox-workspace`) and React (`@memberjunction/inbox-react`).

> Zero Angular, React, or MemberJunction runtime dependencies. Every stylesheet uses `--mj-*` semantic design tokens strictly (light & dark theme native).

## Subpath Exports

| Import Path | Layer | Contents |
|---|---|---|
| `@memberjunction/inbox-core` | **L0** | Pure data models, `InboxUserSettings` parser/serializer + legacy migration, cancelable `Before*`/`After*` events, stream state engine, compose/reply engine, monotonic governance resolver, redaction preflight, deterministic rules & search engines. |
| `@memberjunction/inbox-core/dom` | **L1** | Vanilla DOM controllers (`MJInboxWorkspaceController`, `MJInboxThreadListController`, `MJInboxThreadDetailController`, `MJInboxComposerController`, `MJInboxComposeModalController`, `MJInboxChannelRegistryController`, `MJInboxAttachModalController`, `MJInboxRulesController`). |
| `@memberjunction/inbox-core/styles/inbox-widgets.css` | **L1 CSS** | Semantic-token-only stylesheet (`--mj-*` tokens, zero hardcoded hex/rgb colors). |

## Extensible Triage & Workflow Surfaces

- **Triage Provenance Popover (`MJInboxThreadDetailController`):** Clicking the `AI Triage` / `Rule` or Priority chip opens a calm popover displaying `Reasoning`, `Confidence %`, `Matched Rules`, `Smart Override` badge, inline & detailed `Follow-Up` deadlines, clickable `Recommended Actions` (with inline 2-step `Confirm` LEFT / `Cancel` RIGHT confirmation for confirmation-required actions), and `Tune in Settings`.
- **Meeting Invite Scheduling Card (`BuildMeetingInviteCard` + `meeting-invite.engine.ts`):** Renders provider-agnostic Outlook-caliber scheduling cards above message bodies (and compact scheduling previews in `MJInboxThreadListController`) with local timezone/duration formatting, strictly `https:`-validated 1-click Join buttons (`Teams`, `Zoom`, `Google Meet`, `Webex`), optimistic `Accept` / `Tentative` / `Decline` segmented RSVP controls (`OnRespondToMeetingInvite`) with error rollback, and collapsible attendee RSVP lists — 100% semantic `--mj-*` tokens.
- **Settings Drawer → `AI & Categories` (`MJInboxRulesController`):**
  - **Personal AI Triage Steering** persisted into unified `InboxUserSettings` (`Inbox/UserSettings`).
  - **Test & Dry-Run Triage Plan:** `Preview on Last 20 Threads` calls `OnSimulateTriagePlan` (read-only) and renders a `Before → After` diff table, `Skips AI ($0)` indicators, and `Undo Last Plan Change` (`OnRollbackTriagePlan`).
  - **Source Tag & Correlation Sync:** Two clean global toggles (`Sync MJ tags back to source` and `Write MJ correlation ID to source metadata`) updating all active supported accounts and saving user defaults.
  - **Connected Provider Capabilities:** Lists active connected accounts formatted cleanly as `Provider — address` (e.g. `Outlook — claire@cheese-federation.org`) with their declared action badges (`Move to Folder`, `Flag for Follow-Up`, `Sync Categories`, `Emoji Reactions`).
- **Composer, Reading & Document Preview Surfaces:**
  - **Live Inline Markdown Shortcuts (`TryApplyInlineMarkdownShortcut`) & Outbound Normalization (`NormalizeOutboundInboxHtml`):** Converts `` `code` ``, ```` ```code``` ````, `**bold**`, and `*italic*` as you type and normalizes remaining literal backticks on send.
  - **Outlook-Style Linger Before Marking Read (`AutoMarkReadDelaySeconds`):** Cancellable dwell timer (default `2s`; presets `Instant`, `1s`, `2s`, `3s`, `5s`, `10s`) persisted in `InboxUserSettings.Reading`.
  - **Teams-Style Document Thumbnail Cards & Slide-In Side-by-Side Preview Pane:** Rich `.mj-inbox-att-doc-card` attachment cards with lazy `OnGetAttachmentThumbnail` thumbnails and a resizable side-by-side preview pane (`Presentation: 'pane'`, persisted `PreviewPaneWidthPx`).
  - **Per-Account Sync Lookback Window & Backfill:** Configurable `7d` / `30d` / `90d` / `1 year` presets bounded by `MaxSyncLookbackDays` plus `Load older history` (`OnLoadOlderHistory`).

## Unified `InboxUserSettings` Usage

```typescript
import {
  INBOX_USER_SETTINGS_KEY,
  ParseInboxUserSettings,
  SerializeInboxUserSettings,
  InboxUserSettingsToLayoutPrefs,
} from '@memberjunction/inbox-core';

// Transparently migrates legacy Inbox/LayoutState & Inbox/TriageSteering when Inbox/UserSettings is absent
const settings = ParseInboxUserSettings(rawUnifiedJson, rawLegacyLayoutJson, rawLegacySteeringText);
const layoutPrefs = InboxUserSettingsToLayoutPrefs(settings);
const serialized = SerializeInboxUserSettings(settings);
```

See [`guides/INBOX_EXTENSIBLE_TRIAGE_GUIDE.md`](../../../guides/INBOX_EXTENSIBLE_TRIAGE_GUIDE.md) for the full architecture, security posture, and Coach API reference.
