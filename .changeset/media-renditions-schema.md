---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/video-studio": minor
---

Add `MJ: Artifact Renditions` schema (`__mj.ArtifactRendition`) with deterministic SQL Server and PostgreSQL migrations, generated entity/GraphQL/form artifacts, and `Conversation.AnchorType` support for `ImageRegion` and `TimelineRange`. Introduce the unified `Media` parent artifact type hierarchy (`Image Production`, `Audio Production`, and re-parented `Video Production`), entity permissions and dual-platform RLS coverage (including `MJ: Artifact Renditions` inline targets and `ArtifactRendition.FileID` access in `UI: Accessible Files`), the Restricted-Data Entitlement Guard with strict `DataPolicyJSON` schema validation on `MJArtifactPermissionEntityServer`, bounded 16 MiB HTTP Range chunking (including suffix/multi-range handling) and 60s cached + mid-stream TTL permission re-checks on `GET /media/:fileId`, and file-read-verified `LinkStoredFileToEntityRecord` + trusted system-user uploads in `@memberjunction/video-studio`.
