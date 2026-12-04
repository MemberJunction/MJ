# Messaging Adapters Setup Guide

Step-by-step guide for connecting Slack and Microsoft Teams to MemberJunction AI agents.

## Prerequisites

- MJAPI server running (or ability to start it)
- At least one active AI Agent in your MJ database (e.g., "Sage")
- An MJ user email to use as the service account (fallback identity for agent execution)
- For HTTP mode: a publicly reachable URL for your MJAPI server (use ngrok for local dev)

---

## Permissions Summary

### Slack Permissions

The Slack bot requires these **Bot Token OAuth Scopes** (configured under OAuth & Permissions):

| Scope | Required? | Purpose |
|-------|-----------|---------|
| `chat:write` | **Yes** | Post messages and replies in channels and DMs |
| `chat:write.customize` | **Yes** | Post with per-agent username and avatar (e.g., "Sage" icon instead of generic bot icon) |
| `files:write` | **Yes** | Upload generated files and images as real attachments. Without it Slack returns `missing_scope`, which is logged and swallowed — the reply posts and the file silently never arrives |
| `channels:history` | **Yes** | Read thread history in public channels for multi-turn conversation context |
| `groups:history` | **Yes** | Read thread history in private channels for multi-turn conversation context |
| `im:history` | **Yes** | Read thread history in DMs for multi-turn conversation context |
| `users:read` | **Yes** | Look up user profiles for identity mapping |
| `users:read.email` | **Yes** | Retrieve user email addresses to map Slack users to MJ users |
| `app_mentions:read` | **Yes** | Receive events when users @mention the bot |
| `commands` | Optional | Required only if you configure slash commands (e.g., `/sage`, `/research`) |
| `connections:write` | Socket Mode only | Required for the App-Level Token used by Socket Mode |

**Bot Event Subscriptions** (configured under Event Subscriptions):

| Event | Purpose |
|-------|---------|
| `message.im` | Receive direct messages to the bot |
| `message.channels` | Receive messages in public channels (needed for thread replies) |
| `message.groups` | Receive messages in private channels (needed for thread replies) |
| `app_mention` | Receive @mention events in channels |

### Teams / Azure Bot Service Permissions

The Teams bot requires an **Azure Bot Service** registration with a Microsoft App ID and Password.

**Azure Bot Service Configuration:**

| Setting | Value |
|---------|-------|
| **Type of App** | Single Tenant (recommended) or Multi Tenant |
| **Messaging endpoint** | `https://your-server.com/webhook/teams` |
| **Microsoft Teams channel** | Must be enabled under Channels |

**Microsoft App Registration (Azure AD):**

The App ID created by Azure Bot Service is an Azure AD app registration. The default permissions are sufficient — no additional Microsoft Graph API permissions are needed for basic messaging. The Bot Framework SDK handles authentication automatically using the App ID and Password.

| Permission | Required? | Purpose |
|------------|-----------|---------|
| (none beyond default) | — | Bot Framework handles JWT validation and message routing automatically |
| `ChannelMessage.Read.All` | Future | Will be needed when Teams thread history is implemented (not yet required) |

**Teams App Manifest Permissions:**

In your `manifest.json`, these scopes control where the bot can operate:

| Manifest Field | Value | Purpose |
|----------------|-------|---------|
| `bots[].scopes` | `["personal", "team", "groupChat"]` | Where the bot can be used — personal (DMs), team channels, and group chats |
| `permissions` | `["identity", "messageTeamMembers"]` | Bot can identify users and send messages to team members |
| `validDomains` | `["your-server.com"]` | Domains the bot can link to (for "View in MJ Explorer" buttons) |

---

## Part 1: Slack Integration

### Step 1: Create a Slack App

