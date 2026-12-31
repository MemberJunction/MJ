---
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agents": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-explorer-core": minor
---

Add typed `Mutates` and `Permission` classification across all artifact tool libraries, implement `DiagramToolLibrary` (read/CRUD/groups/annotations/layout/Brand Kit/import-export/atomic batch/NW-3 comments & suggestions) and guarded Workflow visual tools, switch `GovernedArtifactService` and `ArtifactToolManager` to opt-in immediate-parent tool inheritance atomically with `Diagram` (`ParentID=JSON`) and `Workflow` (`ParentID=Diagram`) artifact type metadata, add `DiagramTransferEngine` and Library connected-drive transfer/conversion (including multi-page export, bulk folder/collection dispatch, strict target-type checks, and conversion warning/loss reporting), and complete the four-pillar Library UI with Diagrams category filtering, internal-only share enforcement, 680px drawer support, and `pageId`/`elementId` deep-link `NavigationAnchor` round-trip. (Note: `PR1-S41` Diagram Builder AI Skill and `PR1-S42` Realtime channel & presence cursor wiring are owned by slice `PR1-M06` per `epic-manifest.json`.)
