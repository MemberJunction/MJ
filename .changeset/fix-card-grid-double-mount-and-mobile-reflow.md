---
"@memberjunction/ng-dashboard-viewer": patch
---

Prevent concurrent `ComponentPartComponent.loadContent()` calls from double-mounting compiled widgets in Card Grid cards, and collapse Card Grid placements to a single full-width column on narrow mobile viewports (`<= 768px`).
