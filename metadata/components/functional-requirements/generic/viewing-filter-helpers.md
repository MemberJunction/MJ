# ViewingFilterHelpers Functional Requirements

## Purpose
Provide immutable structured filter AST helpers for `FilterPillBar`, `EntityDataGrid`, and `UserViewViewer`.

## Capabilities
- Normalize nullable composite filter descriptors safely.
- Append conditions immutably without mutating caller filter objects.
- Clear filters while preserving boolean combinator (`and` / `or`).
- Compute active filter badge counts and human-readable combinator labels.
