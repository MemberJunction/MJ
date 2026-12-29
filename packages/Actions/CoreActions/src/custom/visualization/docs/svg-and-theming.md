# D3 SVG Visualizations, Shared Theming & Sanitization

> [Core Actions Root](../../../../README.md) / [Visualization](../README.md) / **SVG & Theming**

Covers the six `__CreateSVG*` actions and the shared rendering/sanitization utilities under `src/custom/visualization/shared/`.

---

## Shared Layer (`src/custom/visualization/shared/`)

| File | Purpose |
|---|---|
| `svg-utils.ts` (`SVGUtils`) | Server-side JSDOM SVG creation, DOMPurify sanitization (XSS-safe markup), deterministic PRNG seeding, and responsive container wrapping |
| `svg-theming.ts` | Built-in color palettes, typography scales, contrast-safe axis/label styling |
| `svg-types.ts` | Shared TypeScript interfaces for charts, nodes, edges, panels, and interactive container options |

## Interactive Controls

Actions supporting interactive HTML/SVG output (`__CreateSVGNetwork`, `__CreateSVGSketchDiagram`, and related SVG builders) accept `EnableTooltips`, `EnablePanZoom`, `ShowZoomControls`, `WrapWithContainer`, `MaxContainerWidth`, and `MaxContainerHeight`. Because `SVGUtils.SanitizeSVG` strips all `<script>` elements by design, `EnableTooltips` emits native script-free SVG `<title>` elements alongside `data-tooltip`, and `EnablePanZoom` / `ShowZoomControls` emit `data-pan-zoom*` / `data-zoom-controls` metadata plus a warning for host-side viewers. For the full interactivity contract and security model, see [`SVG-INTERACTIVITY.md`](../../../../SVG-INTERACTIVITY.md).

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const chart = await ActionEngineServer.Instance.RunAction({
    ActionName: '__CreateSVGChart',
    Params: [
        { Name: 'ChartType', Value: 'bar' },
        { Name: 'Title', Value: 'Quarterly Bookings ($K)' },
        { Name: 'Data', Value: [{ label: 'Q1', value: 420 }, { label: 'Q2', value: 580 }, { label: 'Q3', value: 640 }] },
        { Name: 'Width', Value: 720 },
        { Name: 'Height', Value: 400 },
        { Name: 'ShowGrid', Value: true },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Visualization README](../README.md)
- [Mermaid & Architecture Diagrams Guide](./mermaid-and-architecture.md)
- [SVG Interactivity Specification](../../../../SVG-INTERACTIVITY.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
