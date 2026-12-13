# Model Context Protocol (MCP) Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/mcp/`)

Bridges external **Model Context Protocol (MCP)** servers into MemberJunction's Actions framework via `@memberjunction/ai-mcp-client`. Allows agents, workflows, and administrators to test MCP connections, discover and sync remote tools into MJ metadata, and invoke MCP tools either explicitly or through auto-generated synced Actions.

---

## Action Catalog (5 actions)

| Action Name | Class Name | Key Parameters | Outputs | Result Codes / Notes |
|---|---|---|---|---|
| `Execute MCP Tool` | `ExecuteMCPToolAction` | `ConnectionID` (required), `ToolName` (required), tool arguments, `Timeout` | `ToolOutput`, `StructuredOutput`, `DurationMs`, `IsToolError` | Connects (if needed) and invokes any tool on the MCP server |
| `MCPToolAction` | `MCPToolAction` | `ConnectionID`, `Timeout`, plus synced tool parameters | `ToolOutput`, `StructuredOutput`, `DurationMs`, `IsToolError`, `ToolName`, `ServerName` | Generic `DriverClass` for all auto-generated MCP Tool Actions synced via `syncActionsForServer` (`TOOL_NOT_FOUND`, `NO_CONNECTION`) |
| `List MCP Tools` | `ListMCPToolsAction` | `ConnectionID` (required) | `Tools`, `ToolCount` | Lists live tools advertised by the connected MCP server (`LIST_FAILED`) |
| `Sync MCP Tools` | `SyncMCPToolsAction` | `ConnectionID` (required) | `Added`, `Updated`, `Deprecated`, `Total` | Synchronizes remote MCP tool definitions into MJ metadata (`SYNC_FAILED`) |
| `Test MCP Connection` | `TestMCPConnectionAction` | `ConnectionID` (required) | `ServerName`, `ServerVersion`, `LatencyMs`, `Capabilities` | Health check and capability discovery (`CONNECTION_FAILED`) |

---

## Configuration Requirements

- Create and enable an MCP server connection record (`ConnectionID`) in MemberJunction's MCP Server Connections metadata with transport settings (stdio/SSE/Streamable HTTP) and any required auth credentials.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Execute MCP Tool',
    Params: [
        { Name: 'ConnectionID', Value: 'mcp-conn-uuid' },
        { Name: 'ToolName', Value: 'search_issues' },
        { Name: 'query', Value: 'is:open label:p0' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
