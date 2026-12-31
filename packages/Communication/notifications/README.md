# @memberjunction/notifications

Unified notification engine for MemberJunction that handles in-app, email, SMS and chat app direct message delivery based on notification types and user preferences. This server-side package coordinates between the MJ entity system, template engine, and communication engine to deliver notifications through the appropriate channels.

## Architecture

```mermaid
graph TD
    subgraph notif["@memberjunction/notifications"]
        NE["NotificationEngine\n(Singleton)"]
        TYPES["SendNotificationParams\nNotificationResult\nDeliveryChannels"]
    end

    subgraph entities["MJ Entity System"]
        UNT["UserNotificationTypes"]
        UNP["UserNotificationPreferences"]
        UNN["UserNotifications\n(In-App Records)"]
    end

    subgraph comm["@memberjunction/communication-engine"]
        CE["CommunicationEngine"]
    end

    subgraph templates["@memberjunction/templates"]
        TE["TemplateEngineServer"]
    end

    subgraph providers["Delivery Channels"]
        INAPP["In-App\n(Database Record)"]
        EMAIL["Email\n(via SendGrid)"]
        SMS["SMS\n(via Twilio)"]
        CHAT["Messaging\n(registered chat apps,\nsuch as Teams)"]
    end

    NE -->|reads types| UNT
    NE -->|checks prefs| UNP
    NE -->|creates| UNN
    NE -->|sends via| CE
    CE -->|renders| TE
    UNN --> INAPP
    CE --> EMAIL
    CE --> SMS
    NE -->|direct message via| CHAT

    style notif fill:#7c5295,stroke:#563a6b,color:#fff
    style entities fill:#2d6a9f,stroke:#1a4971,color:#fff
    style comm fill:#2d8659,stroke:#1a5c3a,color:#fff
    style templates fill:#b8762f,stroke:#8a5722,color:#fff
    style providers fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Installation

```bash
npm install @memberjunction/notifications
```

## Usage

### Sending a Notification

```typescript
import { NotificationEngine } from '@memberjunction/notifications';
import { SendNotificationParams } from '@memberjunction/notifications';

const engine = NotificationEngine.Instance;
await engine.Config(false, contextUser);

const params: SendNotificationParams = {
    userId: 'user-uuid',
    typeNameOrId: 'Agent Completion',
    title: 'Agent Run Finished',
    message: 'Your AI agent has completed processing.',
    templateData: {
        agentName: 'Data Analyzer',
        duration: '2m 34s'
    },
    resourceTypeId: 'resource-type-uuid',
    resourceRecordId: 'agent-run-uuid',
    resourceConfiguration: { conversationId: 'conv-uuid' }
};

const result = await engine.SendNotification(params, contextUser);

if (result.success) {
    console.log('Channels used:', result.deliveryChannels);
    // { inApp: true, email: true, sms: false }
}
```

### Forcing Delivery Channels

Override user preferences and type defaults by specifying exact channels:

```typescript
const result = await engine.SendNotification({
    userId: 'user-uuid',
    typeNameOrId: 'System Alert',
    title: 'Critical Error',
    message: 'Database connection lost',
    forceDeliveryChannels: {
        inApp: true,
        email: true,
        sms: true
    }
}, contextUser);
```

## Channel Resolution Logic

```mermaid
flowchart TD
    START["SendNotification()"] --> FORCE{"forceDeliveryChannels\nspecified?"}
    FORCE -->|Yes| USE_FORCE["Use forced channels directly"]
    FORCE -->|No| CHECK_PREFS{"User preference\nexists?"}
    CHECK_PREFS -->|Yes| CHECK_ENABLED{"Preference\nenabled?"}
    CHECK_ENABLED -->|No| ALL_OFF["All channels disabled\n(user opted out)"]
    CHECK_ENABLED -->|Yes| CHECK_ALLOW{"Type allows\nuser preference?"}
    CHECK_ALLOW -->|Yes| USE_PREFS["Use user preference\nper-channel settings"]
    CHECK_ALLOW -->|No| USE_DEFAULTS["Use type defaults"]
    CHECK_PREFS -->|No| USE_DEFAULTS

    style START fill:#2d6a9f,stroke:#1a4971,color:#fff
    style USE_FORCE fill:#2d8659,stroke:#1a5c3a,color:#fff
    style USE_PREFS fill:#2d8659,stroke:#1a5c3a,color:#fff
    style USE_DEFAULTS fill:#b8762f,stroke:#8a5722,color:#fff
    style ALL_OFF fill:#7c5295,stroke:#563a6b,color:#fff
