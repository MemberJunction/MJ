---
"@memberjunction/core": minor
"@memberjunction/record-digests-core": minor
"@memberjunction/ng-record-digests": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-bootstrap": minor
---

Retire the standalone `Record Digests` application and place each of its three surfaces in its native MJExplorer home:

- **Retirement Migration & Metadata**: Remove `metadata/applications/.record-digests-application.json` and ship an idempotent SQL Server + PostgreSQL retirement migration deleting the legacy `Application` row (`9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10`) and child rows in strict FK order while preserving all Record Digest tables, prompts, and Remote Operations.
- **Entity Record Forms (`@memberjunction/ng-core-entity-forms`)**: Register `RecordDigestsToolbarAction` (`Key: 'digests'`, `EntityScope: '*'`, `Order: 68`, `Pinnable: true`, unpinned by default with zero network queries when unpinned or on entities with no configured digest types), decoupled `RecordDigestDrawerService` slide-in drawer supporting dossier viewing/diffing/refreshing and on-demand generation (`RecordDigest.GetOrBuild` + `GetStatus` polling + `Cancel`), and self-hiding wildcard `RecordDigestFormPanel` (`0 DOM` unless active `Ready` digests exist).
- **Knowledge Hub → `Digests` (`@memberjunction/ng-dashboards`)**: Add the `Digests` tab (`RecordDigestStudioResource`) right after `Feature Pipelines` with multi-type switching, new-type creation, H15 optimistic Revision CAS policy saving, and a `View Batch Runs` cross-link into Admin.
- **Admin → `System & Dev` → `Record Processes` (`@memberjunction/ng-dashboards`)**: Mount the generic `RecordProcessesQueueResource` next to `Execution Limits` with a `WorkType` selector covering all 8 `MJ: Record Processes` work types, live `MJ: Process Schedule States` histogram hydration, and `?workType=`/`?processId=` deep-link round-trips.
- **Docs & Regression**: Add `guides/RECORD_DIGESTS_GUIDE.md` (indexed in `guides/README.md`) and update regression test `T202` to verify all three native homes and retirement of the standalone app.
