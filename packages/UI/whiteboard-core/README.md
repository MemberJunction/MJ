# `@memberjunction/whiteboard-core`

Pure `L0` framework-free, DOM-free, RxJS-free, MemberJunction-free collaborative whiteboard engine lifted from `@memberjunction/ng-whiteboard`.

## Capabilities

- **`WhiteboardState`**: Typed multi-page board model with undo/redo, persistence (`ToJSON` / `FromJSON` / `LoadFromJSON`), and incremental scene deltas (`SceneDeltaSince`), backed by zero-RxJS `WhiteboardEventStream`.
- **AI Agent Tool API**: `whiteboard-tools.ts` for agent-driven scene queries and mutations.
- **Export**: Self-contained HTML and SVG export (`whiteboard-export.ts`).
- **Governance & UI Models**: Item protection (`whiteboard-item-protection.ts`), tool roster (`whiteboard-tool-roster.ts`), and context menu descriptors (`whiteboard-context-menu.ts`).
- **Sandboxed Widgets**: Protocol, bridge, and broker (`whiteboard-widget-protocol.ts`, `whiteboard-widget-bridge.ts`, `whiteboard-widget-broker.ts`).

## Consumers

- [`@memberjunction/ng-whiteboard`](../../Angular/Generic/whiteboard) (`L2A`) — extends `WhiteboardState` with RxJS `Observable` streams and delegates all L0 utilities here.
