---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add the reusable `Data Views & Visualizations` `MJ: AI Skills` entry covering all 13 built-in View Types, User View vs. Saved Query selection, and canonical camelCase `DisplayState` (`IDisplayConfiguration`), wired to `Query Builder` via `metadata/ai-agent-skills/`. Add `Search User Views` and symmetric Saved Query core actions (`Create Saved Query`, `Update Saved Query`, `Get Query Display Schema`) with strict `ContextUser`, permission, and FLS enforcement, harden `Search Query Catalog` with `UserCanRun` and FLS checks, and expand `user-view-validation` FLS field screening to cover `Gantt`, `Graph`, and `Hierarchy`.
