# ViewingQueryHelpers Functional Requirements

## Purpose
Provide reusable pure TypeScript helpers for User View and EntityDataGrid components without React lifecycle overhead or DOM element wrappers.

## Capabilities
- Normalize display modes (`'grid' | 'cards' | 'kanban' | 'pivot'`) safely.
- Resolve effective entity names between explicit props and loaded view metadata.
- Build structured view execution request descriptors and compute pagination windows.
- Extract visible ordered column names from saved view `GridState` metadata.
