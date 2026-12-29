---
"@memberjunction/codegen-lib": patch
---

Add per-schema `newEntityDefaults.PermissionDefaultsBySchema` overrides so app schemas can declare their own default role permissions (such as `UI` create/update access) for newly registered entities while keeping the global `UI` role read-only for core/system and unconfigured schemas. Apply the same schema resolution across table-backed, virtual, and materialized query entity permission helpers (preserving per-table `AutoAddPermissions: false` opt-outs and read-only materialized query grants), and document the configuration in `packages/CodeGenLib/README.md`.
