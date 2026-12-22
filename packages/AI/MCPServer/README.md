# @memberjunction/ai-mcp-server

MemberJunction's Model Context Protocol (MCP) server implementation. Exposes MemberJunction entities, AI agents, actions, and prompts as MCP tools that can be consumed by any MCP-compatible AI client (Claude Desktop, Cursor, custom integrations). Supports both SSE and StreamableHTTP transports, API key and OAuth 2.1 authentication, configurable tool filtering, and dynamic tool generation from entity metadata.

## Architecture

```mermaid
graph TD
    subgraph "@memberjunction/ai-mcp-server"
        SRV["MCP Server<br/>Express + MCP SDK"]
        style SRV fill:#2d8659,stroke:#1a5c3a,color:#fff

        CFG["Config System<br/>Entity/Agent/Action/Prompt Tools"]
        style CFG fill:#b8762f,stroke:#8a5722,color:#fff

        CLI["CLI Entry Point<br/>yargs"]
        style CLI fill:#7c5295,stroke:#563a6b,color:#fff

        subgraph "Authentication"
            AK["API Key Auth"]
            style AK fill:#2d6a9f,stroke:#1a4971,color:#fff
            OA["OAuth 2.1 Proxy"]
            style OA fill:#2d6a9f,stroke:#1a4971,color:#fff
            AG["AuthGate"]
            style AG fill:#2d6a9f,stroke:#1a4971,color:#fff
            TV["TokenValidator"]
            style TV fill:#2d6a9f,stroke:#1a4971,color:#fff
            SE["ScopeEvaluator"]
            style SE fill:#2d6a9f,stroke:#1a4971,color:#fff
        end

        subgraph "Tool Types"
            ET["Entity Tools<br/>CRUD + RunView"]
            style ET fill:#7c5295,stroke:#563a6b,color:#fff
            AGT["Agent Tools<br/>Execute Agents"]
            style AGT fill:#7c5295,stroke:#563a6b,color:#fff
            ACT["Action Tools<br/>Execute Actions"]
            style ACT fill:#7c5295,stroke:#563a6b,color:#fff
            PT["Prompt Tools<br/>Execute Prompts"]
            style PT fill:#7c5295,stroke:#563a6b,color:#fff
            MT["Metadata Tool<br/>Entity Schema Info"]
            style MT fill:#7c5295,stroke:#563a6b,color:#fff
        end
    end

    CLI --> SRV
    SRV --> CFG
    SRV --> AG
    AG --> AK
    AG --> OA
    SRV --> ET
    SRV --> AGT
    SRV --> ACT
    SRV --> PT
    SRV --> MT

    MCP_CLIENT["MCP Client<br/>(Claude Desktop, Cursor, etc.)"]
    style MCP_CLIENT fill:#b8762f,stroke:#8a5722,color:#fff

    MCP_CLIENT -->|"SSE / StreamableHTTP"| SRV
```

## Installation

```bash
npm install @memberjunction/ai-mcp-server
```

## Quick Start

```bash
# Start with all configured tools
npx @memberjunction/ai-mcp-server

# Start with tool filtering
npx @memberjunction/ai-mcp-server --include "Get_*,Run_Agent"

# Start excluding certain tools
npx @memberjunction/ai-mcp-server --include "Get_*" --exclude "Get_AuditLogs_*"

# List available tools without starting
npx @memberjunction/ai-mcp-server --list-tools

# Load filter config from file
npx @memberjunction/ai-mcp-server --tools-file ./my-tools.json
```

## Tool Types

### Entity Tools

Dynamically generated from MemberJunction entity metadata. For each configured entity, the server creates:

| Tool Pattern | Description |
|---|---|
| `Get_<Entity>_Record` | Retrieve a single record by primary key |
| `Get_<Entity>_Records` | Query records with filtering, sorting, field selection |
| `Create_<Entity>_Record` | Create a new entity record |
| `Update_<Entity>_Record` | Update an existing record |
| `Delete_<Entity>_Record` | Delete a record by primary key |
| `RunView_<Entity>` | Execute a view with ExtraFilter, OrderBy, Fields, MaxRows |

### Agent Tools

| Tool | Description |
|---|---|
| `Run_Agent` | Execute any configured MemberJunction AI agent with conversation history and template data |

