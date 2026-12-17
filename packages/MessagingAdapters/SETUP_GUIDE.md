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

MJ makes the manifest of each Slack app (**Create in Slack** or **Copy manifest** in Agent Relay > Slack). The manifest sets the scopes and the events. You do not add them by hand.

**Bot Token OAuth Scopes** in the manifest:

| Scope | In the manifest | Purpose |
|-------|-----------------|---------|
| `app_mentions:read` | Every app | Receive events when users @mention the app |
| `channels:history` | Every app | Read thread history in public channels |
| `groups:history` | Every app | Read thread history in private channels |
| `im:history` | Every app | Read thread history in DMs |
| `chat:write` | Every app | Post messages and replies in channels and DMs |
| `users:read` | Every app | Look up user profiles to find the MJ user |
| `users:read.email` | Every app | Read user email addresses to find the MJ user |
| `files:write` | Only with **Send export files** | Upload the export files of an answer |
| `chat:write.customize` | Only the All agents app | Post with the name and icon of each agent |
| `commands` | Only the All agents app | The slash commands of the agents |

**Bot events** in the manifest (every app): `app_mention`, `message.im`, `message.channels`, `message.groups`.

**Socket Mode.** A manifest with Socket Mode has no request URLs. Make an app-level token with the scope `connections:write` in Slack (Basic Information > App-Level Tokens).

When you change the name, the descriptions, the connection or **Send export files** of an app, copy the new manifest from the edit panel and paste it in Slack under **App Manifest**.

### Teams / Azure Bot Service Permissions

Each Teams app needs an **Azure Bot** registration with a Microsoft App ID and a client secret.

**Azure Bot configuration:**

| Setting | Value |
|---------|-------|
| **Type of App** | Single Tenant (recommended) or Multi Tenant |
| **Messaging endpoint** | The endpoint URL that Agent Relay > Microsoft Teams shows for the app |
| **Microsoft Teams channel** | Must be enabled under Channels |

**Microsoft App Registration (Microsoft Entra ID):**

The default permissions of the app registration are sufficient. MJ needs no Microsoft Graph API permissions for messaging. The Bot Framework SDK validates the requests with the App ID and the client secret.

| Permission | Required? | Purpose |
|------------|-----------|---------|
| (none beyond default) | — | Bot Framework handles JWT validation and message routing automatically |
| `ChannelMessage.Read.All` | Not required | Not needed — Teams multi-turn history is loaded from `MJ: Conversation Details` instead of Microsoft Graph |

**Teams app permissions:**

MJ builds the Teams app of each app record (**Download Teams app**). Its manifest sets:

| Manifest field | Value | Purpose |
|----------------|-------|---------|
| `bots[].scopes` | The places you select for the app: `personal` (1:1 chats) and `team` (team channels). Default: both | Where people can use the app |
| `permissions` | `["identity", "messageTeamMembers"]` | The app can identify users and send messages to team members |
| `validDomains` | The domain of the Teams extension setting `ExplorerBaseURL` | Domains the app can link to (for "View in MJ Explorer" buttons) |

To change these values, edit the app in Agent Relay > Microsoft Teams, download the Teams app again and upload it to Teams.

---

## Where the apps live

Each Slack app and each Teams app is a record in `MJ: Messaging Apps`: one app for each agent on each platform, plus one **All agents** app (named MJ) for each platform that serves every agent the user can run. An admin adds and edits the apps in the **Agent Relay** app in MJ Explorer, on its **Microsoft Teams** and **Slack** pages, or with **Add to Teams** and **Add to Slack** on an AI Agent form.

