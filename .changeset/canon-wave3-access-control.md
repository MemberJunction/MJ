---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/search-engine": minor
"@memberjunction/core-actions": minor
"@memberjunction/integration-test-suite": minor
---

Canon Wave 3 access control: unified `ResolveVisibility` resolver in `@memberjunction/core` shared by SearchEngine and GraphEngine, batched non-blocking `Visibility Evaluation` audit logging, per-graph `Read`/`Use`/`Approve`/`None` enforcement across RLS filters, `GraphEngine`, `MJGraphEntityServer` (atomic creator `Approve` grant), `MJGraphPermissionEntityServer`, `MJGraphConceptEntityServer`, `MJGraphEdgeEntityServer`, `MJGraphLinkEntityServer`, `GraphRecordChangesReadSecurityHook` + `DatabaseProviderBase.GetRecordChanges`, server-side `GraphConceptReadSecurityHook` (D7/D31/D43), and live dual-DB integration suite `IT211`.
