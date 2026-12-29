---
"@memberjunction/core": minor
"@memberjunction/diagram-core": minor
"@memberjunction/artifacts-core": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/ng-artifacts": minor
"@memberjunction/integration-test-suite": minor
---

Implement leaf `RoomKind` (`'text' | 'deck' | 'workbook' | 'workflow' | 'diagram'`) across `ArtifactCollaborationServer` and browser collaboration sessions, add the keyed `Y.Map` Diagram CRDT codec and selective undo/repair lifecycle in `@memberjunction/artifacts-core`, add Diagram server persistence validation and extract rules, and expose `ReviewArtifactSuggestion` and visual review authorization in `DocumentCollaborationResolver`.