- **Secrets.** Each app has one `MJ: Credentials` record. A Teams app has a `Teams App` credential (`tenantId`, `clientId`, `clientSecret`), named `Teams app: <app name>`. A Slack app has a `Slack App` credential (`botToken`, `signingSecret`, and `appToken` for Socket Mode), named `Slack app: <app name>`. MJ reads and writes them only through `CredentialEngine`, with the subsystem `Agent Relay`, and MJ field-level encryption encrypts them. Set up an encryption key before you add an app.
- **`mj.config.cjs`** turns each extension on and holds the shared settings. It holds no app IDs and no secrets.
- **Changes while MJAPI runs.** MJAPI starts, rebuilds or stops an app when its record or credential changes. No restart is needed.
- **Import once.** On a start with no All agents app for a platform, MJAPI saves one from the old settings or environment values (see [Import from the environment](#import-from-the-environment)). After that, MJAPI reads only the records. MJAPI never runs an app from the environment values directly.

---

## Part 1: Slack Integration

### Step 1: Turn on the Slack extension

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
        MaxThreadMessages: 50,
        StreamingUpdateIntervalMs: 1500,
        ExplorerBaseURL: process.env.MJ_EXPLORER_BASE_URL || 'http://localhost:4201',
      }
    }
  ]
};
```

For the Request URL connection, MJAPI needs a public HTTPS address in `MJAPI_PUBLIC_URL` (use ngrok for local development). With Socket Mode, no public address is needed.

### Step 2: Start MJAPI

```bash
npm run start:api
```

Watch the logs for:
```
Server extension 'SlackMessagingExtension' initialized: Slack messaging extension loaded with 0 app(s)
```

The Slack extension serves these routes:

| Route | App |
|---|---|
| `POST {RootPath}`, `POST {RootPath}/interact`, `POST {RootPath}/slash` | The All agents app |
| `POST {RootPath}/apps/:path`, `POST {RootPath}/apps/:path/interact` | The agent app with this path |
| `GET {RootPath}/agent-icons/:agentID.png` | Agent icons |

- Each request must pass the Slack signature check with the signing secret of its app. Else the route returns 401, and the app's state is Failed: "Slack requests fail the signature check. Check the signing secret."
- A `url_verification` request for a path with no running app gets its challenge back. This lets Slack check the request URL while you make the app, before you save it in MJ. Other requests to such a path get 404.
- A Socket Mode app uses no route.

### Step 3: Add an agent to Slack

In MJ Explorer, open **Agent Relay > Slack** and select **Add an agent to Slack**.

1. **Agent.** Choose the agent. With no Slack All agents app, **All agents (MJ)** is first.
2. **Slack app.**
   - Check the app name (at most 35 characters), the short description (at most 140) and the long description (empty, or 175 to 4000 characters).
   - Choose the connection: **Request URL** (MJAPI needs a public HTTPS address) or **Socket Mode** (no public address; needs an app-level token).
   - Select **Create in Slack**. Slack opens with the app manifest. Pick the workspace and select **Create**, then select **Install to Workspace**. **Copy manifest** copies the same JSON.
   - Select **Download icon** for the 512×512 PNG, and upload it in Slack under **Basic Information > Display Information**.
   - With Socket Mode, make an app-level token with the scope `connections:write` under **Basic Information > App-Level Tokens**.
3. **Connect.** Paste the App ID and the Signing Secret (**Basic Information > App Credentials**) and the Bot User OAuth Token (**OAuth & Permissions**, starts with `xoxb-`). With Socket Mode, also paste the app-level token (starts with `xapp-`). Select **Check login**, then **Save and start**.
4. **Done.** The panel shows the live state and **Open in Slack**.

The manifest asks for these bot token scopes:

| Scope | Purpose |
|-------|---------|
| `app_mentions:read` | Receive @mention events |
| `channels:history` | Read thread history in public channels |
| `groups:history` | Read thread history in private channels |
| `im:history` | Read thread history in DMs |
| `chat:write` | Post messages |
| `users:read` | Look up user profiles |
| `users:read.email` | Map Slack users to MJ users by email |
| `files:write` | Upload export files. Only when **Send export files** is on |
| `chat:write.customize`, `commands` | Per-agent name and icon, and slash commands. Only for the All agents app |

It subscribes to the bot events `app_mention`, `message.im`, `message.channels` and `message.groups`, and turns on interactivity. With Request URL, it sets the event and interactivity URLs of the app. With Socket Mode, it turns on Socket Mode and sets no URLs.

Slack does not update an app from MJ. To change the name, the description, the URLs or the export files, select **Copy manifest** in the edit panel and paste the new manifest in Slack under **App Manifest**.

**Remove from Slack** removes the app and its login from MJ. The Slack app stays in Slack. Delete it at [api.slack.com/apps](https://api.slack.com/apps).

### Slash commands

Slash commands go to the All agents app only. Its manifest has the slash commands of the extension's slash command map. An agent named "Research Agent" gets `/research`. `SlashCommands` in the settings overrides the map.

### Agent icons

The Slack extension serves agent icons at `GET {RootPath}/agent-icons/<agent id>.png?v=<key>`, for example `/webhook/slack/agent-icons/<agent id>.png?v=<key>`. Slack downloads these images with no login, so the route needs no MJ login. It uses the same per-IP rate limit as the other Slack routes, and it serves icons only for active agents (other IDs get 404). `v` changes when the agent's logo, icon class or the accent color changes. The All agents app sends this URL as the message `icon_url` (with the `chat:write.customize` scope) only when the server `publicUrl` (`MJAPI_PUBLIC_URL`) starts with `https://`. Otherwise it sends the agent's `LogoURL` when that is an `https://` URL, else Slack shows the default app icon. An agent app uses its own Slack app icon.

