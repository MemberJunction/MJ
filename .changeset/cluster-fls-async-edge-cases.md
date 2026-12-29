---
"@memberjunction/ng-clustering": patch
---

Revalidate field-level security (FLS) context across async `EnsureLoaded()` and `RunAIPrompt()` awaits in `ClusterViewRendererComponent` and strip any legacy `cachedLabels` from outgoing `configChanged` emissions on FLS-protected entities.
