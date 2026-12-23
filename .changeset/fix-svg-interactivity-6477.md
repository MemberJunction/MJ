---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
---

Fix SVG network and sketch actions (`CreateSVGNetworkAction`, `CreateSVGSketchDiagramAction`) and `SVGUtils.AddTooltipSupport` so `EnableTooltips`, `EnablePanZoom`, and `ShowZoomControls` work accurately after `SVGUtils.SanitizeSVG` strips inline `<script>` elements (#6477). Tooltips now emit native, script-free SVG `<title>` elements alongside `data-tooltip` (removing dead `#mj-tooltip` / `#mj-tooltip-bg` nodes and scripts), pan/zoom now annotates the root `<svg>` with declarative `data-pan-zoom*` / `data-zoom-controls` metadata for host-side viewers, warnings are emitted via `AIDirectives` on `ActionResultSimple` (so they survive `ActionEngine.InternalRunAction` without altering `Message` or shadowing it as the sole `Output` parameter in agent pipelines) as well as `result.warnings`, and `Create SVG Sketch Diagram` parameter descriptions in `metadata/actions/.svg-visualization-actions.json` match the real script-free/host-viewer contract without weakening SVG sanitization.
