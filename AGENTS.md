# GENERAL RULE
Don't say "You're absolutely right" each time I correct you. Mix it up, that's so boring!

# MemberJunction Development Guide

<!-- Deliberately small (~220 lines, <20 KB — safely below Antigravity's 24 KB per-rule truncation cap).
     Detailed guidance lives in path-scoped rules (.claude/rules/), nested CLAUDE.md files, guides/,
     and skills (.agents/skills.json -> .claude/skills/). `npm run check:claude-md` enforces the budget,
     routing-table parity with CLAUDE.md, and link health. -->

Everything below is either **unrecoverable if violated** or **true on every task regardless of what
you're touching**. Everything else loads on demand — see
[Where the rest of the guidance lives](#where-the-rest-of-the-guidance-lives).

---

## 🚨 CRITICAL RULES — VIOLATIONS ARE UNACCEPTABLE 🚨

### 1. SAFE COMMITS & PR WORKFLOW
- **PR & branch tasks**: When asked to create, fix, or update a PR/branch, commit and push your changes to that branch
- **Changeset required**: Every PR touching `packages/`, migrations, or `metadata/` needs a `.changeset/<slug>.md` ([rules](.claude/rules/changesets.md)); run `npm run check:changeset`
- **Shared checkouts**: When not asked for a PR or commit, ask before running `git commit`
- **Stage explicitly**: Use `git add <file>` for your task's files — **NEVER `git add -A`/`.`** or commit unrelated WIP
- **NEVER commit or push directly to `next` or `main`**

### 2. NO DESTRUCTIVE GIT OPERATIONS WITHOUT EXPLICIT APPROVAL
- **NEVER run `git checkout -- <file>` or `git restore <file>`** to discard changes without the user explicitly approving — even in bypass/auto-approve permission mode
- **NEVER run `git reset --hard`** without explicit approval
- These commands destroy uncommitted work (staged and unstaged) and cannot be undone
- If you need to undo YOUR changes to a file, use `git diff` to identify only your changes and reverse them with targeted edit calls — this preserves the user's other in-progress work
- **NEVER update title/description of merged PRs** without explicit approval each time
- Always ask before modifying any historical git data

### 3. FEATURE BRANCHES MUST TRACK SAME-NAMED REMOTE BRANCHES

**Why this matters**: if a feature branch tracks `origin/next` instead of `origin/<its-own-name>`, `git push` sends commits **directly to `next`**, bypassing PR review and potentially breaking the main branch for everyone.

```bash
# ✅ CORRECT — create branch and push with upstream tracking to the same-named remote
git checkout -b my-feature-branch
git push -u origin my-feature-branch

# ❌ WRONG — a branch created from next tracks origin/next by default. DANGEROUS.
git checkout next
git checkout -b my-feature-branch
```

**Before every push**, verify tracking:
```bash
git branch -vv
# * my-feature [origin/my-feature]  ✅ tracks same name
# * my-feature [origin/next]        ❌ tracks next — fix before pushing
```

Fix incorrect tracking with:
```bash
git branch --set-upstream-to=origin/my-feature-branch my-feature-branch
```

**This is a non-negotiable safety requirement.**

### 4. START WORK ON A FEATURE BRANCH
Before starting a new line of work, check the current branch. It must be (a) separate from the remote default branch and (b) named for the work being requested. If not, **ask first**, then cut and switch to one.

---

## ✅ Definition of Done

A change is not done until **both** test tiers pass. Report results — pass/fail/skip counts — to the user.

**Unit tests** — when you modify ANY package's source, run that package's tests:
```bash
cd packages/PackageName && pnpm test
```
If tests fail because of your change, **update them**. If they fail for other reasons, **fix them**. Never leave broken tests behind. Never assume tests still pass after changing signatures, names, return values, or behavior.

**Integration tests** — local integration testing **ALWAYS** requires running **BOTH** suites headless (PR CI runs only the `$0` deterministic gate; local dev/agent runs must also exercise live LLM calls with MJAPI up and `AI_VENDOR_API_KEY__*` extracted into `.env` + `packages/MJAPI/.env` via script without reading/printing secret values):
```bash
pnpm run test:integration    # = MJ_INTEGRATION_TEST=1 pnpm mj test suite "Integration Tests — Deterministic"
MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"
pnpm mj test run "IT30 - Conversation Compaction (assembly layer)"   # single bundle while iterating
```
Unit tests passing is **not sufficient** — the integration tier catches the seams between packages that unit tests mock away. Run it after migrations + CodeGen. Details, authoring rules, and the client-first transport doctrine: [`guides/INTEGRATION_TESTING_QUICKSTART.md`](guides/INTEGRATION_TESTING_QUICKSTART.md).

**Repo-wide gates**: `check:guards` (required) and `check:standards` (not required, so a red one merges and breaks `next`) must pass. Claude Code runs both via a hook in `.claude/settings.json`; all other agents must run both commands explicitly before pushing or opening a PR. Touched a `@RegisterClass` or merged `next`: build, `mj:manifest`, commit.

---

## Always-true facts

**Strong typing, always.** Never use `any`, `as any`, or `unknown`-as-a-shortcut — MJ has a proper type for everything; ask if you think you need one. Never use `.Get()`/`.Set()` as a substitute for generated entity properties. Derive entity value-list types via `SomeEntity['FieldName']`, never hand-copied string unions. Details: [`.claude/rules/typescript-style.md`](.claude/rules/typescript-style.md).

**Entity names carry the `MJ: ` prefix.** As of v5.0, all core entities are `MJ: AI Agents`, `MJ: AI Prompt Runs`, etc. An unprefixed name throws `Entity ... not found in metadata`. Verify names in `packages/MJCoreEntities/src/generated/entity_subclasses.ts`.

**The generated ORM is the schema's source of truth** — not migration SQL. Migrations are append-only history; the entity classes reflect the net result.

**CodeGen reads JSONType definitions from the database, not from `metadata/`.** Run `mj sync push` **before** `mj codegen`, or CodeGen regenerates from stale definitions and *silently deletes* properties from the generated types. Full ordering + why it's silent: [`migrations/CLAUDE.md`](migrations/CLAUDE.md).

**A CodeGen `EntityField` INSERT in a migration must never carry a literal `Sequence`** — use an apply-time `MAX(Sequence)+1` expression. A literal fails only on fresh installs (`UQ_EntityField_EntityID_Sequence`, misreported as an FK error), so a dev database never catches it. Gate + why: [`migrations/CLAUDE.md`](migrations/CLAUDE.md).

**One database per agent.** A git worktree isolates the filesystem, **not** the database — before `mj migrate` / `mj codegen` / `mj sync push`, confirm no other session is using your `DB_DATABASE`. Interleaved CodeGen runs corrupt metadata while both report success. Details: [`migrations/CLAUDE.md`](migrations/CLAUDE.md).

**Build commands** — this is a **pnpm** workspace (`packageManager` pins the version; lockfile `pnpm-lock.yaml`). Never run `npm install` here — it creates a `package-lock.json` the repo doesn't use and resolves a different tree:
```bash
pnpm run build            # all packages, from repo root
pnpm run watch            # watch mode
pnpm run start:api        # MJAPI — port 4000 by default, override with GRAPHQL_PORT
pnpm run start:explorer   # MJExplorer (port 4201)
cd packages/PackageName && pnpm run build   # single package — use this, NOT turbo from root
```
After making code changes, **always compile the affected package** and fix all TypeScript errors before proceeding.

**pnpm workspace**: add dependencies to the individual package's `package.json`, then run `pnpm install` **at the repository root**. Never run it inside a package directory. pnpm is strict: an undeclared import fails to resolve, so declare every one.

**Multi-repo dev (MJ + Open App repos)**: `mj dev workspace` builds a pnpm workspace over a parent folder of sibling clones — never hand-link repos (`pnpm link`, `node_modules` symlinks, copying another worktree's `dist/`) or install inside a member. A hand link duplicates `type-graphql` (MJAPI: `CannotDetermineGraphQLTypeError`) — undo it and reinstall at the workspace root; never patch `dist/`. Setup, daily loop, recovery: [`guides/DEV_WORKSPACE_QUICKSTART.md`](guides/DEV_WORKSPACE_QUICKSTART.md).

**Migration folder**: the `migrations/v*/` folder must match **the major version in the migration's own filename** — `V…__v6.1.x__Name.sql` belongs in `migrations/v6/`, a `v5.x` file in `migrations/v5/`. Read the folder off the name you chose, never off a number written here. A misfiled migration still runs but strands its PostgreSQL counterpart (paired per folder: `migrations/vN` ↔ `migrations-pg/vN`).

**PostgreSQL: a pull request that adds a migration MUST ship its PostgreSQL migration (`migrations-pg/vN/*.pg.sql`), produced and proven by the `pg-migrate-v2` skill** (deterministic `mj migrate convert --split --bake-codegen` conversion + fresh PostgreSQL apply & parity verification — never freehand translation or legacy `mj sql-convert`). Details: [`migrations/CLAUDE.md`](migrations/CLAUDE.md).

**MJAPI routes go through `ApiRoute()`** from `@memberjunction/server` — never `app.use('/x')` or a hand-built `${publicUrl}/x`. The API isn't always at `/`: `MJAPI_BASE_PATH`, `GRAPHQL_ROOT_PATH` and `MJAPI_PUBLIC_URL` are independent, so never derive one from another. CI-gated. Rules: [`packages/MJAPI/CLAUDE.md`](packages/MJAPI/CLAUDE.md).

**Record Changes**: MJ has built-in version control for all entities. Don't implement custom versioning.

**User preferences**: persist via `UserInfoEngine.Instance` (`MJ: User Settings`), never `localStorage`/`sessionStorage`. Details: [`.claude/rules/data-access.md`](.claude/rules/data-access.md).

**Polymorphic foreign keys**: every `EntityID` + `RecordID` pair must declare `EntityField.EntityIDFieldName` in `metadata/entities/` — never guess by column name. Details: [`metadata/CLAUDE.md`](metadata/CLAUDE.md).

**Never stage or commit local host artifacts** — `mj.config.cjs`, `mj.config.json`, or generated host folders (`packages/GeneratedEntities/**`, `packages/MJAPI/src/generated/**`, `packages/MJExplorer/src/app/generated/**`) — they are per-machine.

**Migration layout & declarative metadata**: hand-written DDL → 50+ blank lines → CodeGen block. **Prefer `metadata/*.json`** (`mj sync push`, incl. `@lookup` PKs for updates) so git holds persistent "current state" and the release process emits the metadata migration; only seed rows in SQL migrations when that migration itself needs them (e.g. FKs). See [`migrations/CLAUDE.md`](migrations/CLAUDE.md), [`metadata/CLAUDE.md`](metadata/CLAUDE.md).

---

## Where the rest of the guidance lives

> **IMPORTANT FOR ANTIGRAVITY, GEMINI CLI, CODEX, AND OTHER NON-CLAUDE AGENTS:**
> Only Claude Code auto-injects `.claude/rules/*.md` and nested `CLAUDE.md` files when opening files. **In every other agent harness, you MUST explicitly read the matching `.claude/rules/*.md` file(s) and subtree `CLAUDE.md` file(s) before editing or reviewing files in those paths.** Despite the `.claude` / `CLAUDE.md` filenames, every rule below is a tool-agnostic MJ engineering standard.

### Path-scoped rules (`.claude/rules/`) — read before editing matching files

| Rule | Applies to | Covers |
|---|---|---|
| [`data-access.md`](.claude/rules/data-access.md) | `**/*.ts` | `RunView`/`RunViews` (`AlternateBaseView`), `ResultType`/`Fields`, `BaseEntity` Save/Delete error handling, entity metadata lookup (`EntityByName`), per-provider `Metadata` scoping, caching + `BaseEngine`/`BaseEngineRegistry`, keyset pagination, `UserInfoEngine` preferences |
| [`typescript-style.md`](.claude/rules/typescript-style.md) | `**/*.ts` | No `any`, no `.Get()`/`.Set()`, derive field types from the entity, no cross-package re-exports, `BaseSingleton`, no dynamic `import()`, no arbitrary caps / unexplained static numeric literals, naming conventions, functional decomposition, OOD |
| [`design-tokens.md`](.claude/rules/design-tokens.md) | `**/*.scss`, `**/*.css` | No hardcoded colors, the semantic token catalog, hex→token mappings, `color-mix()`, `mjButton` rules, the CI gates |
| [`field-security.md`](.claude/rules/field-security.md) | `packages/{Actions,AI,MJServer,Angular,MJCore,…}/**` | Field-level security when handing entity data onward — principal rule, `contextUser` identity, user-keyed caches |
| [`testing.md`](.claude/rules/testing.md) | `**/*.test.ts`, `**/__tests__/**` | Vitest conventions, test structure, the scaffold script, fixing test drift, CI integration |
| [`changesets.md`](.claude/rules/changesets.md) | `.changeset/**` | Bump levels (`minor` reserved for migration/metadata branches, else `patch`), why `fixed` makes one stray `minor` repo-wide, listing every owner of a changed file, `check:changeset` |

### Nested `CLAUDE.md` — read before working in that directory tree

| Path | Scope |
|---|---|
| [`migrations/CLAUDE.md`](migrations/CLAUDE.md) | Migration authoring — naming, hardcoded UUIDs, system columns CodeGen owns, CHECK constraints, CodeGen handoff |
| [`metadata/CLAUDE.md`](metadata/CLAUDE.md) | Metadata authoring — `@lookup`/`@file`/`@parent` refs, a `primaryKey` on every record (`uuidgen` or `@lookup`), metadata ships only as release migrations, seeding lookup tables, application metadata, polymorphic-FK `EntityIDFieldName`, `MJ: Entity Alternate Base Views` |
| [`metadata/components/CLAUDE.md`](metadata/components/CLAUDE.md) | Interactive component authoring — interactive components, `ProductRevenueMatrix` ref |
| [`docker/CLAUDE.md`](docker/CLAUDE.md) | Docker workbench + MJAPI container configurations |
| [`stats/CLAUDE.md`](stats/CLAUDE.md) | Repo LOC stats — generated, do not edit |
| [`packages/Actions/CLAUDE.md`](packages/Actions/CLAUDE.md) | Actions are boundaries, not internal APIs — when to create one, parameter validation, error handling |
| [`packages/Angular/CLAUDE.md`](packages/Angular/CLAUDE.md) | Angular conventions — multi-provider `@Input() Provider`, routing, query-param round-trip, component/module strategy, `@if`/`@for` syntax, UI components, forms, `NotifyLoadComplete` |
| [`packages/Angular/Generic/CLAUDE.md`](packages/Angular/Generic/CLAUDE.md) | Generic-Angular — no Router imports, reusability constraints |
| [`packages/Angular/Explorer/CLAUDE.md`](packages/Angular/Explorer/CLAUDE.md) | Explorer patterns — `NavigationService`, `BaseResourceComponent`, deep links |
| [`packages/Angular/Explorer/dashboards/CLAUDE.md`](packages/Angular/Explorer/dashboards/CLAUDE.md) | Dashboard page chrome, `NotifyLoadComplete`, agent context wiring |
| [`packages/Angular/Bootstrap/CLAUDE.md`](packages/Angular/Bootstrap/CLAUDE.md) | 🚨 Browser manifest — no server deps |
| [`packages/Angular/BootstrapLite/CLAUDE.md`](packages/Angular/BootstrapLite/CLAUDE.md) | 🚨 Lite browser manifest — no server deps |
| [`packages/MJCoreEntities/CLAUDE.md`](packages/MJCoreEntities/CLAUDE.md) | 🚨 Generated ORM — never hand-edit; the schema's source of truth |
| [`packages/CodeGenLib/CLAUDE.md`](packages/CodeGenLib/CLAUDE.md) | CodeGen — outputs, env vars, manifests |
| [`packages/MJAPI/CLAUDE.md`](packages/MJAPI/CLAUDE.md) | Server runtime — connection pooling, startup mode, public URL, platform switching |
| [`packages/DBAutoDoc/CLAUDE.md`](packages/DBAutoDoc/CLAUDE.md) | DB auto-doc package conventions |
| [`mj-bench/CLAUDE.md`](mj-bench/CLAUDE.md) | MJ Bench history & schemas |

### Guides — the complete index is [`guides/README.md`](guides/README.md)

Cross-cutting "read this before you build that" guides, categorized. **Consult the index before working in an unfamiliar area** — they capture patterns already litigated. Frequently needed: [Alternate Base Views](guides/ALTERNATE_BASE_VIEWS_GUIDE.md), [Caching & Pub/Sub](guides/CACHING_AND_PUBSUB_GUIDE.md), [UUID Comparison](guides/UUID_COMPARISON_GUIDE.md), [Unified Permissions](guides/UNIFIED_PERMISSIONS_GUIDE.md), [Search Overview](guides/SEARCH_OVERVIEW_GUIDE.md), [Dashboard Best Practices](guides/DASHBOARD_BEST_PRACTICES.md), [Forms Architecture](guides/FORMS_ARCHITECTURE_GUIDE.md), [Transport Layer](guides/TRANSPORT_LAYER_ARCHITECTURE_GUIDE.md), [Remote Operations](guides/REMOTE_OPERATIONS_GUIDE.md).

**Build `L0 → L1 → L5` first (MJ & all BizApps/OpenApps):** Always build headless logic at `L0` and framework-agnostic DOM widgets at `L1` first, then wrap cleanly up `L2 → L3 → L4 → L5` (`A`/`R`/`RN`, `mjUILayerExports`) — never build Angular-only or Explorer-only monoliths. Zero MJ below L2; no Router below L4. See [`guides/UI_LAYERING_GUIDE.md`](guides/UI_LAYERING_GUIDE.md).

### Skills — discovered via `.agents/skills.json` + `.agents/skills/`

Harnesses without `skills.json` support (such as Codex) should read `.claude/skills/<name>/SKILL.md` directly when a task matches one.

`debug-build-failures` (package fails to build / Turbo / circular deps), `playwright-cli` (browser automation + MJ dev-server loop), `scaffold-mj-dashboard` (new Explorer dashboard), `bootstrap-clean-db` (build an isolated DB from scratch on a private name), `mj-field-security` (field-level security audit/checklist), `analyze-diagnostic-bundle` (`.mjdiag` root-cause analysis), `author-regression-test` (UI change → new browser regression test), `regression-replay-pr` (run Docker regression suite → replay PR), `source-command-design-ux` (6-phase design-driven UX workflow).

### Project-wide standards

- **[Publish-Then-No-Breaking-Changes Policy](packages/OpenApp/PUBLISH_NO_BREAK_POLICY.md)** — within a published OpenApp major version, only additive schema changes are allowed. Consult before authoring any migration that modifies an existing schema.
- **[Full Autonomy Development](claude-full-auto.md)** — for sandboxed/air-gapped machines only. **Not for regular development machines.**

### Local CI mirrors

```bash
npm run check:ui          # design-token + button gates on changed CSS/SCSS (as the PR gate)
npm run check:standards   # every adopted MJ standard (see .mj-standards.json)
npm run check:guards      # UUID, global-provider and primary-key source scanners (CI "Source guards")
npm run check:exact-pins  # @foblex/* exact pins match pnpm-lock.yaml
npm run check:esm         # native-ESM import guard for "type": "module" packages
npm run check:claude-md   # instruction-file budget, AGENTS.md parity, links, routing coverage
npm run check:changeset   # changeset bump levels (local only — no CI gate)
npm run check:codegen-tail # new-table migrations ship their generated entity (as CI runs it)
```

---

## Working style

**Parallelize aggressively.** Whenever you need to spin up tasks that don't require user interaction and aren't interdependent, run them **in parallel**. Never process independent tasks sequentially.

---

## Where new guidance goes

<!-- Note: AGENTS.md intentionally keeps three extra always-on rules (field-derived types, UserInfoEngine,
     polymorphic FKs) that Claude Code auto-loads via .claude/rules/ and metadata/CLAUDE.md. -->
Keep [`CLAUDE.md`](CLAUDE.md) and `AGENTS.md` routing tables in lockstep (`npm run check:claude-md` enforces routing parity and byte budgets):

1. **Unrecoverable if violated or true on every task?** → both root [`CLAUDE.md`](CLAUDE.md) and `AGENTS.md`.
2. **Applies to a file type?** (`.ts`, `.scss`) → `.claude/rules/` + listed in both routing tables.
3. **Applies to a directory/subsystem?** → that subtree's `CLAUDE.md` + listed in both routing tables.
4. **Multi-step procedure?** → `.claude/skills/` (exposed automatically to Antigravity via `.agents/skills.json`).
5. **"Read this before building X"?** → `guides/`, indexed in [`guides/README.md`](guides/README.md).
