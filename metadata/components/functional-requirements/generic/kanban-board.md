# KanbanBoard Functional Requirements

## Purpose
Visualize pipeline and workflow entity records grouped into status or stage columns.

## Features
- Auto-discovers groupable fields via `utilities.views.ResolveKanbanFields` when `groupByField` is omitted.
- Preserves EntityFieldValues sequence and supports WIP limit alerts.
- Enforces field-level security by displaying a non-crashing notice when the grouping field is read-denied.
