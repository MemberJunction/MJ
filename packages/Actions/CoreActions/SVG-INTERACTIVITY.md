# SVG Visualization Interactivity Guide

## Overview

MemberJunction SVG visualization actions now support interactive features including tooltips, pan/zoom, and hover behaviors. These features enhance usability for large datasets and provide better user experience.

## Features

### 1. **Native Tooltips (Script-Free)**
- Hover over nodes/elements to see contextual information
- Emits native SVG `<title>` elements alongside `data-tooltip` attributes
- Works after `SVGUtils.SanitizeSVG` without inline JavaScript or CSP exceptions
- Host-side viewers can also read `data-tooltip` for richer custom tooltip UI

### 2. **Pan and Zoom (Host-Side Contract)**
- Inline `<script>` elements are stripped by `SVGUtils.SanitizeSVG` by design, so the SVG actions do **not** embed pan/zoom JavaScript or interactive SVG buttons.
- When `EnablePanZoom` is `true`, the actions wrap content in `<g id="pan-zoom-container">`, annotate the root `<svg>` with `data-pan-zoom="true"`, `data-pan-zoom-container="pan-zoom-container"`, `data-pan-zoom-min-scale="0.5"`, `data-pan-zoom-max-scale="3"` (and `data-zoom-controls="true"` when `ShowZoomControls` is `true`), and surface warnings via `AIDirectives` on `ActionResultSimple` (forwarded by `ActionEngine` without adding an `Output` parameter that would shadow `Message` in agent pipelines; also returned on `result.warnings` for direct callers).
- Host-side viewers read these attributes to attach mouse wheel zoom, drag pan, touch gestures, and optional zoom controls safely outside the SVG markup.

### 3. **Scrolling Containers**
- Wrap large visualizations in scrollable div
- Configurable max width/height
- Styled with border and shadow
- Ideal for 500+ node networks

## Usage

### Enable Tooltips

```javascript
await runAction({
    ActionName: 'Create SVG Network',
    Params: [
        { Name: 'NetworkType', Value: 'force' },
        { Name: 'Nodes', Value: JSON.stringify(nodes) },
        { Name: 'Edges', Value: JSON.stringify(edges) },
        { Name: 'EnableTooltips', Value: 'true' }  // Enable tooltips
    ]
});
```

### Enable Pan/Zoom

```javascript
await runAction({
    ActionName: 'Create SVG Network',
    Params: [
        { Name: 'NetworkType', Value: 'force' },
        { Name: 'Nodes', Value: JSON.stringify(nodes) },
        { Name: 'Edges', Value: JSON.stringify(edges) },
        { Name: 'EnablePanZoom', Value: 'true' },      // Enable pan/zoom
        { Name: 'ShowZoomControls', Value: 'true' }   // Show +/- buttons
    ]
});
```

### Enable Scrolling Container

```javascript
await runAction({
    ActionName: 'Create SVG Network',
    Params: [
        { Name: 'NetworkType', Value: 'force' },
        { Name: 'Nodes', Value: JSON.stringify(nodes) },
        { Name: 'Edges', Value: JSON.stringify(edges) },
        { Name: 'WrapWithContainer', Value: 'true' },    // Enable scrolling
        { Name: 'MaxContainerWidth', Value: '1200' },    // Max width in px
        { Name: 'MaxContainerHeight', Value: '800' }     // Max height in px
    ]
});
```

### Combine Multiple Features

```javascript
await runAction({
    ActionName: 'Create SVG Network',
    Params: [
        { Name: 'NetworkType', Value: 'force' },
        { Name: 'Nodes', Value: JSON.stringify(nodes) },
        { Name: 'Edges', Value: JSON.stringify(edges) },
        { Name: 'EnableTooltips', Value: 'true' },
        { Name: 'EnablePanZoom', Value: 'true' },
        { Name: 'ShowZoomControls', Value: 'true' },
        { Name: 'WrapWithContainer', Value: 'true' }
    ]
});
```

## Parameters

### Create SVG Network

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `EnableTooltips` | boolean | false | Emit script-free native SVG `<title>` hover tooltips and `data-tooltip` attributes |
| `EnablePanZoom` | boolean | false | Emit `data-pan-zoom*` metadata and `#pan-zoom-container` for a host-side viewer (no inline script) |
| `ShowZoomControls` | boolean | false | Emit `data-zoom-controls="true"` metadata for a host-side viewer when `EnablePanZoom` is true (no embedded buttons) |
| `WrapWithContainer` | boolean | false | Wrap in scrollable container |
| `MaxContainerWidth` | number | 1200 | Max container width (px) |
| `MaxContainerHeight` | number | 800 | Max container height (px) |

## Embedding Interactive SVGs

### ✅ Correct: Inline SVG

Interactive features require inline SVG embedding:

