# MJ Sequence Diagram Spec (`kind: "sequence"`)

Use a **sequence** diagram when three or more parties hand work back and forth over time.

## Required Fields
- `kind`: `"sequence"`
- `title`: Sequence title
- `participants`: `[{ "id": "author", "label": "Author", "sublabel": "member" }, ...]`
- `phases` (optional): `[{ "id": "submit", "label": "Submit", "fromMessage": 0, "toMessage": 2 }]`
- `messages` (or `edges`): `[{ "from": "author", "to": "portal", "label": "submit abstract by Mar 15", "role": "emphasis" | "default" | "return" | "conditional" }]`
- `cards` (optional): Summary rule cards
{{ limitsLine }}