```

The engine resolves delivery channels with this priority:

1. **Force override**: If `forceDeliveryChannels` is set, use it directly
2. **User opt-out**: If user preference exists but `Enabled` is false, all channels are disabled
3. **User preference**: If the notification type allows user preferences, use per-channel settings (`InAppEnabled`, `EmailEnabled`, `SMSEnabled`, `MessagingEnabled`)
4. **Type defaults**: Fall back to `DefaultInApp`, `DefaultEmail`, `DefaultSMS`, `DefaultMessaging` from the notification type

## Delivery Channels

| Channel | How It Works |
|---------|-------------|
| **In-App** | Creates a `UserNotification` entity record in the database. Synchronous, instant. |
| **Email** | Renders the notification type's `EmailTemplateID` via `TemplateEngineServer`, then sends through `CommunicationEngine` using the configured email provider (SendGrid by default). Fire-and-forget (async). |
| **SMS** | Renders the notification type's `SMSTemplateID` via `TemplateEngineServer`, then sends through `CommunicationEngine` using the configured SMS provider (Twilio by default). Fire-and-forget (async). |
| **Messaging** | Gives the title, message and type name to each registered chat app, which sends a direct message from its bot. Fire-and-forget (async). With no chat app registered, nothing is sent and `messagingSent` is `false`. |

### Chat apps for the Messaging channel

A chat app implements `NotificationMessagingSender` and registers itself when its server extension starts. The engine keeps one sender for each `PlatformName`; a second registration with the same name replaces the first. A sender that fails is logged and does not stop the others.

```typescript
import { NotificationEngine, NotificationMessagingSender, MessagingNotification } from '@memberjunction/notifications';

class MyChatAppSender implements NotificationMessagingSender {
    public readonly PlatformName = 'MyChatApp';
    public async SendNotification(user: UserInfo, notification: MessagingNotification): Promise<boolean> {
        // Send notification.Title and notification.Message to the user as a direct message.
        return true;
    }
}

