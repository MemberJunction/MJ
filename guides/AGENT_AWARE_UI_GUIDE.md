# Agent-aware UI in Explorer

A dashboard with two grids already has two agent targets. The dashboard supplies application context and any domain-specific operations. The grids describe their own state, permissions and callbacks. Explorer publishes a single browser tool, `ComponentUI`, regardless of how many controls are mounted.

## How a request reaches a widget

| Entry point | Browser path | Response |
| --- | --- | --- |
| An async agent requests an operation over the WebSocket | `ClientToolRequests` → `AgentClientSession.handleToolRequest` → `dispatchTool` | One correlated `RespondToClientToolRequest` |
| A realtime agent uses `ContextTool` | Explorer's registered adapter → `AgentClientSession.InvokeClientTool` → `dispatchTool` | Local return to the channel. Voice omits the media attachment. |

Both routes use the same registered definition, synchronous `ToolRequested$` veto, registration check, `ClientToolRegistry.Execute` timeout and completion event. A veto or stale registration prevents execution. A timeout settles the response once. Handlers remain responsible for stopping work that has already started.

`ExplorerClientTools` owns global and active-surface registrations. The manifest comes from those registrations. Existing `SetAgentClientTools` hooks still publish named tools for app-specific operations. Use `SetAgentContext` for compact, changing dashboard context. Keep server-side actions and their permissions in the existing server framework.

## Find and use the right instance

1. Send `{"operation":"describe"}`. Each entry has an opaque `ID`, a `Type`, a `Label` and, where present, a `ParentID`. Follow `NextOffset` with `{"operation":"describe","offset":12}` when the returned offset is 12.
2. Use `{"operation":"inspect","component":"example-2"}` to read one widget's current state. Substitute a live ID from step 1 throughout.
3. Use `{"operation":"capabilities","component":"example-2"}` for the available actions, effects and parameter types. An action may become unavailable before execution.
4. Send one typed command. For a sortable entity viewer, this requests sorting by a visible name field.

```json
{
  "operation": "execute",
  "component": "example-2",
  "action": "sort",
  "parameters": { "field": "Name", "direction": "asc" }
}
```

Discover again after navigating, rebinding a view or changing the active surface. Wait for the UI to finish loading before using row positions. The directory has a 12-item page and an 8,192-character result budget. Inspection avoids sending the entire component tree, entity instances or handler functions.

| Widget | Examples of available operations |
| --- | --- |
| View workspace | Search, list accessible saved views and switch when there are no unsaved changes |
| Entity viewer | Search, change pages and sort the server result by a readable displayed field |
| Grid | Inspect columns, list permitted display names, select and open rows by their current one-based positions |
| Record detail and form | Open or close the panel, inspect permitted captions, list sections, search and show a section |
| Tab strip | Activate an unambiguous tab key |
| Tree | Page through visible nodes, filter, expand, collapse or select a node by its current reference |

### An example in Data Explorer

Start at **Data Explorer → Overview**. `ListSavedViews` and `OpenEntityData` are dashboard tools available before a grid exists. `BackToEntityBrowser` returns to Overview. For a saved view, pass its exact ID from the list to `OpenSavedViewInExplorer`.

![Overview in the Data Explorer navigation rail](images/agent-aware-ui/06-overview.png)

The workspace, viewer and grid each handle their own part of this interaction. Sorting on the viewer applies across the result set. Filtering on the workspace updates the same quick filter a user can type into.

![AI Vendors before sorting](images/agent-aware-ui/01-vendors.png)
![Vendors ordered by name](images/agent-aware-ui/02-sorted.png)
![Two records match Amazon](images/agent-aware-ui/03-search.png)

Opening the second displayed row activates a record form. Its section keys come from the form. The previous workspace ID can no longer change the filter.

![Amazon Bedrock details](images/agent-aware-ui/04-open.png)
![The AI Vendor Types section shows Inference Provider](images/agent-aware-ui/05-section.png)

## Add support to a reusable component

Implement the behavior at the [widget layer](UI_LAYERING_GUIDE.md). In Angular, call the registration helper in an injection context such as a component field initializer. The helper reads the host element, finds its nearest registered ancestor and unregisters on destruction.

