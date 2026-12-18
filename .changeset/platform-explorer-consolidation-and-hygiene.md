---
"@memberjunction/ng-ai-test-harness": minor
"@memberjunction/ng-archive-manager": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-explorer-settings": minor
"@memberjunction/ng-file-storage": minor
"@memberjunction/ng-record-process-studio": minor
"@memberjunction/ng-shared": minor
---

Consolidate Explorer applications and standardize state persistence, deep-linking, layering, and design tokens:
- Eliminate runtime browser storage across Explorer and Generic UI packages via `UserInfoEngine.Instance` settings and `BroadcastChannel`-backed cross-tab notification sync, adding typed persistent preferences and `<mj-split-pane>` support plus query-parameter deep-linking across built-in applications.
- Enforce `RunView.FromMetadataProvider(...)` isolation in Explorer resources, relocate `FileBrowserResource` to `@memberjunction/ng-explorer-core`, relocate `RubricDriftResourceComponent` and `Communication/compliance/`, wire `SetAgentContext`/`SetAgentClientTools` on `UserViewResource`, Meet, Library/File Browser, Feedback, Credentials, Version History, and Rubrics resources, and align hotspot templates/styles with `mjButton` and `--mj-*` tokens.
- Declaratively consolidate stock Explorer applications in `metadata/applications/` (folding `Agent Feedback` into `AI`, `File Browser` into `Library`, `Realtime Recordings` into `Notetaker`, `Login Studio` and `Theme Studio` into `Appearance Studio`, `Permissions` and `Credentials` into `Admin`, and relocating `Field Notes (Sample)` to `metadata-optional/mobile-app-sample/`) with full URL, Home pin, and saved-tab redirect compatibility via `MOVED_NAV_ITEMS`.