NotificationEngine.Instance.RegisterMessagingSender(new MyChatAppSender());
// On shutdown:
NotificationEngine.Instance.UnregisterMessagingSender('MyChatApp');
```

`@memberjunction/messaging-adapters` registers Teams this way (`TeamsNotificationSender`). The Messaging channel is off by default for every notification type (`DefaultMessaging` is `false`).

### Choosing the email and SMS provider

The provider is a Communication Provider name, taken from the first of:

| Channel | `mj.config.cjs` | Environment variable | Default |
|---|---|---|---|
| Email | `notifications.emailProvider` | `NOTIFICATION_EMAIL_PROVIDER` | `SendGrid` |
| SMS | `notifications.smsProviders` (ordered list), then `notifications.smsProvider` | `NOTIFICATION_SMS_PROVIDERS` (comma-separated), then `NOTIFICATION_SMS_PROVIDER` | `Twilio` only (when active and able to send) |

**SMS is bring-your-own-carrier.** The SMS setting is an ordered fallback chain: each provider is tried in turn until
one accepts the message (for example `smsProviders: ['Telnyx', 'Twilio']`). Only a failure the carrier itself reports
moves on to the next provider. The chain stops on a compliance-gate block (a decision about the recipient, not a
carrier failure), on a local message-processing failure such as a template error (it would fail on every carrier), and
on any thrown error such as a compliance-gate database failure (fail closed — never risk a second carrier sending an
SMS the first may already have accepted). Providers with `SupportsSending = false` are skipped.

With nothing configured, **Twilio alone** is used, exactly as before — and only while its provider row is active and
can send; a disabled Twilio fails the send with a message telling you to set `NOTIFICATION_SMS_PROVIDERS`. Other
carriers (Telnyx and SignalWire are seeded as providers) are never auto-discovered as fallbacks: multi-carrier
failover is opt-in through an explicit list. The provider message type defaults to `Standard SMS`
(`notifications.smsMessageType` / `NOTIFICATION_SMS_MESSAGE_TYPE`); a listed provider without that name is sent as its
own SMS-based message type. Phone numbers are masked in logs.

A name that is not a configured Communication Provider fails the send with a message naming the setting it came from
(in a list, unknown names are logged and skipped as long as at least one name is valid). A Microsoft 365 deployment sets the email provider to `MSGraph`; MS Graph sends as the From mailbox, so `NOTIFICATION_FROM_EMAIL` must be a mailbox the app registration is allowed to send as.

### Scoped configs: locks, malformed rows and uncached recipients

- A `Deny` on a locked row turns the channel off regardless of specificity, and the recipient's own preference cannot turn it back on.
- `Priority` is reserved. Rows are sorted by it inside a specificity level, but a `Deny` beats an `Allow` at the same level whatever their order, so it decides nothing today.
- A row whose `SecondaryScopes` is not a JSON object is skipped and logged once; saving such a row is refused.
- A recipient missing from the user cache has their roles read from `MJ: User Roles`. If that read fails, every role-scoped locked `Deny` for the type applies.

## Type Definitions

### SendNotificationParams

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `userId` | `string` | Yes | Target user ID |
| `typeNameOrId` | `string` | Yes | Notification type name or UUID |
| `title` | `string` | Yes | Short title (in-app display, email subject) |
| `message` | `string` | Yes | Full notification message |
| `templateData` | `Record<string, unknown>` | No | Data for email/SMS template rendering |
| `resourceTypeId` | `string` | No | Link notification to a resource type |
| `resourceRecordId` | `string` | No | Link notification to a specific record |
| `resourceConfiguration` | `object` | No | Navigation context stored as JSON |
| `forceDeliveryChannels` | `DeliveryChannels` | No | Override channel resolution |

### NotificationResult

| Property | Type | Description |
|----------|------|-------------|
| `success` | `boolean` | Overall operation success |
| `inAppNotificationId` | `string` | ID of created in-app notification |
| `emailSent` | `boolean` | Whether email delivery was initiated |
| `smsSent` | `boolean` | Whether SMS delivery was initiated |
| `messagingSent` | `boolean` | Whether the notification was given to at least one registered chat app |
| `deliveryChannels` | `DeliveryChannels` | Resolved channels used |
| `errors` | `string[]` | Error messages if any |

### DeliveryChannels

```typescript
interface DeliveryChannels {
    inApp: boolean;
    email: boolean;
    sms: boolean;
    messaging?: boolean; // chat app direct messages; omitted means off
}
```

## `Comment Mention` Notification Handler

`src/mentionNotificationHandler.ts` exports `CreateCommentMentionHandler` and `RegisterCommentMentionNotificationHandler`, wiring `@memberjunction/core-entities`'s mention notification hook into `NotificationEngine`:

- Dispatches the dedicated **`Comment Mention`** notification type (`metadata/notifications/.comment-mention-type.json`), honoring per-user In-App / Email / SMS preferences and rendering the **`Comment Mention - Email`** template (`metadata/templates/templates/comment-mention-email.html`).
- Populates deep-link `resourceConfiguration` fields (`DomainName`, `ResourceTypeName`, `ResourceRecordID`, plus anchor metadata) and email `templateData` (`authorName`, `resourceName`, `anchorLabel`, `commentPreview`, `resourceUrl`, `isAnchored`).

## Related Guides

- [Communications Guide](../../../guides/COMMUNICATIONS_GUIDE.md)
- [Anchored Conversations & Record Comments Guide](../../../guides/ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md)
- [MJ Docs, Comments & Notes Guide](../../../guides/MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md)

## Dependencies

| Package | Purpose |
|---------|---------|
| `@memberjunction/core` | BaseEngine, Metadata, UserInfo, logging |
| `@memberjunction/core-entities` | UserNotification, UserNotificationType entities |
| `@memberjunction/communication-engine` | CommunicationEngine for email/SMS delivery |
| `@memberjunction/communication-types` | Message class |
| `@memberjunction/templates` | TemplateEngineServer for rendering |
| `@memberjunction/sqlserver-dataprovider` | UserCache for server-side user lookup |

## Development

```bash
npm run build    # Compile TypeScript
```