```html
<!-- Works with interactivity -->
<div [innerHTML]="svgString | safeHtml"></div>
```

```typescript
// Angular Component
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

export class MyComponent {
    svgString: SafeHtml;

    constructor(private sanitizer: DomSanitizer) {
        this.svgString = this.sanitizer.bypassSecurityTrustHtml(svgHtml);
    }
}
```

### ❌ Incorrect: Image Tag

```html
<!-- Does NOT work with interactivity (browser security) -->
<img [src]="'data:image/svg+xml,' + svgString">
```

## Content Security Policy (CSP)

Interactive SVGs use inline JavaScript and require CSP configuration:

### Option 1: Allow Inline Scripts (Simple)

```http
Content-Security-Policy: script-src 'self' 'unsafe-inline';
```

### Option 2: Nonce-Based (Secure)

```html
<!-- Server-side: Add nonce to SVG -->
<svg nonce="{{generatedNonce}}">
    <script nonce="{{generatedNonce}}">...</script>
</svg>
```

```http
Content-Security-Policy: script-src 'self' 'nonce-abc123';
```

## Browser Compatibility

| Feature | Chrome | Firefox | Safari | Edge | Mobile |
|---------|--------|---------|--------|------|--------|
| Tooltips | ✅ 90+ | ✅ 88+ | ✅ 14+ | ✅ 90+ | ✅ iOS 14+, Android 90+ |
| Pan/Zoom (Mouse) | ✅ 90+ | ✅ 88+ | ✅ 14+ | ✅ 90+ | N/A |
| Pan/Zoom (Touch) | ✅ 90+ | ✅ 88+ | ✅ 14+ | ✅ 90+ | ✅ iOS 14+, Android 90+ |
| Scrolling Container | ✅ All | ✅ All | ✅ All | ✅ All | ✅ All |

## Security

### Safe by Design
- ✅ All SVG output passes through `SVGUtils.SanitizeSVG` (DOMPurify)
- ✅ No inline `<script>` tags or event handler attributes are preserved
- ✅ Tooltips use native SVG `<title>` elements plus `data-tooltip` attributes
- ✅ Pan/zoom uses declarative `data-pan-zoom*` / `data-zoom-controls` metadata for host-side viewers

