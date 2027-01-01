---
"@memberjunction/core-entities": minor
"@memberjunction/theme-engine": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-brand-kits": minor
"@memberjunction/ng-pages": minor
"@memberjunction/communication-engine": minor
---

Wave 0 schema, PostgreSQL parity, metadata, and CodeGen for Notifications in the Unified Inbox:
- Adds `Priority` (`Low | Normal | High`), `NeedsAction`, `ActionCompletedAt`, and four nullable provenance foreign keys (`SourceApplicationID`, `SourceAgentID`, `SourceConversationDetailID`, `SourceInboxMessageID`) plus composite feed/count indexes on `MJ: User Notifications`.
- Adds `DefaultPriority`, `DefaultNeedsAction`, `CardDriverClass`, `WrapInBrandKit`, and `BrandKitID` on `MJ: User Notification Types` while preserving the existing numeric `Priority` sort column.
- Adds `UserPriority` on `MJ: User Notification Preferences`.
- Makes `BrandKitAsset.FileID` nullable, adds `BrandKitAsset.ExternalURL` with HTTPS and source-presence CHECK constraints, and updates `IBrandWebTokens` / `IBrandKitAssetSnapshotItem` / `@memberjunction/theme-engine` for external logo URLs.
- Adds an idempotent data migration granting `MJ: User Applications` (`IsActive = 1`) for the Inbox app to existing active users who have no existing Inbox row.
- Seeds admin-configurable share fan-out settings (`NotificationShareFanOutEnabled`, `NotificationShareFanOutMaxRecipients`), notification type defaults, and `Inbox.ListFeed` / `Inbox.GetNotification` / `Inbox.PreviewNotificationEmail` / `Inbox.SendTestNotificationEmail` remote operations.
