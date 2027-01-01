---
"@memberjunction/core": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-app": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/ng-mj-livekit-room": minor
"@memberjunction/ng-projects": minor
"@memberjunction/projects-core": minor
"@memberjunction/search-engine": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Implement the Cross-App Projects platform rollout across SQL Server 2022 and PostgreSQL 16, core engines, AI skills/actions, scoped search, Inbox triage, reusable L0-L3 UI primitives, and Explorer app integrations:

- **Schema, Dual-DB Parity & Metadata:** Add `Project.Instructions`, `ProjectLinkType` (`Member`, `Deliverable`, `Reference`, `Source`, `Output`), polymorphic `ProjectRecordLink` join table, `AIAgentUserPolicy.ProjectScopeMode` (`All` | `Include` | `Exclude`), and `AIAgentUserPolicyProject` join table with full SQL Server + PostgreSQL 16 migrations, native RLS filters, entity permissions, polymorphic FK metadata, and `MJ: Resource Types` `"Projects"` display name.
- **Core Engine, AI Actions & Scoped Enforcement:** Add `ProjectHubEngine` (direct FK auto-discovery + polymorphic `ProjectRecordLink` aggregation + automatic `MJ: Applications` grouping + `MJ: Resource Permissions` & `AIAgentUserPolicy` scoping), server entity guards, the `Projects` AI skill & 6 core project actions (attached to Chief of Staff and discoverable by Sage), `SearchEngine` project & policy scoping, and Unified Inbox deterministic/AI/1-click project linking.
- **L0-L3 UI & Explorer App Integrations:** Add `@memberjunction/projects-core` (L0/L1), `@memberjunction/ng-projects` (L3A `<mj-project-pill>` with hover card, `<mj-project-card>`, `<mj-project-item-card>` with `@RegisterClass(BaseProjectItemCard, '<EntityName>')` plugin seam, `<mj-link-to-project-dialog>`, `<mj-project-hub-view>`), `MJProjectFormComponentExtended` (`MJ: Projects` full-width left-nav custom form with Open App Form Contributions support), and integrations across Library (hierarchical breadcrumb, `Pinned Projects`, inline filter), Data Explorer (`MJ: User Views` and `MJ: Queries`), Unified Inbox, Meetings/Notetaker, and My Agents (`MJ: AI Agent User Policies` Project Access).
