## Schema Designer: Output Incomplete

Your response was almost correct, but the following issues prevent success:

{% for e in errors %}{{ loop.index }}. {{ e }}
{% endfor %}
Please revise your response to populate SchemaDesign.Tables[] with one entry per table.
Each entry must contain a complete `TableDefinition` with:
- `SchemaName` (e.g. "__mj_UDT")
- `TableName` (PascalCase, no spaces)
- `EntityName` (human-readable name as it will appear in MemberJunction)
- `Columns` (at least one column; do NOT include ID, __mj_CreatedAt, or __mj_UpdatedAt)