### Step 4: Test It

1. Open Slack and send the app a DM. It answers with its agent (the All agents app uses the default agent).
2. In a channel, @mention the app: `@Sage what is MemberJunction?`
3. With the All agents app, @mention a specific agent: `@MJ @Research Agent what is quantum computing?`
4. With the All agents app, try a slash command: `/sage what's the weather like?`

---

## Part 1b: Slack Socket Mode (Local Development)

Socket Mode uses a WebSocket connection instead of HTTP requests. **No public URL or ngrok needed**, so it suits local development.

Choose **Socket Mode** in step 2 of **Add an agent to Slack**. The manifest then turns on Socket Mode and interactivity, with no request URLs. Make an app-level token with the scope `connections:write` and paste it in step 3.

Interactivity must stay on. Socket Mode does not use a Request URL, but the interactivity switch still controls whether Slack sends button clicks and modal submissions. With it off, buttons show and do nothing, and an agent that asks a question through a form cannot be answered.

Watch for: `Slack: app "<app name>" connected with Socket Mode`

---

## Part 2: Microsoft Teams Integration

### Step 1: Turn on the Teams extension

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
        MaxThreadMessages: 50,
        StreamingUpdateIntervalMs: 2000,
        ExplorerBaseURL: process.env.MJ_EXPLORER_BASE_URL || 'http://localhost:4201',
      }
    }
  ]
};
```

MJAPI needs a public HTTPS address in `MJAPI_PUBLIC_URL` (use ngrok for local development).

### Step 2: Start MJAPI

```bash
npm run start:api
```

Watch for:
```
Server extension 'TeamsMessagingExtension' initialized: Teams messaging extension loaded with 0 bot(s)
  Routes: POST /webhook/teams, POST /webhook/teams/:bot
```

The All agents app answers at `RootPath` (`/webhook/teams`). It also sends the DM notifications and the job alerts. An agent app answers at `RootPath/<path>`, for example `/webhook/teams/sage`, and always runs its own agent.

### Step 3: Fill in the App listing

In MJ Explorer, open **Agent Relay > Microsoft Teams** and select **App listing**. Enter the **Developer name**, the website, privacy and terms URLs, the default tenant ID and the icon color. Every Teams app uses these values.

### Step 4: Add an agent to Teams

On the same page, select **Add an agent to Teams**.

1. **Agent.** Choose the agent. With no Teams All agents app, **All agents (MJ)** is first.
2. **Connect.** Do the Azure steps that the panel shows:
   1. In the [Azure Portal](https://portal.azure.com), make an **Azure Bot** with **Single Tenant** (or **Multi Tenant**) and a new Microsoft App ID.
   2. In its **Configuration**, paste the messaging endpoint URL from the panel.
   3. In its **Channels**, turn on **Microsoft Teams**.
   4. In **Manage Password**, make a client secret.

   Then enter the Microsoft App ID, the tenant ID and the client secret, and select **Check login**.
3. **Teams app.** Check the texts, where the app can be used and the icon, then select **Save and start**.
4. **Install.** Select **Download Teams app**, and upload it:
   - **For yourself or your teams:** Teams > Apps > **Manage your apps** > **Upload a custom app**.
   - **For the organization:** [Teams Admin Center](https://admin.teams.microsoft.com) > **Teams apps** > **Manage apps** > **Upload new app**, then set up app policies.

The Teams app package has the agent's name, descriptions and icon. After you change the texts in the edit panel, download the Teams app again and upload it. `mj teams manifest` builds the same package from the records.

**Tenants.** An app accepts Teams activities only from its own tenant, plus any tenants in `AllowedTenantIDs`. An app with the tenant `botframework.com` is multi-tenant; set `AllowedTenantIDs` for it.

**Remove from Teams** removes the app and its login from MJ. The Azure Bot and the Teams app stay. Remove them there.

### Step 5: Test It

DM the app in Teams, or @mention it in a channel.

---

## Part 3: Running Both Platforms Together

Both extensions can run in one MJAPI instance:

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
        MaxThreadMessages: 50,
        StreamingUpdateIntervalMs: 2000,
        ExplorerBaseURL: process.env.MJ_EXPLORER_BASE_URL || 'http://localhost:4201',
      }
    }
  ]
};
```

