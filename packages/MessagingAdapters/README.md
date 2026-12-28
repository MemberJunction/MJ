# @memberjunction/messaging-adapters

Slack and Microsoft Teams integrations for MemberJunction AI agents. Receive messages from messaging platforms, route them to MJ AI agents via `AgentRunner.RunAgentInConversation()`, and stream rich formatted responses back to users.

## Overview

This package provides ready-to-use server extensions that connect messaging platforms to MJ AI agents:

- **Slack** — Webhook + Socket Mode integration with Block Kit rich formatting, interactive modals, slash commands, and HMAC-SHA256 signature verification
- **Microsoft Teams** — Bot Framework integration with Adaptive Card formatting, form handling, and JWT validation

Built on the [`@memberjunction/server-extensions-core`](../ServerExtensionsCore/) framework, these adapters are auto-discovered by MJServer via `@RegisterClass` and turned on in `mj.config.cjs` — no MJServer source code changes needed.

The Teams apps and Slack apps are records in `MJ: Messaging Apps`, one for each agent on each platform, plus one All agents app for each platform. An admin sets them up in the **Agent Relay** app in MJ Explorer, on its **Microsoft Teams** and **Slack** pages. `mj.config.cjs` holds no app IDs and no secrets.

## Features

- **Multi-agent routing** — Users can @mention different agents (e.g., `@Research Agent`). 4-pass name matching handles full names, prefixes, bare names, and anywhere-in-message patterns. Thread affinity remembers the agent across follow-up messages.
- **Agent delegation** — When an agent returns `payload.invokeAgent`, the adapter auto-delegates to the target agent (up to 3 chained hops), mirroring MJ Explorer behavior.
- **User identity mapping** — Platform user emails are mapped to MJ `UserInfo` records for proper per-user permission scoping. Falls back to a configured service account.
- **Streaming responses** — Progressive message updates as the agent generates content, with configurable throttle intervals to avoid rate limiting.
- **Rich formatting** — Markdown responses convert to Slack Block Kit blocks or Teams Adaptive Cards, with agent identity headers, artifact deep-links, action buttons, response forms, and metadata footers.
- **Conversation context** — Thread history is passed to agents for multi-turn conversations. MJ Conversations and Artifacts are automatically created.
- **Interactive forms** — Response forms render as Slack modals or Teams Adaptive Card forms, with round-trip back to the agent.
- **Slash commands** — Slack slash commands auto-generated from agent names, with config overrides.
- **Deep links** — "View in MJ Explorer" buttons link to artifacts and conversations.
- **Reports** — A report (an artifact that MJ Explorer runs as a live component, such as a Skip report) is shown as its title and description with an "Open report" button. With `ReportPreviewImages`, a picture of the report made on the server follows the reply. Before the report has code (Skip writes requirements first), the picture shows the HTML mockup from the requirements, marked "(mockup)". A report saved in a component registry, such as a finished Skip report, is fetched from that registry first. See the [setup guide](SETUP_GUIDE.md#reports).
- **Platform-specific auth** — Slack uses HMAC-SHA256 signature verification with replay protection; Teams uses Bot Framework JWT validation.
- **Dual Slack connection modes** — HTTP webhooks (production) or Socket Mode (local dev, no public URL needed).

## Quick Start

See **[SETUP_GUIDE.md](SETUP_GUIDE.md)** for detailed step-by-step instructions including Slack App creation, Azure Bot registration, and Teams manifest setup.

### Slack (minimal config)

```javascript
// mj.config.cjs
module.exports = {
  serverExtensions: [{
    Enabled: true,
    DriverClass: 'SlackMessagingExtension',
    RootPath: '/webhook/slack',
    Settings: {
      DefaultAgentName: 'Sage',
      ContextUserEmail: 'bot@company.com',
    }
  }]
};
```

#### Slack apps

Each Slack app record has a `Slack App` credential (`botToken`, `signingSecret`, and `appToken` for Socket Mode), named `Slack app: <app name>`.

| Route | App |
|---|---|
| `POST {RootPath}`, `POST {RootPath}/interact`, `POST {RootPath}/slash` | The All agents app |
| `POST {RootPath}/apps/:path`, `POST {RootPath}/apps/:path/interact` | The agent app with this path |
| `GET {RootPath}/agent-icons/<agent id>.png?v=<key>` | Agent icons (no login, rate limited, active agents only) |

- Each request must pass the Slack signature check with the signing secret of its app. Else the route returns 401, and the app's state is Failed.
- A `url_verification` request for a path with no running app gets its challenge back, so Slack can check the request URL before the app is saved in MJ. Other requests to such a path get 404.
- An app with Socket Mode connects with its app-level token and uses no route.
- An agent app answers only for its agent. Slash commands go to the All agents app only.
- MJAPI rebuilds an app when its record or credential changes. No restart is needed.
- On the first start, when no Slack All agents app exists, MJAPI saves one named MJ from `BotToken` and `SigningSecret` (or `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET`). With `ConnectionMode: 'socket'`, it also saves `AppToken` (or `SLACK_APP_TOKEN`) and turns on Socket Mode. It gets the App ID from Slack with `auth.test` and `bots.info`. After that, MJAPI reads only the records, and you can remove these settings. MJAPI never runs an app from these settings directly.
- Slack gets the agent icons only when the server `publicUrl` uses `https://`. See [SETUP_GUIDE.md](SETUP_GUIDE.md#agent-icons).

### Teams (minimal config)

```javascript
// mj.config.cjs
module.exports = {
  serverExtensions: [{
    Enabled: true,
    DriverClass: 'TeamsMessagingExtension',
    RootPath: '/webhook/teams',
    Settings: {
      DefaultAgentName: 'Sage',
      ContextUserEmail: 'bot@company.com',
    }
  }]
};
```

#### Teams apps

Each Teams app record has a `Teams App` credential (`tenantId`, `clientId`, `clientSecret`), named `Teams app: <app name>`.

- The All agents app (no agent) answers at `RootPath` (`/webhook/teams`). It sends the DM notifications and the job alerts.
- An agent app answers at `RootPath/<path>` (for example `/webhook/teams/sage`) and always runs its own agent.
- On the first start, when no Teams All agents app exists, MJAPI saves one named MJ from `MicrosoftAppId`, `MicrosoftAppPassword` and `MicrosoftAppTenantId` (or `MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD` and `MICROSOFT_APP_TENANT_ID`). After that, MJAPI reads only the records, and you can remove these settings. MJAPI never runs an app from these settings directly.
- MJAPI rebuilds an app when its record or credential changes. No restart is needed.
- Add and edit apps in Explorer > Agent Relay > Microsoft Teams, or with the **Add to Teams** button on an AI Agent form.
- A Teams app record holds only a client-secret login (single-tenant or multi-tenant). `UserAssignedMsi` is not supported.
- A multi-tenant app (tenant `botframework.com`) accepts Teams messages only from the tenants in `AllowedTenantIDs`. Set that list for a multi-tenant app.

#### Credentials

- MJ reads and writes the app logins only through `CredentialEngine`, with the subsystem `Agent Relay`. MJ field-level encryption encrypts them.
- Two apps of a platform cannot have the same name, because each credential name holds the app name.
- When you delete an AI agent, MJ deletes the agent's app records but keeps each app's credential record. MJAPI stops the app at its next refresh or at the next restart. Delete the credential in Credentials.

### Tree-Shaking Prevention

Ensure the `@RegisterClass` decorators fire at module load time:

```typescript
import { LoadMessagingAdapters } from '@memberjunction/messaging-adapters';
LoadMessagingAdapters();
```

## Architecture

```
                    ┌─────────────────────────────────────┐
                    │           mj.config.cjs             │
                    │  serverExtensions: [{               │
                    │    DriverClass: 'SlackMessaging...'  │
                    │    Settings: { ... }                │
                    │  }]                                 │
                    └──────────────┬──────────────────────┘
                                   │
                    ┌──────────────▼──────────────────────┐
                    │      ServerExtensionLoader          │
                    │  ClassFactory.CreateInstance(        │
                    │    BaseServerExtension, driverClass  │
                    │  )                                  │
                    └──────────────┬──────────────────────┘
                                   │
              ┌────────────────────┼────────────────────┐
              │                    │                     │
    ┌─────────▼──────────┐ ┌──────▼──────────┐ ┌───────▼─────────┐
    │ SlackMessaging      │ │ TeamsMessaging   │ │ YourCustom      │
    │ Extension           │ │ Extension        │ │ Extension       │
    │ POST /webhook/slack │ │ POST /webhook/   │ │                 │
    │ POST .../interact   │ │      teams       │ │                 │
    │ POST .../slash      │ │                  │ │                 │
    │ GET .../agent-icons │ │                  │ │                 │
    └─────────┬──────────┘ └──────┬──────────┘ └─────────────────┘
              │                    │
    ┌─────────▼──────────┐ ┌──────▼──────────┐
    │ SlackAdapter        │ │ TeamsAdapter     │
    │  extends            │ │  extends         │
    │  BaseMessaging-     │ │  BaseMessaging-  │
    │  Adapter            │ │  Adapter         │
    └─────────┬──────────┘ └──────┬──────────┘
              │                    │
              └────────┬───────────┘
                       │
              ┌────────▼────────┐
              │ BaseMessaging   │
              │ Adapter         │
              │ (orchestration) │
              │                 │
              │ 1. Resolve user │
              │ 2. Resolve agent│
              │ 3. Fetch thread │
              │ 4. Run agent    │
              │ 5. Delegation   │
              │ 6. Format resp  │
              │ 7. Send/update  │
              └─────────────────┘
```

## Settings Reference

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `DefaultAgentName` | `string` | (required) | Default MJ AI Agent name |
| `ContextUserEmail` | `string` | (required) | Fallback service account email |
| `AllowFallbackUser` | `boolean` | `false` | Allow unmapped senders to fall back to `ContextUserEmail` (opt-in; fail-closed by default) |
| `AllowedAgentIDs` | `string[]` | — | Optional allow-list of MJ AI Agent IDs for the `All Agents` app (intersected with per-user RBAC; `Assigned Agents` apps override this default with their explicitly assigned agents) |
| `ConversationIdleTimeoutMs` | `number` | `7200000` | Sliding inactivity timeout (ms) for rolling thread-map entries (2h default; `0` disables). Mapped users route to their durable per-(user, agent) home conversation after rollover or restart unless `/new` is used |
| `BotToken` | `string` | — | Slack Bot User OAuth Token (`xoxb-...`). Read once, to save the Slack All agents app on the first start (Slack only) |
| `SigningSecret` | `string` | — | Slack signing secret. Read once, with `BotToken` (Slack only) |
| `AppToken` | `string` | — | Slack app-level token for Socket Mode (`xapp-...`). Read once, with `BotToken`, when `ConnectionMode` is `'socket'` (Slack only) |
| `ConnectionMode` | `'http' \| 'socket'` | `'http'` | The connection mode of the imported Slack All agents app (Slack only) |
| `MaxThreadMessages` | `number` | `50` | Max thread messages for conversation context |
| `ShowTypingIndicator` | `boolean` | `true` | Show typing indicator while processing |
| `DisableDelegation` | `boolean` | `false` | Turn off delegation detection; set it on a bot pinned to one agent |
| `StreamingUpdateIntervalMs` | `number` | `1000` | Min interval between streaming updates (ms) |
| `ExplorerBaseURL` | `string` | — | MJ Explorer URL for "View in Explorer" buttons |
| `SlashCommands` | `Record<string, string>` | — | Slash command → agent name mapping (Slack only) |
| `MicrosoftAppId` | `string` | — | Azure Bot App ID. Read once, to save the Teams All agents app on the first start (Teams only) |
| `MicrosoftAppPassword` | `string` | — | Azure Bot client secret. Read once, to save the Teams All agents app on the first start (Teams only) |
| `MicrosoftAppTenantId` | `string` | — | Entra ID (Azure AD) Tenant ID — required for Teams tenant verification on all app types (or set `AllowedTenantIDs`) |
| `AllowedTenantIDs` | `string[]` | — | Additional trusted Entra tenant IDs for multi-tenant Teams deployments (Teams only) |
| `MicrosoftAppType` | `string` | auto | `'SingleTenant'`, `'MultiTenant'`, or `'UserAssignedMsi'` (Teams only) |
| `ReportPreviewImages` | `'Off' \| 'DirectMessages' \| 'AllChats'` | `'Off'` | Post a picture of a report after the reply. The picture is made on the server in a headless Chromium browser with the sender's data permissions. Everyone in the chat can see it, and the platform keeps it with the message. Needs a Playwright Chromium on the server (`npx playwright install chromium`) |

## Exported Utilities

The package exports shared formatting utilities useful for building custom adapters:

```typescript
import {
    // Base utilities
    BaseMessagingAdapter,
    splitMarkdownIntoSections,
    convertToSlackMrkdwn,
    truncateText,
    splitTextIntoChunks,

    // Slack
    SlackAdapter,
    SlackMessagingExtension,
    markdownToBlocks,
    verifySlackSignature,
    handleSlackInteraction,
    buildRichResponse,
    buildAgentContextBlock,
    buildFormModal,

    // Teams
    TeamsAdapter,
    TeamsMessagingExtension,
    markdownToAdaptiveCard,
    buildRichAdaptiveCard,

    // Tree-shaking prevention
    LoadMessagingAdapters,
} from '@memberjunction/messaging-adapters';
```

## Building a Custom Adapter

To add support for a new messaging platform (Discord, Google Chat, etc.):

1. Create a class extending `BaseMessagingAdapter` and implement all abstract methods
2. Create a `BaseServerExtension` subclass with `@RegisterClass` that sets up routes
3. Add a formatter that converts Markdown to your platform's rich format
4. Optionally add a block/card builder for rich layouts

See `SlackAdapter.ts` and `SlackMessagingExtension.ts` for a complete reference implementation.

## Testing

```bash
npm run test           # Run the package's unit tests
npm run test:watch     # Watch mode
npm run test:coverage  # With coverage report
```

Test suites cover every module:

| Test File | Tests | Coverage |
|-----------|-------|----------|
| `BaseMessagingAdapter.test.ts` | 40 | Core orchestration, agent resolution, thread affinity, delegation |
| `message-formatter.test.ts` | 28 | Markdown parsing, text splitting, Slack mrkdwn conversion |
| `slack-formatter.test.ts` | 10 | Markdown → Block Kit conversion |
| `slack-block-builder.test.ts` | 57 | Rich layouts, truncation, payload limits, "View Full" |
| `slack-routes.test.ts` | 10 | HMAC-SHA256 verification, replay attack prevention |
| `slack-interactivity.test.ts` | 19 | Modal forms, button routing, form submissions |
| `SlackAdapter.test.ts` | 12 | Event mapping, mention parsing, typing indicators |
| `SlackMessagingExtension.test.ts` | 26 | HTTP/Socket mode, signature verification, slash commands |
| `TeamsAdapter.test.ts` | 31 | Activity mapping, form extraction, streaming |
| `TeamsMessagingExtension.test.ts` | 12 | Bot Framework routing, JWT validation |
| `teams-formatter.test.ts` | 7 | Markdown → Adaptive Card TextBlock |
| `teams-card-builder.test.ts` | 52 | Rich card composition, actions, forms, payload limits |

## Known Limitations

- **Teams thread history**: Teams multi-turn history is persisted in `MJ: Conversation Details` (no Microsoft Graph `ChannelMessage.Read.All` permission needed). Messages posted by other channel members outside the bot's turns are not included in context, and the thread-to-conversation map resets on server restart (mapped users' home conversations survive restarts).
- **Full response store**: The "View Full" button in Slack stores content in memory with a 30-minute TTL. Content is lost on server restart.
- **Saved DM conversations**: Teams keeps each user's DM conversation in `MJ: Messaging App User Conversations` after the user sends the bot a DM or installs the app, so the bot can message that user after a restart. When the user removes the app, or Teams answers a DM with 403 `MessageWritesBlocked` (the user blocked or removed the app), the saved conversation is deleted. Teams may not give the user's email at the remove event; then the saved conversation is deleted at the next DM that Teams refuses.
- **Max delegation hops**: Agent delegation chains limited to 3 hops.
- **Report pictures**: A picture shows the first screen only, at the time it was made. Reports that need a click or a filter before they show data give a picture of the start screen. The server must have a Playwright Chromium.

## Related Packages

- [`@memberjunction/server-extensions-core`](../ServerExtensionsCore/) — The extension framework this package builds on
- [`@memberjunction/server`](../MJServer/) — MJServer that loads and manages extensions
- [`@memberjunction/ai-agents`](../AI/Agents/) — Agent execution engine (`AgentRunner`)
- [`@memberjunction/ai-core-plus`](../AI/CorePlus/) — Agent types and execution result structures

### PowerPoint attachment images

Set `MJ_SLIDES_ASSET_ORIGINS` to comma-separated HTTPS origins such as `https://media.example.org,https://logos.example.org` to embed approved remote photos and logos. Use trusted media hosts only. Requests omit credentials and reject redirects. With no configured origins, attachments use embedded images only and describe omitted media in the file description.