### Sanitization
- ✅ All `<script>` tags and inline event handlers removed
- ✅ External script sources blocked
- ✅ External hrefs blocked (except #anchors and mailto:)

## Performance

### Recommended Limits
- **Small graphs:** < 100 nodes - All features work smoothly
- **Medium graphs:** 100-500 nodes - Pan/zoom recommended
- **Large graphs:** 500+ nodes - Use scrolling container + pan/zoom
- **Very large graphs:** 1000+ nodes - Consider pagination or filtering

### Optimization Tips
1. Enable pan/zoom only when needed (large graphs)
2. Use scrolling container for better performance than DOM pan/zoom
3. Limit tooltip text to 1-2 lines
4. Avoid zoom controls on mobile (use native touch gestures)

## Examples

### Example 1: Research Network with Tooltips

```typescript
const nodes = [
    { id: '1', label: 'Paper A', group: 'ML' },
    { id: '2', label: 'Paper B', group: 'NLP' },
    { id: '3', label: 'Paper C', group: 'CV' }
];

const edges = [
    { source: '1', target: '2', weight: 0.8, directed: true },
    { source: '2', target: '3', weight: 0.6, directed: true }
];

const result = await runAction({
    ActionName: 'Create SVG Network',
    Params: [
        { Name: 'NetworkType', Value: 'force' },
        { Name: 'Nodes', Value: JSON.stringify(nodes) },
        { Name: 'Edges', Value: JSON.stringify(edges) },
        { Name: 'EnableTooltips', Value: 'true' },
        { Name: 'ShowLabels', Value: 'true' },
        { Name: 'ShowLegend', Value: 'true' }
    ]
});

// Tooltips show: "Paper A (ML)", "Paper B (NLP)", etc.
```

### Example 2: Large Org Chart with Pan/Zoom

```typescript
const orgData = {
    id: '1',
    label: 'CEO',
    role: 'Chief Executive',
    children: [
        { id: '2', label: 'CTO', role: 'Technology', children: [...] },
        { id: '3', label: 'CFO', role: 'Finance', children: [...] }
    ]
};

const result = await runAction({
    ActionName: 'Create SVG Network',
    Params: [
        { Name: 'NetworkType', Value: 'tree' },
        { Name: 'Nodes', Value: JSON.stringify(orgData) },
        { Name: 'EnablePanZoom', Value: 'true' },
        { Name: 'ShowZoomControls', Value: 'true' },
        { Name: 'Width', Value: '1600' },
        { Name: 'Height', Value: '1200' }
    ]
});
```

### Example 3: Dashboard Infographic with Scrolling

```typescript
const panels = [
    { svg: chartSvg1, title: 'Revenue' },
    { svg: chartSvg2, title: 'Users' },
    { svg: networkSvg, title: 'Connections' }
];

const result = await runAction({
    ActionName: 'Create SVG Infographic',
    Params: [
        {
            Name: 'Spec',
            Value: JSON.stringify({
                title: 'Q4 2024 Dashboard',
                columns: 2,
                panels: panels,
                width: 1400
            })
        },
        { Name: 'WrapWithContainer', Value: 'true' },
        { Name: 'MaxContainerHeight', Value: '900' }
    ]
});
```

## Troubleshooting

### Tooltips Not Appearing
- ✅ Check that SVG is inline (not `<img>` tag)
- ✅ Verify CSP allows inline scripts
- ✅ Check browser console for JavaScript errors
- ✅ Ensure `EnableTooltips` is set to `'true'` (string)

### Pan/Zoom Not Working
- ✅ Verify SVG is inline embedded
- ✅ Check that content is wrapped in `pan-zoom-container` group
- ✅ Test with mouse wheel first (easier to diagnose)
- ✅ On mobile, ensure touch events are not blocked

### Scrolling Container Not Showing
- ✅ Check that `WrapWithContainer` is `'true'`
- ✅ Verify SVG dimensions exceed container max dimensions
- ✅ Check that parent element allows overflow

### Performance Issues
- ✅ Reduce number of nodes (< 500 recommended)
- ✅ Disable unnecessary features (tooltips if not needed)
- ✅ Use scrolling container instead of pan/zoom for very large graphs
- ✅ Consider pagination or filtering data

## Advanced Usage

### Custom Tooltip Content

To customize tooltip content, generate nodes with custom data attributes:

```typescript
// Server-side action modification (advanced)
node.setAttribute('data-tooltip', `
    ${node.label}
    Connections: ${node.degree}
    Group: ${node.group}
    Last Updated: ${node.lastUpdated}
`.trim());
```

### Custom Pan/Zoom Limits

Modify `svg-utils.ts` to expose min/max scale as parameters:

```typescript
// Future enhancement - expose as action parameters
SVGUtils.generatePanZoomScript(containerId, minScale, maxScale, showControls);
```

### Styling Zoom Controls

Zoom control buttons can be styled via CSS:

```css
#zoom-controls rect {
    fill: #4CAF50 !important;
    stroke: #2E7D32 !important;
}

#zoom-controls text {
    fill: white !important;
}
```

## API Reference

### SVGUtils Methods

#### `wrapWithScrollContainer(svgString, maxWidth, maxHeight, showBorder, borderColor)`
Wraps SVG in scrollable HTML div container.

**Parameters:**
- `svgString` (string): The SVG XML string
- `maxWidth` (number): Max container width (default: 1200)
- `maxHeight` (number): Max container height (default: 800)
- `showBorder` (boolean): Show container border (default: true)
- `borderColor` (string): Border color hex (default: '#ddd')

**Returns:** HTML string with wrapped SVG

---

#### `AddTooltipSupport(svg, doc)`
Adds script-free tooltip support to SVG elements carrying `data-tooltip`.

**Parameters:**
- `svg` (SVGElement): The SVG element to enhance
- `doc` (Document): The document context

**Side Effects:** Inserts a native SVG `<title>` child inside each `[data-tooltip]` element (if one is not already present) while keeping `data-tooltip` intact for host-side viewers.

---

#### `AddPanZoomMetadata(svg, options)`
Annotates the root `<svg>` element with declarative `data-pan-zoom*` and optional `data-zoom-controls` metadata for host-side pan/zoom viewers.

**Parameters:**
- `svg` (SVGElement): The root SVG element to annotate
- `options`: `{ containerId?: string; minScale?: number; maxScale?: number; showControls?: boolean }`

**Returns:** Warning message explaining that inline `<script>` tags are stripped by `SVGUtils.SanitizeSVG`.

---

## Future Enhancements

Planned features for future releases:

- [ ] **Minimap overlay** - Show zoomed-out view with viewport indicator
- [ ] **Search/filter** - Highlight nodes matching search criteria
- [ ] **Lasso selection** - Select multiple nodes with mouse drag
- [ ] **Export state** - Save/restore pan/zoom position
- [ ] **Animation** - Smooth transitions when data changes
- [ ] **Highlight connected** - Fade unconnected nodes on hover
- [ ] **Expand/collapse** - Toggle tree branches
- [ ] **Rough.js integration** - Hand-drawn style diagrams

---

## Support

For issues or feature requests:
- GitHub: https://github.com/MemberJunction/MJ/issues
- Documentation: https://docs.memberjunction.org

---

**Last Updated:** 2025-10-20
**Version:** 2.108.0+
