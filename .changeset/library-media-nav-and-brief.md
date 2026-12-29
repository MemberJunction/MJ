---
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-dashboards": patch
---

Wire cross-app `navigationRequest` bubbling from Library artifact viewer panels through `LibraryResource` to `NavigationService` (fixing "Open in Video Studio" and standalone artifact navigation), add editable Creative Brief / Production defaults to the Library creation dialog and inline `<mj-media-studio>` workspace with a direct "Produce / Iterate in Video Studio" handoff, and harden Video Studio `production` / `produce` query-param round-tripping for cached tabs and Library-created productions.
