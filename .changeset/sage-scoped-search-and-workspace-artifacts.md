---
"@memberjunction/core-actions": patch
"@memberjunction/ai-agents": patch
---

Fix `List Workspace Artifacts` (`__ListWorkspaceArtifacts`) circular `Socket` JSON serialization failure and enable `Sage` scoped search access (`SearchScopeAccess: "All"`):

- **`@memberjunction/ai-agents`**: Stop attaching live `MJArtifactTypeEntity` (`BaseEntity`) instances (`typeEntity`) to `WorkspaceArtifactListItem` DTOs returned by `GovernedArtifactService.ListWorkspaceArtifacts()`, preventing live database provider / `Socket` handles from leaking into serializable list outputs.
- **`@memberjunction/core-actions`**: Project `ListWorkspaceArtifactsAction` (`__ListWorkspaceArtifacts`) output items into plain JSON-safe DTOs before writing the `Artifacts` output parameter and serializing the action `Message`, preventing circular structure `JSON.stringify` crashes.
- **Metadata (`metadata/agents/.sage-agent.json`)**: Set `SearchScopeAccess: "All"` on `Sage` (matching `Chief of Staff`) so `Sage` can invoke `Scoped Search` while preserving per-user RLS/FLS, scope permissions, and active skill boundaries.
