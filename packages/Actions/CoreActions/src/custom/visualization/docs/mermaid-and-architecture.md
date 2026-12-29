# Mermaid Rendering & MJ Interactive Architecture Diagrams

> [Core Actions Root](../../../../README.md) / [Visualization](../README.md) / **Mermaid & Architecture Diagrams**

Covers browser-backed Mermaid SVG rendering and semantic MJ Interactive Architecture Diagrams (`@memberjunction/ai-diagrams`).

---

## 1. Mermaid Diagram Rendering (`__CreateMermaidDiagram` & `MermaidRenderer`)

- **`MermaidRenderer`** (`shared/mermaid-renderer.ts`): A `BaseSingleton` wrapping Playwright headless Chromium + `mermaid` to produce crisp SVG diagrams with strict config validation (`SAFE_CONFIG_STRING` prevents CSS/markup injection via config strings).
- **Chromium Prerequisite:** Playwright does not automatically bundle Chromium at install time. On the server host, either:
  - Run `npx playwright install chromium`, **or**
  - Set `MJ_CHROMIUM_EXECUTABLE_PATH` to an existing Chrome/Chromium binary.
  - Without a Chromium binary, `__CreateMermaidDiagram` fails cleanly with `ResultCode: 'BROWSER_UNAVAILABLE'`.
- **Inputs:** `Code`, `Theme`, `Config`. Enforces code-size bounds (`CODE_TOO_LARGE`) and syntax validation (`INVALID_CODE`).

---

## 2. MJ Interactive Architecture Diagrams

Designed specifically for AI agents so the LLM writes a **semantic JSON spec** (no brittle pixel coordinates) that `@memberjunction/ai-diagrams` lays out deterministically:

1. **`__GetArchitectureDiagramReference`** (`get-architecture-diagram-reference.action.ts`) — Returns schema and authoring guidelines for `workflow`, `lifecycle`, `sequence`, and `dataflow` diagram types.
2. **`__RenderArchitectureDiagram`** (`render-architecture-diagram.action.ts`) — Validates the JSON spec (capped at `500,000` characters to protect render workers) and renders an interactive diagram (`SUCCESS`, `INVALID_INPUT`).

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const diagram = await ActionEngineServer.Instance.RunAction({
    ActionName: '__CreateMermaidDiagram',
    Params: [
        { Name: 'Code', Value: 'flowchart LR\n  A[Ingest] --> B[Normalize]\n  B --> C[Persist]' },
        { Name: 'Theme', Value: 'default' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Visualization README](../README.md)
- [SVG & Theming Guide](./svg-and-theming.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
