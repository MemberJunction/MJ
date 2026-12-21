# MJ Lifecycle Diagram Spec (`kind: "lifecycle"`)

Use a **lifecycle** diagram when explaining status transitions (e.g. active, renewal due, grace period, lapsed, reinstated).

## Required Fields
- `kind`: `"lifecycle"`
- `title`: Lifecycle title
- `lanes` (or `groups`): `[{ "id": "main", "label": "Membership" }, { "id": "waiting", "label": "Grace period", "role": "waiting" }, { "id": "terminal", "label": "After lapsing", "role": "terminal" }]`
- `nodes` (or `states`): `[{ "id": "active", "lane": "main", "kind": "start" | "state" | "waiting" | "success" | "error", "label": "Active", "sublabel": "dues paid", "step": "01", "detail": "..." }]`
- `edges` (or `transitions`): `[{ "from": "active", "to": "due", "label": "Nov 1", "role": "default" | "error" }]`
- `mainPath`: Ordered array of state IDs on the normal renewal path
{{ limitsLine }}