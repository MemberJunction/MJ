---
"@memberjunction/core": minor
"@memberjunction/interactive-component-types": minor
"@memberjunction/react-runtime": minor
"@memberjunction/react-linter": minor
"@memberjunction/ng-react": minor
---

Add pure-TypeScript utility parts (`language: "ts"`, `type: "utility"`) across ComponentSpec types, React runtime compiler, and React linter declaration generator; expose host `utilities.views` and `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host-side `GetDeniedReadFields` FLS scrubbing in the sandbox bridge; upgrade `EntityDataGrid` to TSX and add reusable viewing components (`UserViewViewer`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`).
