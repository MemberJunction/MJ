---
"@memberjunction/feature-pipelines": patch
---

Refactor `DataFeatureSpec` validation, constraint resolution, and prompt constraint-block rendering into focused pure helpers while preserving all public exports and diagnostic parity (also reporting non-string `Target.RootTagID` values as structured validation errors instead of throwing), and add comprehensive parity unit tests.
