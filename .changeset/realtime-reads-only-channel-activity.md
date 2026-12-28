---
"@memberjunction/ai": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/ng-conversations": patch
---

Prevent read-only and exposure-refused realtime channel tools from emitting channel activity and auto-revealing the surface panel (#6391).

- Added optional `ReadsOnly?: boolean` to `RealtimeToolDefinition` and `IsReadOnlyTool` / `IsReadOnlyVerb` hooks on `BaseRealtimeChannelClient`.
- Marked purely read-only channel tools and verbs as read-only (`browser_Inspect`, `browser_GetPageText`, `browser_DescribePage`, `browser_LocateElement`, `Whiteboard_InspectWidget`, `ArtifactWorkspace.get_state`, and `InteractiveComponent` read-only standard verbs `get_data_state`, `validate`, `is_dirty`) while keeping mutating tools non-read-only.
- Moved `noteChannelActivity(plugin)` in `RealtimeSessionRuntime` below the exposure refusal check and skipped it when the matched tool or verb is read-only on both the native-tool and `ContextTool` proxy routes.