### Agent Management Tools

These tools expose the high-level **AgentSpec** object model (from
`@memberjunction/ai-agent-manager`) so MCP clients such as Claude Code can
browse, introspect, create, and edit complete agent definitions — hierarchy,
actions, prompts, sub-agents, flow steps — as one JSON document, without
knowing the underlying entity schema. The group is enabled by default when the
MCP server is enabled and can be turned off via
`mcpServerSettings.agentManagementTools.enabled = false`.

| Tool | Description |
|---|---|
| `Get_Agent_Catalog` | List agents with summary metadata (id, name, description, type, status, invocation mode) |
| `Get_Agent_Spec` | Retrieve the complete AgentSpec for one agent as a single JSON document (recursive over sub-agents) |
| `Create_Agent` | Create a new agent (including nested sub-agents, actions, prompts) from an AgentSpec document |
| `Update_Agent` | Full-replace update of an existing agent from an AgentSpec document, with orphan cleanup |
| `Get_Agent_Type_List` | List agent types (Loop, Flow, Realtime, …) for use as `TypeID` values |
| `Get_Action_Catalog` | List available actions for use as `ActionID` values when wiring agent capabilities |
| `Execute_ActionSmith_Agent` | Always-on execute tool for the ActionSmith builder agent (builds new actions conversationally) |
| `Execute_Codesmith_Agent` | Always-on execute tool for the Codesmith builder agent (writes and refactors code) |

The builder-agent list is configurable via
`mcpServerSettings.agentManagementTools.builderAgents` (defaults to
`['ActionSmith', 'Codesmith Agent']`; pass `[]` to expose none). Create/update
tools are authorized under the `agent:manage` scope; catalog/spec reads under
`agent:read`; the action catalog under `action:read`.

### Action Tools

| Tool Pattern | Description |
|---|---|
| `Run_<Action>_Action` | Execute a configured MemberJunction action with parameters |

### Prompt Tools

| Tool Pattern | Description |
|---|---|
| `Run_<Prompt>_Prompt` | Execute a configured AI prompt with template data |

### File Tools

Off by default. Set `mcpServerSettings.fileTools.enabled = true` to register them.

| Tool | Description |
|---|---|
| `List_Record_Files` | List the files attached to one record (`entityName`, `recordID`) |
| `Get_File_Text` | Return the text of one file (`fileID`, optional `offset`): PDF, Word, Excel or plain text |

```javascript
mcpServerSettings: {
    fileTools: {
        enabled: true,
        allowedCategories: ['Executed Agreement'], // MJ: File Categories by name; leave out to allow every readable file
        maxCharactersPerCall: 50000,               // default; longer text is read in parts through nextOffset
        maxFileBytes: 26214400,                    // default, 25 MB
    }
}
```

- Both tools run as the signed-in user under the `entity:read` scope. Entity permissions, row filters and read
  hooks on `MJ: Files` decide which files exist for that user, and the storage access check runs before any
  bytes are read. A file the user may not read, one outside `allowedCategories` and one that does not exist
  all get the same answer.
- With an API key, `List_Record_Files` needs `entity:read` on both `MJ: Files` and the record's entity;
  `Get_File_Text` needs it on `MJ: Files`.
- Old binary `.xls` and password-protected workbooks are refused; old `.doc` files are read.
- They return text, never a storage key or a download URL.
- Storage account permissions are read through the server's query cache, so a change made in MJAPI may not apply
  here until this server restarts. Role, row-filter and file changes apply at once.
- A scanned document has no text layer: `Get_File_Text` returns empty text and a `warning`.
- Turning the tools on sends file content to whichever MCP client the user connected. Use
  `allowedCategories` to limit that to the files you mean to share.

### Metadata Tool

| Tool | Description |
|---|---|
| `Get_All_Entity_Metadata` | Retrieve all entity metadata including fields, relationships, and field types |

## Native Row-Level Security

The server reads the same `rlsEnforcement` block of `mj.config.cjs` as MJAPI, with the same default
(`mode: 'sensitive'`), and tells the database which user each statement runs for. If the database has row
security policies and `mode` is `'off'` here, protected tables such as `MJ: Files` return no rows and no error.
MJAPI's startup check that the policies match the configuration does not run in this server.

## Configuration

