---
"@memberjunction/testing-engine": patch
"@memberjunction/testing-integration": patch
"@memberjunction/cli": patch
---

Enforce strict non-nil RFC-4122 primary-key UUID validation and duplicate detection (within and across composed layers) in `WorldManifest`, audit all 26 Core MJ world module descriptors with `RequiresDeterministicUuids: true` and UUID compliance findings, upgrade `mj test estate-certify` with automatic `mj-app.json` object-map DAG discovery and true topological-level parallel execution (`--concurrency`, strict level barriers forwarding composed upstream manifests, and `Levels` emitted in plans/receipts), and document `CK_Test_Status` retirement (`Status: "Disabled"` with `Configuration.deprecatedReason` and optional `Configuration.supersededBy`).
