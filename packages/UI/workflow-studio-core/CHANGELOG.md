# @memberjunction/workflow-studio-core

## 6.3.0-edge.8

### Minor Changes

- d0ba4d4: Add a shared Workflow Studio for Chat artifacts and the Workflows app. Edit a versioned draft with Agent Manager, test steps with sample data or budgeted AI calls, and review changes before publishing. The agent form shows the published workflow and opens the same draft for edits.

  Add the Workflow artifact type, an instantiable Flow template, unique draft linkage, protected publication receipts and transactional publication with permission and drift checks. Rebase drafts onto live changes with explicit conflict resolution, reconcile concurrent edits and limit AI preview spending. Preserve workflow settings during conversion, improve Agent Manager diagnostics and connected account guidance, and publish its evaluation rubric and seven scenarios.

  Allow workflow editors to repair unavailable bindings and publish scheduled and on-demand workflows. Mark record-change triggers as preview only and block their publication until events can run as the workflow owner. Restrict event writes to the caller’s permissions and accept only validated change predicates. Keep cloned prompts shared, skip duplicate workflow versions when only key order changes, and block template extensions during preview pricing and execution.

  Upgrade the Workflows app with a resizable/collapsible Folders and `MJ: AI Agent Categories` sidebar (moving starter workflows into Create Workflow), inline Workflow/Trigger/Date/Status filters on the Runs tab with authentic server-provenance trigger badges, obstacle-avoiding Visio-style orthogonal connectors (`Orthogonal` / `Curved` toolbar toggle, default `Orthogonal`) with label-aware auto-spacing, a resizable right-docked in-memory `Test Run` panel with a compact disclosure pill, and a Clean Flow View default for embedded Workflow Artifacts in MJ Chat — persisting all layout, filter, and viewing preferences per user via `UserInfoEngine`.