---

## Import from the environment

An install that ran a platform from settings before gets its All agents app from them. On a start with no All agents app for the platform, MJAPI reads the extension settings, else the environment values, and saves the credential and an All agents app named MJ, as the system user, in one transaction. Then it logs that the settings can be removed.

- **Teams:** `MicrosoftAppId`, `MicrosoftAppPassword` and `MicrosoftAppTenantId` (or `MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD` and `MICROSOFT_APP_TENANT_ID`).
- **Slack:** `BotToken` and `SigningSecret` (or `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET`). With `ConnectionMode: 'socket'`, also `AppToken` (or `SLACK_APP_TOKEN`), and the app uses Socket Mode. MJAPI gets the App ID from Slack: `auth.test` gives the bot ID, and `bots.info` gives its `app_id`.

If the import fails, MJAPI logs the error with no secret, and no All agents app runs on that platform until an admin adds it in Agent Relay. The import tries again at the next start.

---

## Environment Variables Reference

| Variable | Required For | Description |
|----------|-------------|-------------|
| `MJAPI_PUBLIC_URL` | Both (HTTP) | The public HTTPS address of MJAPI, for the Teams messaging endpoints and the Slack request URLs |
| `SLACK_BOT_TOKEN` | Slack import | Bot User OAuth Token (`xoxb-...`). Read once, by the import |
| `SLACK_SIGNING_SECRET` | Slack import | Signing secret. Read once, by the import |
| `SLACK_APP_TOKEN` | Slack import (Socket) | App-level token (`xapp-...`). Read once, by the import |
| `MICROSOFT_APP_ID` | Teams import | Azure Bot App ID. Read once, by the import |
| `MICROSOFT_APP_PASSWORD` | Teams import | Azure Bot client secret. Read once, by the import |
| `MICROSOFT_APP_TENANT_ID` | Teams | Trusted Entra ID (Azure AD) Tenant ID — required unless `AllowedTenantIDs` is set in `Settings` (Teams messages fail closed without a configured tenant); also read once by the import |
| `MJ_BOT_DEFAULT_AGENT_NAME` | Both | Default agent name (e.g., "Sage") |
| `MJ_BOT_CONTEXT_USER_EMAIL` | Both | Fallback MJ user email for agent execution |
| `MJ_EXPLORER_BASE_URL` | Both (optional) | MJ Explorer URL for deep-link buttons |

---

