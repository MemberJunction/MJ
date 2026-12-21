# MJ Data Flow Diagram Spec (`kind: "dataflow"`)

Use a **dataflow** diagram when showing how data moves left-to-right across stages (from capture to verification, storage, and downstream use).

## Required Fields
- `kind`: `"dataflow"`
- `title`: Data flow title
- `stages` (or `lanes`): `[{ "id": "attend", "label": "Attend" }, { "id": "capture", "label": "Capture" }, ...]`
- `nodes`: `[{ "id": "scan", "lane": "attend", "kind": "task" | "database" | "decision" | "external", "label": "Badge scan", "sublabel": "session door", "detail": "..." }]`
- `flows` (or `edges`): `[{ "from": "scan", "to": "log", "label": "scan in and out", "data": "badge ID", "role": "default" | "emphasis" | "error" }]`
{{ limitsLine }}