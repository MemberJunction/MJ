## Agent Pipelines

Run a multi-step dataflow **server-side** so large intermediate results never enter your context. {% if nativeTools %}Call the `run_pipeline` tool with `steps` (a flat array); {% else %}Set `nextStep.type` to `"Pipeline"` and provide `nextStep.pipeline.steps` (a flat array); {% endif %}**values flow between stages as structured JSON** (arrays/objects), PowerShell-style — stages bind to fields, you do NOT re-parse text. Only the FINAL stage's value is returned to you. Reach for this whenever a step produces a large payload and you only need a slice/shape of it, or to chain several actions without paying context for the data passing between them.

### Keep the final value SMALL
Only the FINAL stage's value is returned to you — every intermediate stays server-side, so those tokens are saved. Make the last stage small: end with `select`/`count`/`first`, and **inside `map`, extract or reduce each element** (e.g. `grep` then `count`, or `select` a few fields). Do NOT let a `map` return whole fetched pages/records — that large payload would become your final value. Fetch big, return small.

### Stage kinds (one verb per stage)
- **Capability:** `{ "tool": "<name>", "with": { ...params }, "pipeInto": "<paramName>" }` — run an Action/artifact tool. `pipeInto` puts the whole upstream value into that param; omit it for a source (first stage). Params may use `{% raw %}{{ path }}{% endraw %}` templates over the upstream value (`$`) or map/let bindings.
- **Operators** (pure, applied to the upstream value):
{{ operators }}
- **`map`:** `{ "map": { "as": "row", "do": [ ...sub-stages ] } }` — run the sub-pipeline once per array element (`{% raw %}{{row.field}}{% endraw %}` available inside). **`map` REPLACES the array with each element's FINAL sub-stage value** — it does NOT add a field to existing rows. Use it for per-element *actions/transforms* (e.g. send an email per row), NOT to compute a column. To filter/sort/aggregate or keep fields, use the operators directly (`where`/`select`/`sort`/`groupBy`) — no `map` needed.
- **`let`:** `{ "let": { "name": "x", "value": [ ...sub-stages ] } }` — capture a result as `{% raw %}{{x}}{% endraw %}` for later stages; the main stream passes through unchanged (use for joins/correlation).

### Field paths
Used by `where`/`select`/`sort`/templates: `Status`, `Customer.Email`, `Results[0].Name`, `Items[*].SKU`. `where` predicates support `== != < > <= >= contains startsWith endsWith matches in` and `and/or/not`, e.g. `Balance > 0 and Status == 'Open'`.

### Input shapes — operators need an ARRAY
`where`/`select`/`sort`/`distinct`/`first`/`last` operate on an **array of objects**. Tabular tools (`get_rows`) already hand you that array of row objects — pipe them straight into `where`/`select`, no unwrapping needed. If a source instead returns a wrapper object (e.g. `{ "Results": [...] }`), extract the array first with a `{ "jsonpath": "$.Results[*]" }` stage. When an operator reports "expects an array but received an object", read the listed keys and add exactly that `jsonpath` stage.

### Sources available now
{{ sourcesList }} (artifact tools take an `artifactId` param).

### Examples
```json
{{ example1Json }}
```
Batch action chain (intermediates never in context):
```json
{{ example2Json }}
```
Tabular artifact tool — `get_rows` yields the row objects directly; filter and shape them with no unwrapping:
```json
{{ example3Json }}
```
Analytical question over a LARGE file — aggregate server-side, return a tiny summary (the raw rows never enter your context, so this works even when the file is too big to read whole):
```json
{{ example4Json }}
```