## Settings Reference

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `DefaultAgentName` | `string` | (required) | Default MJ AI Agent name — resolved at startup |
| `ContextUserEmail` | `string` | (required) | Fallback service account email for agent execution |
| `BotToken` | `string` | — | Slack Bot User OAuth Token (`xoxb-...`). Read once, by the import (Slack only) |
| `SigningSecret` | `string` | — | Slack signing secret. Read once, by the import (Slack only) |
| `AppToken` | `string` | — | Slack app-level token for Socket Mode (`xapp-...`). Read once, by the import (Slack only) |
| `ConnectionMode` | `'http' \| 'socket'` | `'http'` | The connection mode of the imported Slack All agents app (Slack only) |
| `MaxThreadMessages` | `number` | `50` | Max thread messages fetched for conversation context |
| `ConversationIdleTimeoutMs` | `number` | `7200000` (2h) | Sliding idle timeout (ms) for rolling thread-map entries (DMs, Teams group chats, meetings). Mapped users route back into their durable per-(user, agent) home conversation after rollover or restart unless `/new` is used; unmapped fallback turns start a fresh conversation |
| `AllowFallbackUser` | `boolean` | `false` | When `true`, unmapped senders fall back to `ContextUserEmail` instead of being refused |
| `AllowedAgentIDs` | `string[]` | — | Optional allow-list of MJ Agent IDs for the `All Agents` app (apps with `RoutingMode = 'Assigned Agents'` override this default with their explicitly assigned agents) |
| `ShowTypingIndicator` | `boolean` | `true` | Show typing/thinking indicator while processing |
| `DisableDelegation` | `boolean` | `false` | Turn off delegation detection. Set it on a bot pinned to ONE agent: delegation is detected from the reply text, so an agent describing its own routing role ("I can route you to ... Betty") otherwise triggers a real handoff |
| `StreamingUpdateIntervalMs` | `number` | `1000` | Min interval between streaming message updates (ms) |
| `ExplorerBaseURL` | `string` | — | MJ Explorer URL for "View in Explorer" buttons |
| `SlashCommands` | `Record<string, string>` | — | Slash command → agent name mapping (Slack only) |
| `MicrosoftAppId` | `string` | — | Azure Bot App ID. Read once, by the import (Teams only) |
| `MicrosoftAppPassword` | `string` | — | Azure Bot client secret. Read once, by the import (Teams only) |
| `MicrosoftAppTenantId` | `string` | — | Trusted Entra ID Tenant ID (Teams only; required unless `AllowedTenantIDs` is set — Teams fails closed without a configured tenant) |
| `AllowedTenantIDs` | `string[]` | — | Explicit allow-list of trusted Entra ID Tenant IDs for Multi-Tenant Teams apps (merged with `MicrosoftAppTenantId`) |
| `MicrosoftAppType` | `string` | auto | `'SingleTenant'`, `'MultiTenant'`, or `'UserAssignedMsi'`. Read once, by the import (Teams only) |
| `TeamsServiceUrl` | `string` | `https://smba.trafficmanager.net/teams/` | Teams service URL for messages the app starts in a channel. Set it for a government cloud (Teams only) |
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
@MJ @Research Agent what is quantum computing?
```

The adapter uses a 4-pass matching strategy:
1. **Exact full-name match** with `@` prefix (e.g., `@Research Agent`)
2. **First-word prefix match** (e.g., `@Research` → "Research Agent")
3. **Bare name at start** (e.g., `Research Agent help me` after bot mention stripped)
4. **Name anywhere in message** (e.g., `help me research agent` — unambiguous only)

In thread replies, the adapter remembers which agent was originally invoked (thread affinity) — no need to @mention again for follow-ups.

### User Identity Mapping & Agent Permissions

Platform users are mapped to active MJ users by email:
1. **Teams tenant verification (fail closed):** On `msteams` channels, the adapter checks the activity's Entra ID tenant (`activity.conversation.tenantId` / `channelData.tenant.id`) — and `member.tenantId` returned by `TeamsInfo.getMember` — against `MicrosoftAppTenantId` (or `MICROSOFT_APP_TENANT_ID`) and optional `AllowedTenantIDs`. Activities from unconfigured or foreign tenants are refused before any email mapping or fallback runs, preventing cross-tenant email impersonation. Other channels, such as Web Chat and Direct Line, never supply a trusted email.
2. Extract email from the incoming platform message (`activity.from.email` on Teams when present and tenant-verified)
3. Look up email via the platform API if omitted:
   - **Slack:** `users.info` (`users:read.email` scope)
   - **Teams:** `TeamsInfo.getMember(turnContext, userId)` using the Bot Framework token (no Microsoft Graph permission required)
4. Match the email against active users in MJ `UserCache.Instance` (case-insensitive)
5. **Fail closed by default:** if no active MJ user matches, the message is refused so external guests and unlinked accounts never inherit the `ContextUserEmail` service account's permissions. Set `AllowFallbackUser: true` in `Settings` only for intentionally open dev/demo or public bots.

Agent routing enforces MJ's full agent permission model on every `@mention`, thread follow-up, slash command, form submission, and handoff:
- **Discoverability:** Sub-agents, child agents (`ParentID`), and instantiation-required prototype templates (`InstantiationMode = 'Required'`) cannot be invoked directly.
- **Per-user RBAC:** Every target agent (including thread affinity and `DefaultAgentName`) is checked against `MJ: AI Agent Permissions` (`CanView` and `CanRun`, plus the ancestor `CanRun` invariant for derived agents). Agents the user cannot view are never revealed in help notes or refusals.
- **Per-app allow-list (`AllowedAgentIDs`):** Optionally set `AllowedAgentIDs: ['<agent-uuid>', ...]` in `Settings` to restrict the `All Agents` app to a fixed set of agents (enforced across mentions, slash commands, handoffs, and task-graph delegation). Apps with `RoutingMode = 'Assigned Agents'` intentionally override `AllowedAgentIDs` with the agents explicitly assigned by an administrator in `MJ: Messaging App Agents`, so `AllowedAgentIDs` acts as the platform-level default rather than a cap on dedicated agent apps.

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

- Configure one or more `MJ: Scoped Notification Targets` records linking the `Scheduled Job Failure` notification type (globally or scoped to a specific `MJ: Scheduled Jobs` record) to a `MJ: Messaging Apps` record and its destination channel ID (for example `19:abc123@thread.tacv2`).
- The channel post does not depend on "Notify on failure". That option controls the notification to the job's notify user.
- The bot must be installed in the team of the channel.
- Only runs that fail in the same server process as the bot are posted.

To find a channel ID, open the channel menu in Teams and select **Get link to channel**. The link contains the ID in URL encoding, for example `19%3aabc123%40thread.tacv2`. Change `%3a` to `:` and `%40` to `@` to get `19:abc123@thread.tacv2`.

---

## Troubleshooting

### Slack: "Invalid signature" (401)

- Check that the app's signing secret in MJ matches its Signing Secret in Slack (not the Bot User OAuth Token). Replace it in the edit panel in **Agent Relay > Slack**
- An agent app's Request URL must be its own path (`{RootPath}/apps/<path>`). Copy the manifest again from the edit panel
- Check server clock sync — signatures include a timestamp (5-minute window)
- Ensure the raw body is preserved (the adapter handles this automatically)

### Slack: Bot doesn't respond in channels

- Verify `app_mention` is subscribed in Event Subscriptions
- Add `message.channels` and `message.groups` for thread replies
- Invite the app to the channel (`/invite @MJ`)

### Teams: "Sorry, an error occurred"

- Select **Check login** in the edit panel in **Agent Relay > Microsoft Teams**. Replace the client secret when it fails
- Check Azure Bot Service → **Test in Web Chat** to test without Teams (note: Web Chat does not provide a verified Entra email, so unmapped Web Chat senders are refused by default unless `AllowFallbackUser: true` is temporarily enabled for dev/test)
- Verify the Azure Bot's messaging endpoint matches the endpoint URL of the app in Agent Relay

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

Set `MJAPI_PUBLIC_URL` to the ngrok address (for example `https://abc123.ngrok.io`) before you start MJAPI. When the address changes:
- For each Slack app, select **Copy manifest** in the edit panel and paste it in Slack under **App Manifest**.
- For each Teams app, copy the endpoint URL from Agent Relay into Azure Bot → **Configuration** → **Messaging endpoint**.

