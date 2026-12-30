---
"@memberjunction/core": minor
"@memberjunction/ng-react": minor
"@memberjunction/react-linter": minor
---

Restore the `EntityDataGrid` generic component to pure JavaScript (from `742bc7f0ef`, keeping its built-in `ExportableData` export support while remaining compatible with MJ 6.2 runtimes), remove the seven `Generic/Viewing` TSX/TS generic components (`UserViewViewer`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `FilterPillBar`, `ViewingFilterHelpers`, `ViewingQueryHelpers`) and their dependency rows via paired SQL Server and PostgreSQL migrations, and update the Form Builder Designer and Sage Form Builder prompts to reference host-injected `props.displays` directly.
