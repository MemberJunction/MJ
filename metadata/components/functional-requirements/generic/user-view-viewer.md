# UserViewViewer Functional Requirements

## Purpose
Embed saved `MJ: User Views` inside dashboards, interactive reports, and agent outputs with native view switching, filter pills, and multi-projection rendering.

## Capabilities
- Loads declared saved views via `utilities.views.GetView` and `utilities.views.ListViewsForEntity`.
- Allows switching between `grid`, `cards`, `kanban`, and `pivot` modes (persisted via `savedUserSettings`).
- Displays active saved-view filter pills and invokes `callbacks.OpenUserView` to jump into Explorer.
