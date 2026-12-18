---
"@memberjunction/core": minor
"@memberjunction/interactive-component-types": minor
"@memberjunction/notifications": minor
"@memberjunction/communication-expo-push": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/integration-test-suite": minor
---

Add unified OS notification L0 contract (`IOSNotificationHostAdapter`), `MJ: User Push Devices` schema and `Push` notification channel columns (SQL Server + PostgreSQL parity), and `NotificationEngine` push/desktopOS dispatch:

- **`@memberjunction/interactive-component-types`**: Publish framework-free L0 `IOSNotificationHostAdapter` contract (`GetPermissionState`, `RequestPermission`, `Show`, `Dismiss`, `SetBadgeCount`, `OnClick`), payload/deep-link/action types, badge normalization, and runtime type guards.
- **Schema & Metadata (SQL Server + PostgreSQL parity)**: Add `MJ: User Push Devices` entity (`UserID`, `Platform`, `Provider`, `DeviceToken`, `SubscriptionData`, `InstallationID`, `DeviceName`, `AppSlug`, `IsActive`, `LastSeenAt`, `LastError`, `LastErrorAt`), `UserNotificationType.DefaultPush`, `UserNotificationPreference.PushEnabled`, and `ScopedNotificationConfig.Push` (with `pg-migrate-v2` baked CodeGen PG counterpart). Seed declarative metadata for `Push` base message type, `Expo Push` communication provider, self-only RLS permissions and `AllowCaching: false` / `NotCloneable` protection on `MJ: User Push Devices`, and generated ORM/GraphQL/Angular form artifacts.
- **`@memberjunction/notifications` & `@memberjunction/communication-expo-push` & `@memberjunction/server`**: Extend `NotificationEngine` and `ScopedNotificationConfigResolver` with the `push` channel and a `desktopOS` dispatcher hook; load active `MJ: User Push Devices` scoped to the recipient (with graceful fallback to legacy `MJ: User Settings` `mobile.pushDeviceToken`), dispatch via `Expo Push`, and automatically deactivate devices (`IsActive = false`) and record `LastError` on `DeviceNotRegistered` receipts.
