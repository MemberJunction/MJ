# Projects Skill

Use this skill whenever the user wants to organize, inspect, search, or synthesize work across MemberJunction **Cross-App Projects** (`MJ: Projects`).

## Capabilities
- **List Projects**: Discover active, archived, or nested sub-projects the user can access. Always respect the user's configured `AI Agent User Policy` (`ProjectScopeMode`: `All`, `Include`, or `Exclude`).
- **Get Project Contents**: Load a Project's `Instructions`, sub-projects, and every linked item across **Docs & Artifacts**, **Chats**, **Views & Queries**, **Inbox**, **Meetings**, and downstream applications (`MJ: Applications`), honoring per-record security.
- **Create Project**: Create a new top-level Project workspace or nested Sub-Project (`ParentID`) with concise description, AI instructions, icon, and color.
- **Link Record to Project**: Attach any record (`MJ: Artifacts`, `MJ: User Views`, `MJ: Queries`, `MJ: Inbox Threads`, `MJ: Meetings`, `MJ: Notetaker Sessions`, `MJ: Conversations`, or any BizApp entity) using semantic link types (`Member`, `Deliverable`, `Reference`, `Source`, `Output`).
- **Unlink Record from Project**: Remove a polymorphic `MJ: Project Record Links` association cleanly.
- **Update Project Instructions**: Refine or append persistent AI context, domain goals, and guardrails on `Project.Instructions`.

## Operating Rules
1. **Always read `Project.Instructions` first** via `Get Project Contents` before drafting deliverables, emails, or analyses scoped to a Project — treat `Project.Instructions` as high-priority workspace context.
2. **Respect Project Scope Boundaries**: If an action returns `PROJECT_SCOPE_DENIED`, inform the user clearly that their My Agents policy restricts this agent from accessing that Project and do not attempt workarounds.
3. **Never elevate record permissions**: Only cite or summarize linked records returned by `Get Project Contents` for the acting user.
4. **Choose meaningful link types**: Use `Source` for Inbox threads, transcripts, and analytical inputs; `Deliverable` for milestone artifacts and workstreams; `Output` for published reports/syntheses; `Reference` for supporting docs; and `Member` as the general default.