Configuration is loaded from `mj.config.cjs` or environment variables. Key settings:

```javascript
module.exports = {
    mcpServerSettings: {
        port: 3100,
        entities: [
            { entityName: 'Users', operations: ['get', 'list', 'create', 'update', 'delete', 'runview'] },
            { entityName: 'Companies', operations: ['get', 'list', 'runview'] }
        ],
        agents: [
            { agentId: 'agent-uuid', name: 'Sales Assistant' }
        ],
        actions: [
            { actionId: 'action-uuid', name: 'Send Email' }
        ],
        prompts: [
            { promptId: 'prompt-uuid', name: 'Summarize Content' }
        ]
    }
};
```

## Authentication

### API Key Authentication

The server authenticates requests using MemberJunction API keys. The API key is passed via the `x-api-key` header and maps to a MemberJunction user context.

### OAuth 2.1 (Optional)

When configured, the server acts as both an OAuth resource server and an OAuth proxy:

- **RFC 9728**: Protected Resource Metadata at `/.well-known/oauth-protected-resource`
- **RFC 8414**: Authorization Server Metadata discovery
- **RFC 7591**: Dynamic Client Registration
- **PKCE**: Required for all authorization code flows
- **Scope Evaluation**: Tool-level access control via OAuth scopes

The OAuth proxy handles the authorization flow for MCP clients that don't natively support OAuth, proxying between the client and your identity provider.

#### Client registrations

An MCP client such as Claude registers itself once (RFC 7591) and keeps the client ID it is given. If the server later does not recognize that ID, the client's next token refresh is refused and its user has to connect again.

With `auth.proxy.jwtSigningSecret` set (or `MCP_JWT_SECRET`), the server stores no registrations. The client ID itself carries the registration, signed with a key derived from that secret, so:

- A registration survives restarts and redeploys, and every server instance that shares the secret accepts it.
- A registration does not expire. Set `auth.proxy.clientTtlMs` (milliseconds) to give registrations a lifetime; `0` also means never.
- One registration cannot be revoked. It grants nothing by itself (signing in and PKCE are still required), so cut off access per user. Changing the secret invalidates every registration and every access token at once, and all users connect again.

Without a signing secret, registrations are held in memory: they last 24 hours unless `clientTtlMs` says otherwise, and a restart forgets them all.

```javascript
mcpServerSettings: {
  auth: {
    mode: 'oauth',
    proxy: {
      enabled: true,
      jwtSigningSecret: process.env.MCP_JWT_SECRET,   // keep it the same across restarts and instances
      // clientTtlMs: 90 * 24 * 60 * 60 * 1000,       // optional: expire registrations after 90 days
    },
  },
},
```

#### Rate limit and reverse proxies

The OAuth proxy router limits requests per client IP: 60 per minute by default. It is mounted at the app root, so `/mcp` traffic counts against the limit too, not only the `/oauth/*` routes. Size the limit with `auth.proxy.rateLimit`.

Behind CloudFront, a load balancer or another reverse proxy, also set `trustProxy`. It is passed to Express's [`trust proxy`](https://expressjs.com/en/guide/behind-proxies.html) setting. Without it, Express sees the proxy as every request's client, so all users share one limit.

```javascript
mcpServerSettings: {
  trustProxy: 1,                // proxy hops to trust; or true, or 'loopback, 10.0.0.0/8'
  auth: {
    mode: 'oauth',
    proxy: {
      enabled: true,
      rateLimit: { windowMs: 60_000, limit: 300 },   // per client IP; omitted fields keep the defaults
    },
  },
},
```

Only set `trustProxy: true` when nothing can reach the server except through the proxy, because a client could otherwise choose its own `X-Forwarded-For`.

## Tool Filtering

Filter which tools are exposed using glob-style patterns:

```json
{
    "include": ["Get_*", "Run_Agent", "RunView_Users"],
    "exclude": ["*_AuditLogs_*", "Delete_*"]
}
```

Patterns support:
- `*` -- Match any characters
- `prefix*` -- Match tools starting with prefix
- `*suffix` -- Match tools ending with suffix
- `*contains*` -- Match tools containing text

## Compiled Tool & Schema Caching

