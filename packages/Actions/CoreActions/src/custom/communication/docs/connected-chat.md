# Connected Chat (Microsoft Teams, Slack & Google Chat)

> [Core Actions Root](../../../../README.md) / [Communication](../README.md) / **Connected Chat**

On-demand, strictly owner-scoped read access to a user's connected workplace chat accounts across **Microsoft Teams**, **Slack**, and **Google Chat**.

---

## Architecture & Components

| Component | Source File | Responsibility |
|---|---|---|
| `ListConnectedChatChannelsAction` (`List My Connected Chat Channels`) | [`connected-chat-read.action.ts`](../connected-chat-read.action.ts) | Lists channels/spaces (and DMs only when explicitly opted in) across the caller's connected chat providers |
| `ReadConnectedChatMessagesAction` (`Read Connected Chat Messages`) | [`connected-chat-read.action.ts`](../connected-chat-read.action.ts) | Reads recent channel/space messages or thread replies, wrapping returned content in `UntrustedContentEnvelope` |
| `ConnectedChatService` | [`connected-chat.service.ts`](../connected-chat.service.ts) | Provider-agnostic read service handling Microsoft Teams, Slack, and Google Chat REST calls |
| `DefaultConnectedChatPreferenceLoader` | [`connected-chat.service.ts`](../connected-chat.service.ts) | Loads `MJ: User Work Surface Preferences` strictly under `contextUser` to enforce channel exclusions and DM opt-in |

---

## Security & Credential Requirements

1. **Owner-Only Per-User OAuth:** Tokens are resolved strictly for `params.ContextUser` via `DefaultUserDelegatedOAuthTokenResolver` with `RequireExplicitBinding: true` (an agent/application must be explicitly bound in `MJ: User Connected Account Bindings`). Never escalates to organization-wide credentials.
2. **No Caller Override:** Passing user-impersonation parameters is rejected with `FORBIDDEN_PARAMETER_OVERRIDE`.
3. **Work Surface Preferences:** `DefaultConnectedChatPreferenceLoader` enforces:
   - Excluded channels -> `CHANNEL_EXCLUDED`
   - Direct messages disabled by default unless explicitly opted in -> `DIRECT_MESSAGES_DISABLED`
4. **Prompt-Injection Defense:** `Read Connected Chat Messages` returns `UntrustedContentEnvelope` so downstream AI agents clearly distinguish third-party chat text from trusted system instructions.
5. **Result Codes:** `SUCCESS`, `NOT_AUTHORIZED`, `NOT_CONNECTED`, `INSUFFICIENT_SCOPES`, `CHANNEL_EXCLUDED`, `DIRECT_MESSAGES_DISABLED`, `INVALID_PARAMS`, `FORBIDDEN_PARAMETER_OVERRIDE`, `OPERATION_FAILED`.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

// 1. Discover channels across connected providers
const channels = await ActionEngineServer.Instance.RunAction({
    ActionName: 'List My Connected Chat Channels',
    Params: [{ Name: 'Provider', Value: 'Slack' }],
    ContextUser: currentUser,
});

// 2. Read recent messages in a specific channel
const messages = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Read Connected Chat Messages',
    Params: [
        { Name: 'Provider', Value: 'Slack' },
        { Name: 'ChannelID', Value: 'C0123456789' },
        { Name: 'Limit', Value: 25 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Communication README](../README.md)
- [Webhooks & Messaging Guide](./webhooks-and-messaging.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
