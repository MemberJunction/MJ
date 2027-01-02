---
"@memberjunction/mobile-app": patch
---

Add full Mobile Chat artifact support (batched `MJ: Conversation Detail Artifacts` → `MJ: Artifact Versions` → `MJ: Artifacts` loading, tap-to-open artifact cards with type badges and version chips, full-screen Mobile Artifact Viewer modal/screen with version switcher, live User View rendering with 1-tap Open in Data Explorer, rich Markdown, JSON/Code/SQL with 1-click Copy, and sandboxed HTML/SVG WebView), render `ActionableCommands` (`OpenView`, `OpenRecord`, `OpenApp`, `open:url`) beneath assistant messages, fix inline bold+emoji markdown rendering, and ship the native Mobile Data Explorer `Views` surface (`UserViewsLibraryResource`) powered by L0 narrow-field `Fields` projection (`ResolveViewTypeRequiredFields`) and `ChartSeriesEngine` (bar, line, area, pie/donut, scatter, and dual-axis combo charts, plus Cards and Table modes).
