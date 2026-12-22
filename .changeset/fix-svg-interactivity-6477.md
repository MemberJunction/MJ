---
"@memberjunction/core-actions": patch
---

Fix SVG network and sketch actions (`CreateSVGNetworkAction`, `CreateSVGSketchDiagramAction`) and `SVGUtils.AddTooltipSupport` so `EnableTooltips`, `EnablePanZoom`, and `ShowZoomControls` work accurately after `SVGUtils.SanitizeSVG` strips inline `<script>` elements (#6477). Tooltips now emit native, script-free SVG `<title>` elements alongside `data-tooltip` (removing dead `#mj-tooltip` / `#mj-tooltip-bg` nodes and scripts), and pan/zoom now annotates the root `<svg>` with declarative `data-pan-zoom*` / `data-zoom-controls` metadata for host-side viewers plus explicit `result.warnings` across all network (`force`, `tree`, `radial`) and sketch (`flow`, `org`, `er`) modes without weakening SVG sanitization.