To avoid rebuilding entity/agent/action/prompt tool definitions and Zod parameter schemas on every SSE or StreamableHTTP session initialization, the MCP server compiles and caches `ToolConfig` entries in memory on first access (`GetOrBuildCompiledToolConfigs`). Each session registers lightweight handler wrappers against the pre-compiled schemas while routing execution to the active request's authenticated `SessionContext`. Use `ClearCompiledToolCache()` when tool configuration or metadata changes at runtime and needs to be recompiled.

## Streamable HTTP Session Lifetime

Each Streamable HTTP session owns its own `McpServer`, and a session normally ends when the client sends an HTTP `DELETE`. Clients that crash, sleep or lose their network never send one, so `StreamableSessionStore` tracks session activity without evicting active sessions under an arbitrary count cap:

- A session that has not been used for `mcpServerSettings.sessionIdleTtlMs` (default **24 hours**) is closed and dropped (`mcpServerSettings.sessionSweepIntervalMs` controls background sweep cadence, default **5 minutes**). Every request on a session restarts its idle clock.
- Sessions closed explicitly by the client leave immediately via `transport.onclose`.

A client whose idle session expired sees the same thing it sees after a server restart or redeploy: the server answers a request for an `Mcp-Session-Id` it does not have with HTTP **404**. The Streamable HTTP transport defines 404 as the signal to start a new session, so the client sends a new `initialize` request with the credentials it already holds. Nobody has to sign in again.

## Access on an Open Session

A session ID routes a request to its session. It is not a credential. Every request is authenticated, including each one on a session that is already open, on both `/mcp` and the legacy `/mcp/messages`:

- **Credentials on every request.** A request without valid credentials gets the same `401` or `403` it would get when opening a session. A client whose access token expired refreshes it and carries on with the same session.
- **One user per session.** A request authenticated as a different user is told the session does not exist (`404`).
- **The user's current record.** After a request is admitted, the session's tools run as that user's current `UserInfo` (its current roles) and within the scopes of the credential on that request.

Users are deactivated and roles reassigned in MJAPI, which is a separate process, so the MCP server compares its cached users and roles with the database before authenticating whenever that cache is older than `mcpServerSettings.userCacheMaxAgeSeconds` (default **60**). The comparison is one small query, and the cache is reloaded only when something changed. It runs on demand and not on a timer, so an idle server sends no queries. Set `0` to turn it off.

That comparison cannot name a change committed after its short lookback, so the same on-demand check also reloads every user once the last full reload is older than `mcpServerSettings.userCacheReconcileIntervalSeconds` (default **21600**, six hours; `0` turns it off). It adds no timer: an idle server still sends no queries.

So a user deactivated or removed from a role is cut off within about a minute by default. API key sessions also pass through the API Key Engine's own validation cache (`scopeCacheTTLMs`, 60 seconds by default).

This covers the user's active flag and role membership. A change to what a role itself may do (entity permissions) is metadata, which this server loads at startup, so it applies after the next restart.

## CLI Options

| Option | Alias | Description |
|---|---|---|
| `--include` | `-i` | Comma-separated include patterns |
| `--exclude` | `-e` | Comma-separated exclude patterns |
| `--tools-file` | `-f` | Path to JSON filter config file |
| `--list-tools` | `-l` | List tools and exit |
| `--help` | `-h` | Show help |
| `--version` | `-v` | Show version |

## Dependencies

- `@modelcontextprotocol/sdk` -- Official MCP SDK (server, transports)
- `@memberjunction/ai-agents` -- AgentRunner for agent execution
- `@memberjunction/ai-prompts` -- AIPromptRunner for prompt execution
- `@memberjunction/ai-core-plus` -- Extended entity classes
- `@memberjunction/aiengine` -- AIEngine for metadata
- `@memberjunction/actions` / `@memberjunction/actions-base` -- Action execution
- `@memberjunction/server` -- MJ server authentication
- `@memberjunction/server-bootstrap-lite` -- Class registration manifest
- `@memberjunction/sqlserver-dataprovider` -- SQL Server data access
- `@memberjunction/api-keys` -- API key validation
- `@memberjunction/credentials` -- Credential management
- `@memberjunction/config` -- Configuration loading
- `express` -- HTTP server framework
- `jsonwebtoken` / `jwks-rsa` -- JWT validation for OAuth
- `yargs` -- CLI argument parsing
- `zod` -- Schema validation
