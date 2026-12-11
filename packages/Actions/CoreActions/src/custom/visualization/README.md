# Visualization, SVG, Mermaid & Architecture Diagram Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/visualization/`)

Server-side generation of publication-quality SVG charts, flowcharts, org/ER diagrams, word clouds, force-directed networks, multi-panel infographics, Rough.js hand-drawn sketches, headless-Chromium Mermaid diagrams, and semantic MJ Interactive Architecture Diagrams (9 actions + `shared/` theming and rendering layer).

---

## Sub-Area Deep-Dives

| Area | Documentation | Components |
|---|---|---|
| **D3 SVG Visualizations & Theming** | [SVG & Theming Guide](./docs/svg-and-theming.md) | 6 `__CreateSVG*` actions, `shared/svg-theming.ts`, `shared/svg-utils.ts`, `shared/svg-types.ts`, plus [`SVG-INTERACTIVITY.md`](../../../SVG-INTERACTIVITY.md) |
| **Mermaid & MJ Architecture Diagrams** | [Mermaid & Architecture Diagrams Guide](./docs/mermaid-and-architecture.md) | `__CreateMermaidDiagram`, `shared/mermaid-renderer.ts`, `__GetArchitectureDiagramReference`, `__RenderArchitectureDiagram` |

---

## Action Catalog (9 actions)

| Action Name | Class Name | Key Parameters | Result Codes / Notes |
|---|---|---|---|
| `__CreateSVGChart` | `CreateSVGChartAction` | `ChartType` (bar/line/pie/scatter/area), `Data`, `Width`, `Height`, `Title`, `XAxisLabel`, `YAxisLabel`, `Palette`, `ShowGrid`, `ShowLegend` | D3 server-side SVG charts (`INVALID_CHART_TYPE`, `INVALID_DATA`) |
| `__CreateSVGDiagram` | `CreateSVGDiagramAction` | `DiagramType` (flowchart/org/ER), `Nodes`, `Edges`, `Direction`, `Width`, `Height`, `Title`, `Palette`, `Seed` | Structured diagrams with Dagre layout |
| `__CreateSVGWordCloud` | `CreateSVGWordCloudAction` | `CloudType`, `Words`, `MaxWords`, `Width`, `Height`, `Title`, `Palette`, `Seed`, `Rotation`, `MinFont`, `MaxFont` | Weighted word clouds & tag bars via `d3-cloud` |
| `__CreateSVGNetwork` | `CreateSVGNetworkAction` | `NetworkType` (force/tree/radial), `Nodes`, `Edges`, `Physics`, `NodeShape`, `ShowLabels`, `ShowLegend`, `EnableTooltips`, `EnablePanZoom`, `ShowZoomControls` | Network graphs via `d3-force` |
| `__CreateSVGInfographic` | `CreateSVGInfographicAction` | `Spec` (multi-panel layout, title, subtitle, footer, width, palette) | Composes multi-panel visual summaries |
| `__CreateSVGSketchDiagram` | `CreateSVGSketchDiagramAction` | `DiagramType`, `Nodes`, `Edges`, `Direction`, `Roughness`, `FillStyle`, `Bowing`, interactivity flags | Hand-drawn whiteboard aesthetic via `roughjs` |
| `__CreateMermaidDiagram` | `CreateMermaidDiagramAction` | `Code`, `Theme`, `Config` | Renders Mermaid to SVG via headless Chromium (`BROWSER_UNAVAILABLE`, `CODE_TOO_LARGE`, `INVALID_CODE`) |
| `__GetArchitectureDiagramReference` | `GetArchitectureDiagramReferenceAction` | Diagram kind (`workflow` \| `lifecycle` \| `sequence` \| `dataflow`) | Returns authoring reference from `@memberjunction/ai-diagrams` |
| `__RenderArchitectureDiagram` | `RenderArchitectureDiagramAction` | Semantic JSON spec (max 500,000 chars) | Renders interactive architecture diagrams without manual pixel coordinates |

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [SVG & Theming Guide](./docs/svg-and-theming.md)
- [Mermaid & Architecture Diagrams Guide](./docs/mermaid-and-architecture.md)
- [SVG Interactivity Specification](../../../SVG-INTERACTIVITY.md)
