---
"@memberjunction/global": minor
"@memberjunction/core": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/video-studio": minor
"@memberjunction/ng-media-player": minor
"@memberjunction/ng-artifacts": minor
"@memberjunction/ng-conversations": minor
---

Fix Video Studio live production storage, sharing, and playback bugs (Phase 0):

- Authorize the calling user fail-closed (Read + Write storage account access, target `MJ: Artifacts` `CanEdit` or `CanCreate`, and awaited/ownership-verified `MJ: AI Agent Runs` ownership; rejecting ambiguous multi-account provider resolution) before uploading >2 MiB Video Studio media via the governed system actor so non-admin `UI`-role users persist media to MJ Storage without hitting the 2 MiB inline ceiling.
- Compensate newly created links, `MJ: Files` rows, and storage objects on post-upload link failure, propagate storage/publication failures end-to-end (including `ProduceVideoAction` `ARTIFACT_SAVE_FAILED`), and reserve `undefined` strictly for verified zero-account installations.
- Reconcile `MJ: File Entity Record Links` to `MJ: Artifacts` atomically with `TransactionGroup` enlistment, per-artifact serialization, concurrent duplicate-insert idempotency, managed-link provenance (`Configuration.managedVideoFileIds`), and historical `Review.Rounds` contact sheet coverage — plus `RepairVideoProductionArtifactFileLinks` for existing productions and a dual-dialect (`UI: Accessible Files`) RLS branch so collection-shared recipients gain equivalent media access.
- Surface explicit loading, captured-data (across all versions), and unavailable-fallback warnings in `ArtifactShareModalComponent` (with provider propagation and unsupported guest-link notice) and place the Data-tab sharing notice before captured values.
- Wire `captions.vtt` through `MJStorageMediaPlayerComponent` / `MJMediaPlayerComponent` (`<track kind="captions">`, `text/vtt` inline disposition on `/media`, reactive caption metadata updates, stale-ID clearing, and expiry/load-error refresh) and render verified Video Production poster thumbnails in Library cards with principal/provider-scoped expiry caching, bounded concurrency, and image-error fallback.