```ts
import { RegisterAgentComponent } from '@memberjunction/ui-primitives-core/angular';

// Inside the widget class. SelectTab is also the click handler.
private readonly agent = RegisterAgentComponent({
    Type: 'reportTabs',
    Label: () => 'Report sections',
    Identity: () => this.ReportID,
    Enabled: () => !this.Loading,
    State: () => ({ selected: this.SelectedTab }),
    Actions: () => [{
        Name: 'activate',
        Description: 'Show an available report section.',
        Effect: 'navigate',
        Parameters: { key: { Type: 'string', Values: this.VisibleKeys, Required: true } },
        Execute: ({ key }) => {
            if (typeof key !== 'string' || !this.VisibleKeys.includes(key)) return { Success: false };
            this.SelectTab(key);
            return { Success: true };
        },
    }],
});
```

Prefer `mj-tab-nav` for standard tabs. It includes this behavior. A non-Angular host can own an `AgentComponentRegistry` from `@memberjunction/ui-primitives-core/core`, supply `Active` and `Parent` callbacks to `Register`, and dispose each returned handle on unmount. Create one directory per application and invalidate it on surface changes.

- Project only labels and state the current user may read. Recheck field permissions and visibility in the adapter. Never return a record, credential or raw DOM snapshot. Mark private subtrees with `data-mj-agent-exclude` or `data-mj-sensitive`.
- Explorer scopes discovery to the workspace shell. Inactive, hidden, inert, excluded and modal-blocked controls are unavailable. A changed parent, data identity or surface invalidates the old address.
- Use `read` for queries and `navigate` for transient interaction. A read-only host can inspect and invoke read operations. A parent can narrow child actions through `AllowChildAction`. The directory rechecks permission after a pending read or approval.
- Mark persisted changes as `edit` or `destructive`. Both require a host-supplied `AuthorizeChange` decision per invocation. Explorer supplies no blanket write approval. Never accept authorization from model parameters.
- Keep legacy aliases on the same callbacks and validation as the widget. See `BuildTabNavigationTool` and `ApplyViewerAgentSort`. Custom handlers must enforce their own policies, including trusted invocation context when provided.

## Screen sharing and input control

Widget navigation works without sharing pixels. A realtime session evaluates transport support, host capability and channel policy before offering camera or screen capture. A selected stream can be waiting, hidden, on standby or stalled. The transmission indicator requires a recent frame accepted by the local transport. It cannot confirm what a remote model actually perceived.

`ControlSharedSurface` is a separate, temporary user grant bound to a specific call and capture. Starting a share does not grant input. Only a verified target can offer control. Inspection returns short-lived handles for permitted controls. Click, type and scroll use these handles. Commands run in order, and revocation aborts queued work. The audit stream records operations and outcomes without typed text.

The browser implementation covers the verified MJ tab. A desktop or extension host can implement `BoundSurfaceBridge` to bind an opaque identity from its picker. It must invalidate on navigation, permission loss, a source change or disconnect, and check identity and cancellation immediately before input in the receiving process. The library supplies no native input driver or ambient foreground-window fallback.

## Reproduce locally

Use a development build with local sign-in, Angular debug APIs and seeded AI Vendors. Run from the repository root with the Explorer URL. The optional second argument is a screenshot directory.

```sh
node scripts/smoke-agent-aware-ui.mjs http://localhost:4201
```

This muted headless check invokes the browser's realtime adapter, observes the shared SDK completion event, verifies the visible grid and record form, and checks stale target rejection. It requires no live model. The [Explorer parity test](../packages/Angular/Explorer/explorer-app/src/__tests__/explorer-client-tools.test.ts) supplies an observable in place of the WebSocket transport and checks the same commands, veto and response correlation through both entry points.

---

## Related Guides & Package References

- [Conversations UX Stack Guide](CONVERSATIONS_UX_STACK_GUIDE.md) — Chat surfaces dispatching client tools into Explorer
- [Chat Extensibility Guide](CHAT_EXTENSIBILITY_GUIDE.md) — Slot contracts and custom interactive cards
- [Browser Extension Guide](BROWSER_EXTENSION_GUIDE.md) — `PreActSupervisorHook` and permission ladder for browser-level agent actions
- [UI Layering Guide](UI_LAYERING_GUIDE.md) — Where client-tool handlers live across L0–L3 layers
- [Navigation and Routing Guide](NAVIGATION_AND_ROUTING_GUIDE.md) — Opening entity records and updating view state from tools
- [`packages/Angular/Generic/agent-client/README.md`](../packages/Angular/Generic/agent-client/README.md) — Client-side agent tool SDK and adapter layer
- [`packages/Angular/Generic/agents/README.md`](../packages/Angular/Generic/agents/README.md) — Agent UI components in Angular