1. Go to [api.slack.com/apps](https://api.slack.com/apps) and click **Create New App**
2. Choose **From scratch**, name your app (e.g., "MJ Bot"), and select your workspace

### Step 2: Configure OAuth Scopes

Go to **OAuth & Permissions** and add these **Bot Token Scopes**:

| Scope | Purpose |
|-------|---------|
| `chat:write` | Post messages |
| `chat:write.customize` | Post with per-agent username and avatar |
| `files:write` | Upload generated files and images as attachments |
| `channels:history` | Read thread history in public channels |
| `groups:history` | Read thread history in private channels |
| `im:history` | Read thread history in DMs |
| `users:read` | Look up user profiles |
| `users:read.email` | Map Slack users to MJ users by email |
| `app_mentions:read` | Receive @mention events |

### Step 3: Enable Event Subscriptions

Go to **Event Subscriptions**:

1. Toggle **Enable Events** to ON
2. Set **Request URL** to: `https://your-server.com/webhook/slack`
   - Slack will send a verification challenge — MJAPI handles this automatically
   - For local dev with ngrok: `https://abc123.ngrok.io/webhook/slack`
3. Under **Subscribe to bot events**, add:
   - `message.im` — DMs to the bot
   - `message.channels` — Messages in public channels (for thread replies)
   - `message.groups` — Messages in private channels (for thread replies)
   - `app_mention` — @mentions of the bot
4. Click **Save Changes**

### Step 4: Enable Interactivity (for buttons, modals, forms)

Go to **Interactivity & Shortcuts**:

1. Toggle **Interactivity** to ON
2. Set **Request URL** to: `https://your-server.com/webhook/slack/interact`
3. Click **Save Changes**

This enables:
- "View Full Response" button (opens modal with complete content)
- Agent response forms (modal input fields)
- Form choice buttons (quick-select options)
- Action buttons from agent responses

### Step 5: Configure Slash Commands (optional)

Go to **Slash Commands** and create commands like:

| Command | Request URL | Description |
|---------|-------------|-------------|
| `/sage` | `https://your-server.com/webhook/slack/slash` | Ask Sage a question |
| `/research` | `https://your-server.com/webhook/slack/slash` | Ask the Research Agent |

All slash commands point to the same URL — the adapter routes by command name.

Slash commands are also auto-generated from agent names: an agent named "Research Agent" automatically gets `/research`. Config overrides take precedence.

### Step 6: Install the App

Go to **Install App** and click **Install to Workspace**. After installation, copy:

- **Bot User OAuth Token** (`xoxb-...`) — this is `SLACK_BOT_TOKEN`
- **Signing Secret** (from **Basic Information** → **App Credentials**) — this is `SLACK_SIGNING_SECRET`

### Step 7: Configure MJAPI

Add environment variables to your `.env` file:

```bash
SLACK_BOT_TOKEN=xoxb-your-token-here
SLACK_SIGNING_SECRET=your-signing-secret-here
MJ_BOT_DEFAULT_AGENT_NAME=Sage
MJ_BOT_CONTEXT_USER_EMAIL=bot@yourcompany.com
MJ_EXPLORER_BASE_URL=https://explorer.yourcompany.com
```

Add to `mj.config.cjs`:

```javascript
module.exports = {
  serverExtensions: [
    {
      Enabled: true,
      DriverClass: 'SlackMessagingExtension',
      RootPath: '/webhook/slack',
      Settings: {
        DefaultAgentName: process.env.MJ_BOT_DEFAULT_AGENT_NAME || 'Sage',
        ContextUserEmail: process.env.MJ_BOT_CONTEXT_USER_EMAIL || 'bot@yourcompany.com',
        BotToken: process.env.SLACK_BOT_TOKEN,
        SigningSecret: process.env.SLACK_SIGNING_SECRET,
        ConnectionMode: 'http',
        MaxThreadMessages: 50,
        StreamingUpdateIntervalMs: 1500,
        ExplorerBaseURL: process.env.MJ_EXPLORER_BASE_URL || 'http://localhost:4201',
      }
    }
  ]
};
```

### Step 8: Start MJAPI

```bash
npm run start:api
```

Watch the logs for:
```
Server extension 'SlackMessagingExtension' initialized: Slack extension loaded (HTTP mode) for agent Sage
  Routes: POST /webhook/slack, POST /webhook/slack/interact, POST /webhook/slack/slash, GET /webhook/slack/agent-icons/:agentID.png
```

**Agent icons.** In HTTP mode, the Slack extension serves agent icons at `GET {RootPath}/agent-icons/<agent id>.png?v=<key>`, for example `/webhook/slack/agent-icons/<agent id>.png?v=<key>`. Slack downloads these images with no login, so the route needs no MJ login. It uses the same per-IP rate limit as the other Slack routes, and it serves icons only for active agents (other IDs get 404). `v` changes when the agent's logo, icon class or the accent color changes. The adapter sends this URL as the message `icon_url` (with the `chat:write.customize` scope) only when the server `publicUrl` (`MJAPI_PUBLIC_URL`) starts with `https://`. Otherwise it sends the agent's `LogoURL` when that is an `https://` URL, else Slack shows the default bot icon. Socket Mode has no icon route.

### Step 9: Test It

1. Open Slack and DM your bot — it should respond using the default agent
2. In a channel, @mention the bot: `@MJ Bot what is MemberJunction?`
3. Try @mentioning a specific agent: `@MJ Bot @Research Agent what is quantum computing?`
4. Try a slash command: `/sage what's the weather like?`

---

## Part 1b: Slack Socket Mode (Local Development)

Socket Mode uses a WebSocket connection instead of HTTP webhooks. **No public URL or ngrok needed** — ideal for local development.

### Additional Setup

1. Go to your Slack App → **Basic Information** → **App-Level Tokens**
2. Click **Generate Token and Scopes**
3. Name it (e.g., "socket-mode"), add scope `connections:write`
4. Copy the token (`xapp-...`) — this is `SLACK_APP_TOKEN`
5. Go to **Socket Mode** and toggle it ON
6. Go to **Interactivity & Shortcuts** and toggle **Interactivity** ON

   Socket Mode does not use the Request URL on that page — leave it blank — but the toggle
   itself still gates whether Slack delivers button clicks and modal submissions at all. With it
   off, buttons render and do nothing, and an agent that asks a question through a form cannot be
   answered.

### Configuration

```bash
# .env
SLACK_APP_TOKEN=xapp-your-app-token-here
```

```javascript
// mj.config.cjs
{
  Enabled: true,
  DriverClass: 'SlackMessagingExtension',
  RootPath: '/webhook/slack',
  Settings: {
    DefaultAgentName: 'Sage',
    ContextUserEmail: 'bot@yourcompany.com',
    BotToken: process.env.SLACK_BOT_TOKEN,
    AppToken: process.env.SLACK_APP_TOKEN,
    ConnectionMode: 'socket',  // <-- Socket Mode
    // SigningSecret not needed for Socket Mode
  }
}
```

Watch for: `Slack Socket Mode connected`

---

## Part 2: Microsoft Teams Integration

### Step 1: Register a Bot in Azure

1. Go to the [Azure Portal](https://portal.azure.com)
2. Search for **Azure Bot** and click **Create**
3. Fill in:
   - **Bot handle**: Your bot's unique identifier
   - **Subscription**: Your Azure subscription
   - **Resource group**: Create new or use existing
   - **Type of App**: Choose **Single Tenant** (recommended) or **Multi Tenant**
   - **Creation type**: Create new Microsoft App ID
4. Click **Create** and wait for deployment

### Step 2: Get App Credentials

1. Go to your bot resource → **Configuration**
2. Copy the **Microsoft App ID**
3. Click **Manage Password** → **New client secret**
4. Copy the secret value — this is `MICROSOFT_APP_PASSWORD`
5. Note the **Tenant ID** if using Single Tenant

### Step 3: Configure the Messaging Endpoint

1. In your bot resource → **Configuration**
2. Set **Messaging endpoint** to: `https://your-server.com/webhook/teams`

### Step 4: Enable Teams Channel

1. Go to your bot resource → **Channels**
2. Click **Microsoft Teams** and follow the prompts to enable it
3. Accept the terms of service

### Step 5: Create a Teams App Manifest

Create a Teams app package (a `.zip` file) containing `manifest.json`:

```json
{
  "$schema": "https://developer.microsoft.com/en-us/json-schemas/teams/v1.16/MicrosoftTeams.schema.json",
  "manifestVersion": "1.16",
  "version": "1.0.0",
  "id": "YOUR-APP-GUID",
  "developer": {
    "name": "Your Company",
    "websiteUrl": "https://yourcompany.com",
    "privacyUrl": "https://yourcompany.com/privacy",
    "termsOfUseUrl": "https://yourcompany.com/terms"
  },
  "name": {
    "short": "MJ Bot",
    "full": "MemberJunction AI Bot"
  },
  "description": {
    "short": "AI agent assistant",
    "full": "Chat with MemberJunction AI agents directly in Teams"
  },
  "icons": {
    "color": "color.png",
    "outline": "outline.png"
  },
  "accentColor": "#264FAF",
  "bots": [
    {
      "botId": "YOUR-MICROSOFT-APP-ID",
      "scopes": ["personal", "team", "groupChat"],
      "supportsFiles": false,
      "isNotificationOnly": false
    }
  ],
  "permissions": ["identity", "messageTeamMembers"],
  "validDomains": ["your-server.com"]
}
```

Include `color.png` (192x192) and `outline.png` (32x32) icons in the zip.

### Step 6: Install in Teams

**For development/testing:**
1. Open Teams → Apps → **Manage your apps**
2. Click **Upload a custom app** → **Upload for me or my teams**
3. Select your `.zip` package

**For organization-wide deployment:**
1. Go to [Teams Admin Center](https://admin.teams.microsoft.com)
2. **Teams apps** → **Manage apps** → **Upload new app**
3. Upload your `.zip` package
4. Set up app policies to control who can use it

### Step 7: Configure MJAPI

Add environment variables:

```bash
MICROSOFT_APP_ID=your-app-id-guid
MICROSOFT_APP_PASSWORD=your-client-secret
MICROSOFT_APP_TENANT_ID=your-tenant-id  # Required: the bot accepts Teams messages only from this tenant
```

The bot accepts Teams activities only from the tenant in `MICROSOFT_APP_TENANT_ID` (or `MicrosoftAppTenantId`), plus any tenants in `AllowedTenantIDs`. It refuses activities from every other tenant, and with no tenant set it refuses all Teams activities. For a Multi Tenant bot, put each customer tenant ID in `AllowedTenantIDs`.

Add to `mj.config.cjs`:

```javascript
module.exports = {
  serverExtensions: [
    {
      Enabled: true,
      DriverClass: 'TeamsMessagingExtension',
      RootPath: '/webhook/teams',
      Settings: {
        DefaultAgentName: process.env.MJ_BOT_DEFAULT_AGENT_NAME || 'Sage',
        ContextUserEmail: process.env.MJ_BOT_CONTEXT_USER_EMAIL || 'bot@yourcompany.com',
        MicrosoftAppId: process.env.MICROSOFT_APP_ID,
        MicrosoftAppPassword: process.env.MICROSOFT_APP_PASSWORD,
        MicrosoftAppTenantId: process.env.MICROSOFT_APP_TENANT_ID,
        MaxThreadMessages: 50,
        StreamingUpdateIntervalMs: 2000,
        ExplorerBaseURL: process.env.MJ_EXPLORER_BASE_URL || 'http://localhost:4201',
      }
    }
  ]
};
```

### Step 8: Start and Test

```bash
npm run start:api
```

Watch for:
```
Server extension 'TeamsMessagingExtension' initialized: Teams messaging extension loaded for agent Sage
  Routes: POST /webhook/teams
```

Test by DM-ing the bot in Teams or @mentioning it in a channel.

---

## Part 3: Running Both Platforms Together

Both adapters can run simultaneously in a single MJAPI instance:

```javascript
// mj.config.cjs
module.exports = {
  serverExtensions: [
    {
      Enabled: true,
      DriverClass: 'SlackMessagingExtension',
      RootPath: '/webhook/slack',
      Settings: {
        DefaultAgentName: process.env.MJ_BOT_DEFAULT_AGENT_NAME || 'Sage',
        ContextUserEmail: process.env.MJ_BOT_CONTEXT_USER_EMAIL || 'bot@yourcompany.com',
        BotToken: process.env.SLACK_BOT_TOKEN,
        SigningSecret: process.env.SLACK_SIGNING_SECRET,
        ConnectionMode: 'http',
        MaxThreadMessages: 50,
        StreamingUpdateIntervalMs: 1500,
        ExplorerBaseURL: process.env.MJ_EXPLORER_BASE_URL || 'http://localhost:4201',
      }
    },
    {
      Enabled: true,
      DriverClass: 'TeamsMessagingExtension',
      RootPath: '/webhook/teams',
      Settings: {
        DefaultAgentName: process.env.MJ_BOT_DEFAULT_AGENT_NAME || 'Sage',
        ContextUserEmail: process.env.MJ_BOT_CONTEXT_USER_EMAIL || 'bot@yourcompany.com',
        MicrosoftAppId: process.env.MICROSOFT_APP_ID,
        MicrosoftAppPassword: process.env.MICROSOFT_APP_PASSWORD,
        MicrosoftAppTenantId: process.env.MICROSOFT_APP_TENANT_ID,
        MaxThreadMessages: 50,
        StreamingUpdateIntervalMs: 2000,
        ExplorerBaseURL: process.env.MJ_EXPLORER_BASE_URL || 'http://localhost:4201',
      }
    }
  ]
};
```

---

## Environment Variables Reference

| Variable | Required For | Description |
|----------|-------------|-------------|
| `SLACK_BOT_TOKEN` | Slack | Bot User OAuth Token (`xoxb-...`) |
| `SLACK_SIGNING_SECRET` | Slack (HTTP) | App signing secret for webhook verification |
| `SLACK_APP_TOKEN` | Slack (Socket) | App-Level Token (`xapp-...`) for Socket Mode |
| `MICROSOFT_APP_ID` | Teams | Azure Bot Service App ID |
| `MICROSOFT_APP_PASSWORD` | Teams | Azure Bot Service client secret |
| `MICROSOFT_APP_TENANT_ID` | Teams | Microsoft Entra tenant ID. The bot accepts Teams messages only from this tenant and `AllowedTenantIDs` |
| `MJ_BOT_DEFAULT_AGENT_NAME` | Both | Default agent name (e.g., "Sage") |
| `MJ_BOT_CONTEXT_USER_EMAIL` | Both | Fallback MJ user email for agent execution |
| `MJ_EXPLORER_BASE_URL` | Both (optional) | MJ Explorer URL for deep-link buttons |

---

## Settings Reference

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `DefaultAgentName` | `string` | (required) | Default MJ AI Agent name — resolved at startup |
| `ContextUserEmail` | `string` | (required) | Fallback service account email for agent execution |
| `BotToken` | `string` | (required for Slack) | Slack Bot OAuth Token (`xoxb-...`) |
| `SigningSecret` | `string` | — | Slack signing secret for HMAC-SHA256 verification |
| `AppToken` | `string` | — | Slack App-Level Token for Socket Mode (`xapp-...`) |
| `ConnectionMode` | `'http' \| 'socket'` | `'http'` | Slack connection mode |
| `MaxThreadMessages` | `number` | `50` | Max thread messages fetched for conversation context |
| `ConversationIdleTimeoutMs` | `number` | `7200000` (2h) | Sliding idle timeout (ms) before rolling chats (DMs, Teams group chats, meetings) start a fresh MJ Conversation |
| `AllowFallbackUser` | `boolean` | `false` | When `true`, unmapped senders fall back to `ContextUserEmail` instead of being refused |
| `AllowedAgentIDs` | `string[]` | — | Optional allow-list of MJ Agent IDs this adapter instance may route to |
| `ShowTypingIndicator` | `boolean` | `true` | Show typing/thinking indicator while processing |
| `DisableDelegation` | `boolean` | `false` | Turn off delegation detection. Set it on a bot pinned to ONE agent: delegation is detected from the reply text, so an agent describing its own routing role ("I can route you to ... Betty") otherwise triggers a real handoff |
| `StreamingUpdateIntervalMs` | `number` | `1000` | Min interval between streaming message updates (ms) |
| `ExplorerBaseURL` | `string` | — | MJ Explorer URL for "View in Explorer" buttons |
| `SlashCommands` | `Record<string, string>` | — | Slash command → agent name mapping (Slack only) |
| `MicrosoftAppId` | `string` | — | Azure Bot Service App ID (Teams only) |
| `MicrosoftAppPassword` | `string` | — | Azure Bot Service client secret (Teams only) |
| `MicrosoftAppTenantId` | `string` | — | Microsoft Entra tenant ID of the bot. Teams activities from other tenants are refused (Teams only) |
| `AllowedTenantIDs` | `string[]` | — | More tenant IDs whose Teams activities are accepted, for a Multi Tenant bot (Teams only) |
| `MicrosoftAppType` | `string` | auto | `'SingleTenant'`, `'MultiTenant'`, or `'UserAssignedMsi'` |
| `TeamsServiceUrl` | `string` | `https://smba.trafficmanager.net/teams/` | Teams service URL for messages the bot starts in a channel. Set it for a government cloud (Teams only) |
| `JobAlertChannelID` | `string` | — | Default Teams channel ID (`19:...@thread.tacv2`) where failed scheduled job runs are posted, one thread per run. A job with its own alert channel posts there instead (Teams only) |
| `ReportPreviewImages` | `'Off' \| 'DirectMessages' \| 'AllChats'` | `'Off'` | Post a picture of a report after the reply. The picture is made on the server in a headless Chromium browser with the sender's data permissions. Everyone in the chat can see it, and the platform keeps it with the message. Needs a Playwright Chromium on the server (`npx playwright install chromium`) |

---

## How It Works

### Message Flow

```
1. User sends message in Slack/Teams
2. Platform sends webhook → MJAPI endpoint
3. Extension verifies auth (HMAC/JWT) and acknowledges immediately
4. Adapter normalizes event → IncomingMessage
5. BaseMessagingAdapter.HandleMessage():
   a. shouldRespond() — filter: DMs, @mentions, thread replies
   b. resolveContextUser() — map platform user → MJ UserInfo
   c. showTypingIndicator() — "Agent is thinking..."
   d. fetchThreadHistory() — load conversation context
   e. resolveAgent() — @mention → thread affinity → default
   f. buildConversationMessages() — thread → ChatMessage[]
   g. AgentRunner.RunAgentInConversation() with streaming
   h. detectDelegation() — auto-route to sub-agents
   i. formatResponse() → Block Kit / Adaptive Card
   j. sendFinalMessage() or updateFinalMessage()
```

### Agent Routing

Users can @mention specific agents:

```
@MJ Bot @Research Agent what is quantum computing?
```

The adapter uses a 4-pass matching strategy:
1. **Exact full-name match** with `@` prefix (e.g., `@Research Agent`)
2. **First-word prefix match** (e.g., `@Research` → "Research Agent")
3. **Bare name at start** (e.g., `Research Agent help me` after bot mention stripped)
4. **Name anywhere in message** (e.g., `help me research agent` — unambiguous only)

In thread replies, the adapter remembers which agent was originally invoked (thread affinity) — no need to @mention again for follow-ups.

### User Identity Mapping & Agent Permissions

Platform users are mapped to active MJ users by email:
1. Extract email from the incoming platform message (`activity.from.email` on Teams when present). **Teams:** the email is used only for a Teams activity from an allowed tenant (`MicrosoftAppTenantId` or `AllowedTenantIDs`). Other channels, such as Web Chat and Direct Line, never supply an email, because their clients write the activity.
2. Look up email via the platform API if omitted:
   - **Slack:** `users.info` (`users:read.email` scope)
   - **Teams:** `TeamsInfo.getMember(turnContext, userId)` using the Bot Framework token (no Microsoft Graph permission required)
3. Match the email against active users in MJ `UserCache.Instance` (case-insensitive)
4. **Fail closed by default:** if no active MJ user matches, the message is refused so external guests and unlinked accounts never inherit the `ContextUserEmail` service account's permissions. Set `AllowFallbackUser: true` in `Settings` only for intentionally open dev/demo or public bots.

Agent routing enforces MJ's full agent permission model on every `@mention`, thread follow-up, slash command, form submission, and handoff:
- **Discoverability:** Sub-agents, child agents (`ParentID`), and instantiation-required prototype templates (`InstantiationMode = 'Required'`) cannot be invoked directly.
- **Per-user RBAC:** Every target agent (including thread affinity and `DefaultAgentName`) is checked against `MJ: AI Agent Permissions` (`CanView` and `CanRun`, plus the ancestor `CanRun` invariant for derived agents). Agents the user cannot view are never revealed in help notes or refusals.
- **Per-app allow-list (`AllowedAgentIDs`):** Optionally set `AllowedAgentIDs: ['<agent-uuid>', ...]` in `Settings` to restrict a bot instance to a fixed set of agents (enforced across mentions, slash commands, handoffs, and task-graph delegation).

### Agent Delegation

When an agent returns `payload.invokeAgent`, the adapter auto-delegates:
1. Shows the source agent's message (e.g., "Delegating to Marketing Agent...")
2. Executes the target agent with the same conversation context
3. Sends the target agent's response
4. Supports chained delegation up to 3 hops

### Deep Links

When `ExplorerBaseURL` is configured, responses include a "View in MJ Explorer" button:
- If an artifact was created: links to `{base}/resource/artifact/{artifactId}`
- If only a conversation: links to `{base}/conversations/{conversationId}`

### Reports

A report is an artifact that MJ Explorer runs as a live React component: an artifact type whose viewer class (`DriverClass`, or the nearest parent type's) is `ComponentArtifactViewerPlugin`. This includes the Report and Component types, which Skip uses. A chat card cannot run a component, so:

- The reply shows the report title and description, and the Explorer button is "Open report". The report runs in Explorer with live data.
- When `ReportPreviewImages` allows it for the chat, a picture of the report follows the reply. Teams shows it as an inline image (no Graph permission and no manifest change). Slack uploads it as a file (`files:write`).

How the picture is made:

- MJAPI runs the report in a headless Chromium browser at 1024 × 768 and takes a picture of the first screen. The report reads its data through MJ as the sender, so the sender's permissions apply.
- The browser can reach only the runtime and component library CDNs. It is closed after each picture, and pictures are made one at a time.
- No picture is posted when the report has an error, a data call fails, the picture is larger than 1 MB (the Teams limit), or Chromium cannot start. The reply is not changed.
- A render takes about 10 to 15 seconds and uses a few hundred MB of memory while it runs. The test harness that makes the picture is loaded at the first picture, not at startup.
- A report saved as a reference to a component registry (Skip saves its finished reports this way) is fetched from that registry first, as MJ Explorer does: MJAPI finds the active `MJ: Component Registries` record by name, uses the `REGISTRY_URI_OVERRIDE_<NAME>` variable when set, and takes the API key from `REGISTRY_API_KEY_<NAME>` or the credential "Component Registry: <Name>". The Skip server extension sets both variables at startup. An API key set only in `componentRegistries` in `mj.config.cjs` is not used for pictures.

Mockups:

- An agent can write a report's requirements before its code. Skip does this, and waits for the user to approve the requirements. A report with no code yet has nothing to run, so the picture shows the HTML mockup from the `## Mockup` section of its functional requirements. The caption ends with "(mockup)".
- A mockup holds sample data that the agent wrote. It reads no data from MJ.
- The mockup page runs no scripts and makes no network requests: a content security policy allows only inline styles and `data:` images and fonts, and the browser blocks all hosts. The picture is cropped to the mockup and to the first screen (1024 × 768). A mockup draws in about 1 second.

### Notifications as Teams DMs

MJ notifications have a Messaging channel next to in-app, email and SMS. When the Teams extension starts, it adds Teams as a chat app of this channel. The notification engine then sends each notification on the Messaging channel to the user's Teams DM: the title in bold, then the message.

- The Messaging channel is off by default for every notification type (`DefaultMessaging` on `MJ: User Notification Types`).
- A user can turn it on for a notification type in MJ Explorer, in the notification settings. This works only for a type that allows user preferences.
- An administrator can allow or deny it for an application, a role or a user with a `MJ: Scoped Notification Configs` record (the `Messaging` column). A locked Deny keeps it off, also when the user turned it on.
- A scheduled job sends a Teams DM only when the job sends in-app notifications (`NotifyViaInApp`).
- A user gets these DMs only after the bot saved their DM conversation: the user sent the bot a DM or installed the app.
- MJ Explorer shows the "Chat Apps" option in the notification settings only when a chat app, such as Teams, is set up in the server.

### Failed Scheduled Jobs in a Teams Channel

The bot posts each failed or timed-out scheduled job run as a new thread in a Teams channel. Team members can mention the bot in a reply to ask about the run.

- A job can name its own channel. In MJ Explorer, open the job and set **Post failures to chat channel** in the Notifications section. The value is `teams:` and then the channel ID, for example `teams:19:abc123@thread.tacv2`. It is stored in `ScheduledJob.AlertChannel`.
- A job with no channel posts to `JobAlertChannelID`, when that setting is set. When neither is set, the run is not posted.
- When the job's value does not start with `teams:`, the server logs a warning and posts to `JobAlertChannelID`.
- The channel post does not depend on "Notify on failure". That option controls the notification to the job's notify user.
- The bot must be installed in the team of the channel.
- Only runs that fail in the same server process as the bot are posted.

To find a channel ID, open the channel menu in Teams and select **Get link to channel**. The link contains the ID in URL encoding, for example `19%3aabc123%40thread.tacv2`. Change `%3a` to `:` and `%40` to `@` to get `19:abc123@thread.tacv2`.

---

## Troubleshooting

### Slack: "Invalid signature" (401)

- Verify `SLACK_SIGNING_SECRET` matches your app's Signing Secret (not Bot Token)
- Check server clock sync — signatures include a timestamp (5-minute window)
- Ensure the raw body is preserved (the adapter handles this automatically)

### Slack: Bot doesn't respond in channels

- Verify `app_mention` is subscribed in Event Subscriptions
- Add `message.channels` and `message.groups` for thread replies
- Invite the bot to the channel (`/invite @MJ Bot`)

### Teams: "Sorry, an error occurred"

- Verify `MICROSOFT_APP_ID` and `MICROSOFT_APP_PASSWORD` are correct
- Check Azure Bot Service → **Test in Web Chat** to test without Teams
- Verify messaging endpoint URL matches your `RootPath`

### Agent not found

- Check MJAPI logs for: `Default agent 'AgentName' not found`
- Verify the agent exists and has `Status='Active'` in the database
- Agent name matching is case-insensitive but must be exact

### No response (silent failure)

- Check MJAPI logs for errors
- Verify `ContextUserEmail` matches an existing MJ user
- Ensure `@memberjunction/messaging-adapters` is imported and `LoadMessagingAdapters()` is called
- Check the extension loaded: look for `Server extension '...' initialized` in logs

### Tree-shaking: Extension not found in ClassFactory

If you see `Server extension 'SlackMessagingExtension' not found in ClassFactory`:

1. Ensure `@memberjunction/messaging-adapters` is a dependency
2. Call `LoadMessagingAdapters()` before server startup
3. Or add it to the class manifest via `npm run mj:manifest`

---

## Local Development with ngrok

For testing webhooks locally:

```bash
# Terminal 1: Start ngrok
ngrok http 4001  # Match your GRAPHQL_PORT

# Terminal 2: Start MJAPI
npm run start:api
```

Update your Slack app's URLs:
- Event Subscriptions Request URL: `https://abc123.ngrok.io/webhook/slack`
- Interactivity Request URL: `https://abc123.ngrok.io/webhook/slack/interact`
- Slash Command Request URLs: `https://abc123.ngrok.io/webhook/slack/slash`

For Teams, update Azure Bot Service → Configuration → Messaging endpoint.

Or use **Slack Socket Mode** to avoid ngrok entirely (see Part 1b above).

---

## Known Limitations

- **Teams thread history across restarts**: Teams multi-turn history is loaded from MJ's own `MJ: Conversation Details` (no Graph `ChannelMessage.Read.All` required), keyed by the in-memory thread-to-conversation map. Restarting MJAPI starts a fresh conversation on the next Teams turn; users can also type `/new` (or `/new <prompt>`) anytime to start fresh.
- **Full response text store**: The "View Full" button in Slack stores content in memory with a 30-minute TTL. Content is lost on server restart.
- **Saved DM conversations**: Teams keeps each user's DM conversation in `MJ: User Settings` after the user sends the bot a DM or installs the app, so the bot can message that user after a restart. When the user removes the app, or Teams answers a DM with 403 `MessageWritesBlocked` (the user blocked or removed the app), the saved conversation is deleted. Teams may not give the user's email at the remove event; then the saved conversation is deleted at the next DM that Teams refuses.
- **Max delegation hops**: Agent delegation chains are limited to 3 hops to prevent infinite loops.
