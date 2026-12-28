---
"@memberjunction/code-gen-lib": minor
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

Add `MJ: Artifact Renditions` schema (`__mj.ArtifactRendition`) with deterministic SQL Server and PostgreSQL migrations, generated entity/GraphQL/form artifacts, and `Conversation.AnchorType` support for `ImageRegion` and `TimelineRange`. Introduce the unified `Media` parent artifact type hierarchy (`Image Production`, `Audio Production`, and re-parented `Video Production`), entity permissions and dual-platform RLS coverage (`UI: Accessible Artifact Renditions` generated from the canonical artifact access spec with full collection, containment, and delegate parity alongside `UI: Accessible Files` support), the FileID- and sidecar-aware Restricted-Data Entitlement Guard with strict `DataPolicyJSON` unknown-key and metadata field validation across `MJArtifactRenditionEntityServer`, `MJArtifactVersionEntityServer`, `MJFileEntityRecordLinkEntityServer`, `MJArtifactPermissionEntityServer`, `MJCollectionArtifactEntityServer`, `MJCollectionPermissionEntityServer`, `MJCollectionEntityServer`, `MJArtifactEntityServer`, `MJConversationDetailAttachmentEntityServer`, `MJConversationEntityServer`, `MJAIAgentRunMediaEntityServer`, and `CreateGuestShareLinkServerOperation`, bounded 16 MiB HTTP Range chunking and 60s cached + mid-stream TTL permission re-checks preserving signed per-session roles/scope on `GET /media/:fileId`, and file-read- and restricted-file-verified `LinkStoredFileToEntityRecord` + trusted system-user uploads in `@memberjunction/video-studio`.
