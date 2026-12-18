# @memberjunction/ng-messaging-apps

## 6.3.0-edge.6

### Minor Changes

- 976e255: Add normalized external messaging app hosting (`MJ: Messaging Apps`, `MJ: Messaging App Agents`) and scoped channel notification routing (`MJ: Scoped Notification Targets`), plus the `Messaging` direct-message channel across user notification types, preferences, and scoped notification configs.
  - **Normalized schema:** `MessagingApp` links to `CommunicationProvider` (seeded with `Microsoft Teams` and `Slack` under the `Messaging` base message type) and stores encrypted secrets in `Credential`. `MessagingAppAgent` maps N:M agent assignments for `Assigned Agents` apps. `ScopedNotificationTarget` routes notification types and scoped entity records (such as failed scheduled job runs) to external chat channels without adding platform-specific columns to `ScheduledJob`.
  - **Unified runtime & notifications:** `NotificationEngine` loads `MJ: Scoped Notification Targets` and dispatches both personal DMs and scoped channel alerts through a unified `MessagingNotificationSender` for Teams and Slack. `ScheduledJobEngine` and `NotificationManager` pass job scope and run status to `NotificationEngine`.
  - **4 Remote Operations:** `MessagingApps.GetStatus`, `MessagingApps.VerifyCredentials`, `MessagingApps.Save`, and `MessagingApps.BuildManifest`. Deleting an app uses standard entity `Delete()` with cascade cleanup of child assignments, targets, and unreferenced credentials.
  - **Explorer UI & CLI:** `@memberjunction/ng-messaging-apps` powers the Agent Relay Microsoft Teams and Slack pages and the AI Agent publish buttons. `mj teams manifest` builds Teams app packages from `MJ: Messaging Apps` records.

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/ai-engine-base@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ng-base-types@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
