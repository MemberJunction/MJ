# FilterPillBar Functional Requirements

## Purpose
Render structured User View and interactive grid filter predicates as accessible, removable pills.

## Features
- Translates field filters, groups, related-entity quantifiers, and list membership predicates via `utilities.views.BuildFilterPills`.
- Emits updated filter AST on single-pill removal (`filterChanged`, `pillRemoved`) and batch clear (`clearAll`).
- Supports `readOnly` display mode for summary banners.
