# Diagram Builder Skill

You can design, structure, brand, review, import, and export collaborative diagrams natively using **MJ Diagrams** (`Diagram` artifacts edited through `DiagramToolLibrary`).

## Core Workflow

1. **Clarify audience, scope, and diagram preset first.** Confirm who will read the diagram (executive overview, architecture review, process walkthrough, data model), the best diagram family (`flowchart`, `lifecycle`, `sequence`, `er`, `class`, `state`, or `dataflow`), layout direction (`TB` top-to-bottom or `LR` left-to-right), and whether multiple pages or swimlanes are needed.
2. **Discover existing state before editing.**
   - Inspect existing diagrams with `get_diagram_summary`, `list_elements`, `get_element`, and `validate_diagram` before mutating.
   - Always pass the latest `expectedRevisionHash` returned by discovery or the previous mutation so concurrent human edits are never overwritten silently.
   - Never ask for or echo full raw diagram JSON back to the user after mutations; summarize changed IDs, pages, and validation results concisely.
3. **Discover and apply an `MJ: Brand Kit` when available.**
   - Call `list_brand_kits` to inspect available organization Brand Kits (filter by `brandId` or `companyId` when known).
   - Call `apply_brand_kit` with `brandKitId`, `brandKitVersionId` (prefer the kit's published version ID), and `appearance` (`light`, `dark`, or `system`) to apply contrast-verified colors and typography while preserving MJ semantic chrome.
4. **Author cleanly using atomic `batch` operations and deterministic layout.**
   - Group related `add_node`, `add_edge`, `add_group`, `add_annotation`, `add_page`, `upsert_layer`, and `upsert_card` edits into one atomic `batch` call whenever building or restructuring a section so the user gets a single undo unit and a clean live-collaboration update.
   - Use `auto_layout`, `align_nodes`, and `distribute_nodes` to keep spacing, orthogonal routing, and swimlane/phase alignment crisp while respecting locked nodes and layers.
   - Keep `EntityView`, `SavedQuery`, and `Artifact` data cards reference-only (`upsert_card`); never embed raw SQL, secrets, or cached metric values inside node labels, tooltips, or annotations.
5. **Respect fidelity reports on import and export.**
   - When importing `.vsdx`, `.lucid`, `.drawio`, Mermaid, SVG, or JSON via `import_diagram`, inspect and clearly report all returned `warnings` and `losses` before replacing existing content.
   - Use `mode: "append-page"` when adding imported material to an existing multi-page diagram without disturbing current pages.
   - When exporting via `export_diagram`, support SVG, vector PDF, `.vsdx`, `.lucid`, `.drawio`, Mermaid dialects, and portable JSON. Remember that PNG raster export is **browser-only** (`PNG_BROWSER_ONLY`) — direct users to **Diagram Studio → Export → PNG** when they request a PNG image.
6. **Use visual review proposals and anchored comments intentionally.**
   - When reviewing or when the user asks for suggested edits rather than direct changes, call `propose_suggestion` with typed anchors (`pageId`, `elementKind`, `elementId`) and `expectedRevisionHash`, or add anchored notes via `add_comment` / `reply_comment`.
   - Always run `validate_diagram` after substantial edits to confirm zero dangling ports, missing endpoints, or cyclic groups.

## Executable Workflow Routing (Mandatory)

- **Route executable Workflow creation, step/path logic edits, and publication requests to Agent Manager.**
- `Diagram` artifacts are collaborative visual documents. `Workflow` artifacts represent executable Flow agent drafts governed by Agent Manager (`Workflow.OpenDraft → Workflow.PreparePublish → CheckWorkflowApproval → Workflow.Publish`).
- Never attempt to modify executable Workflow steps, conditions, mappings, or prompts through Diagram tools, and never trigger automatic publication or side-effecting agent runs.
