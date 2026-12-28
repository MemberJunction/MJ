---
"@memberjunction/ai": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/whiteboard-core": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/browser-extension-core": patch
---

Prevent read-only and exposure-refused realtime channel tools from emitting channel activity and auto-revealing the surface panel (#6391).

- Added optional `ReadsOnly?: boolean` to `RealtimeToolDefinition`, `RealtimeChannelVerb`, and `WhiteboardToolDefinition`, and propagated it through `BuildToolBackedVerbs` and `MergeVerbOffers`.
- Marked purely read-only channel tools and verbs with `ReadsOnly: true` (`browser_Inspect`, `browser_GetPageText`, `browser_DescribePage`, `browser_LocateElement`, `Whiteboard_InspectWidget`, `ArtifactWorkspace.get_state`, `InteractiveComponent` read-only standard verbs, and `LocalBrowser` read verbs) while keeping mutating tools non-read-only.
- Moved `noteChannelActivity(plugin)` in `RealtimeSessionRuntime` below the exposure refusal check and skipped it when the matched tool or verb has `ReadsOnly === true` on both the native-tool and `ContextTool` proxy routes.