Or use **Slack Socket Mode** to avoid ngrok entirely (see Part 1b above).

---

## Known Limitations

- **Teams thread history across restarts**: Teams multi-turn history is loaded from MJ's own `MJ: Conversation Details` (no Graph `ChannelMessage.Read.All` required) when the active thread-map entry belongs to the calling user and resolved agent. For mapped MJ users, turns route into their durable per-(user, agent) home conversation (so the underlying conversation survives restarts and idle rollovers, while cached in-memory thread history reloads reset); users can type `/new` (or `/new <prompt>`) anytime to start a fresh MJ conversation. Unmapped fallback-service-account turns start a fresh conversation after a restart or idle rollover.
- **Per-user conversations in shared threads**: In Slack channel threads and Teams group chats, meetings, or channel threads, each mapped participant runs in their own per-(user, agent) home conversation rather than sharing another user's conversation. Agent affinity (including restricted-agent refusals) is still tracked per thread so unmentioned follow-ups route to or refuse the thread's agent appropriately.
- **Full response text store**: The "View Full" button in Slack stores content in memory with a 30-minute TTL. Content is lost on server restart.
- **Saved DM conversations**: Teams keeps each user's DM conversation in `MJ: Messaging App User Conversations` after the user sends the bot a DM or installs the app, so the bot can message that user after a restart. When the user removes the app, or Teams answers a DM with 403 `MessageWritesBlocked` (the user blocked or removed the app), the saved conversation is deleted. Teams may not give the user's email at the remove event; then the saved conversation is deleted at the next DM that Teams refuses.
- **Max delegation hops**: Agent delegation chains are limited to 3 hops to prevent infinite loops.
