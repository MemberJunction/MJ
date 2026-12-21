# MJ Workflow Diagram Spec (`kind: "workflow"`)

Use a **workflow** diagram when explaining a process with steps owned by different actors (swimlanes) and branch or exception paths.

## Required Fields
- `kind`: `"workflow"`
- `title`: Question or process title
- `lanes`: `[{ "id": "member", "label": "Member" }, { "id": "staff", "label": "Staff" }, { "id": "exceptions", "label": "Exceptions", "role": "exceptions" }]`
- `nodes`: `[{ "id": "submit", "lane": "member", "kind": "start" | "task" | "decision" | "end" | "error", "label": "Short title", "sublabel": "2-4 word context", "detail": "1-2 sentence explanation for the side panel" }]`
- `edges`: `[{ "from": "submit", "to": "review", "label": "optional condition", "role": "default" | "branch" | "error" }]`
- `mainPath`: Ordered array of node IDs along the happy path (e.g. `["log", "submit", "review", "issue"]`)
- `cards` (optional): `[{ "id": "deadline", "title": "Rule title", "body": "Rule explanation", "nodes": ["submit"] }]`
{{ limitsLine }}