# @memberjunction/ng-notifications

Angular singleton service for managing user notifications in MemberJunction applications. Provides both temporary UI notifications (MJ toasts) and persistent database-backed notifications via the User Notifications entity.

## Installation

```bash
npm install @memberjunction/ng-notifications
```

## Overview

The notification service acts as a centralized hub for all notifications across the application. It automatically subscribes to MemberJunction global events, manages real-time push notification updates via GraphQL WebSockets, and maintains an observable stream of unread notification counts.

```mermaid
flowchart TD
    subgraph Sources["Notification Sources"]
        A["Application Code"]
        B["MJGlobal Events"]
        C["Push Notifications (WebSocket)"]
    end
    subgraph Service["MJNotificationService (Singleton)"]
        D["CreateSimpleNotification()"]
        E["CreateNotification()"]
        F["Notification State"]
    end
    subgraph Outputs["Outputs"]
        G["MJ Toast"]
        H["UserNotification Entity (DB)"]
        I["Notifications$ Observable"]
        J["UnreadCount$ Observable"]
    end

    A --> D
    A --> E
    B --> D
    C --> F
    D --> G
    E --> H
    F --> I
    F --> J

    style Sources fill:#2d6a9f,stroke:#1a4971,color:#fff
    style Service fill:#7c5295,stroke:#563a6b,color:#fff
    style Outputs fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Usage

### Module Import

```typescript
import { MJNotificationsModule } from '@memberjunction/ng-notifications';

@NgModule({
  imports: [MJNotificationsModule]
})
export class YourModule {}
```

### Simple (Transient) Notifications

```typescript
import { MJNotificationService } from '@memberjunction/ng-notifications';

// Via singleton instance
MJNotificationService.Instance.CreateSimpleNotification(
  'Record saved successfully',
  'success',
  3000  // auto-hide after 3 seconds
);

// Error notification without auto-hide
MJNotificationService.Instance.CreateSimpleNotification(
  'Failed to load data',
  'error'
);
```

### Rich Notifications

A toast with an image (or icon), a bold title and a line of detail, drawn on the surface tokens with the brand colour as its accent — so a white-label brand ramp themes it. Used for agent completions.

```typescript
MJNotificationService.Instance.CreateRichNotification({
  title: 'Sage finished',
  message: 'in Quarterly planning',
  imageUrl: agent.LogoURL,            // falls back to iconClass, then a generic robot icon
  hideAfter: 5000,
  dedupeKey: `agent-completion:${conversationId}`,
  context: { conversationId, agentId: agent.ID, agentName: agent.Name }
});
```

Rich notifications use `dedupeKey` to combine repeated announcements. A new announcement can replace a deferred toast before it appears. Once visible, its wording stays fixed.

For `agent-completion:${conversationId}`, supply the persisted **reply** ID as `context.messageId` on both the server push and the chat event. The service keeps separate replies clickable and remembers a displayed reply for the 10-second push window, even after dismissal. Legacy events without a reply ID use the conversation as a fallback. This affects only the toast. Server pushes still refresh the bell and unread count.

Hosts that brand the assistant themselves set `CompletionImageUrlResolver` so the toast wears the same face as the chat bubbles:

```typescript
MJNotificationService.Instance.CompletionImageUrlResolver = () => this.AssistantAvatarUrl;
```

### Persistent (Database) Notifications

```typescript
const notification = await MJNotificationService.Instance.CreateNotification(
  'Report Ready',
  'Your monthly sales report has been generated',
  reportResourceTypeId,  // optional resource type ID
  reportId,              // optional resource record ID
  { format: 'pdf' },    // optional configuration JSON
  true                   // display UI notification immediately
);
```

### Accessing Notification State

```typescript
// All notifications
const all = MJNotificationService.UserNotifications;

// Unread only
const unread = MJNotificationService.UnreadUserNotifications;

// Unread count
const count = MJNotificationService.UnreadUserNotificationCount;

// Refresh from server
await MJNotificationService.RefreshUserNotifications();
```

## API Reference

### MJNotificationService

| Method | Description |
|--------|-------------|
| `CreateSimpleNotification(message, style?, hideAfter?)` | Display a temporary toast notification |
| `CreateRichNotification(options)` | Display a rich toast (image/icon, title, detail) with per-key de-duplication and optional deferral — see `MJRichNotificationOptions` |
| `CompletionImageUrlResolver` (property) | Host hook returning the image for agent-completion toasts; wins over the caller's `imageUrl` |
| `CreateNotification(title, message, resourceTypeId?, resourceRecordId?, config?, displayToUser?)` | Create a persistent notification in the database |
| `PushStatusUpdates()` | Returns an Observable for real-time push notifications |

| Static Property | Type | Description |
|-----------------|------|-------------|
| `Instance` | `MJNotificationService` | Singleton instance |
| `UserNotifications` | `UserNotificationEntity[]` | All user notifications |
| `UnreadUserNotifications` | `UserNotificationEntity[]` | Unread notifications only |
| `UnreadUserNotificationCount` | `number` | Count of unread notifications |

### Notification Styles

| Style | Use Case |
|-------|----------|
| `'success'` | Completed operations, confirmations |
| `'error'` | Failed operations, validation errors |
| `'warning'` | Important notices requiring attention |
| `'info'` | General information |
| `'none'` | Unstyled notification |

## Event Integration

The service automatically handles these MJGlobal events:

- **`MJEventType.LoggedIn`** -- Refreshes notifications and subscribes to push updates
- **`MJEventType.DisplaySimpleNotificationRequest`** -- Displays notifications from any part of the application
- **`MJEventType.ComponentEvent`** (`UserNotificationsUpdated`) -- Refreshes the notification list

## `Comment Mention` Notifications & Deep-Linking

`@mention` notifications sent from anchored record comments, MJ Docs, MJ Sheets, MJ Slides, and conversations are persisted with the `Comment Mention` notification type and carry deep-link metadata (`ResourceRecordID`, `ResourceTypeName`, `conversationId`, `conversationDetailId`, `anchorType`, `anchorKey`, `suggestionId`) in `ResourceConfiguration`. Clicking a notification in MJ Explorer's notification popover routes through `@memberjunction/ng-explorer-core`'s notification action helpers to focus the exact record field, doc block, sheet range, or slide region.

## Related Guides

- [Anchored Conversations & Record Comments Guide](../../../../guides/ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md)
- [MJ Docs, Comments & Notes Guide](../../../../guides/MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md)
- [Communications Guide](../../../../guides/COMMUNICATIONS_GUIDE.md)
- [Navigation & Routing Guide](../../../../guides/NAVIGATION_AND_ROUTING_GUIDE.md)

## Dependencies

- [@memberjunction/core](../../../MJCore/readme.md) -- Metadata, UserInfo
- [@memberjunction/core-entities](../../../MJCoreEntities/readme.md) -- UserNotificationEntity
- [@memberjunction/global](../../../MJGlobal/README.md) -- MJGlobal event system
- [@memberjunction/graphql-dataprovider](../../../GraphQLDataProvider/README.md) -- Push notification subscriptions
