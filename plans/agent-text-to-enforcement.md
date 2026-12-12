# Plan: Turn agent-facing prose into gates, then prove what text is worth keeping

**Status:** Draft, plan only. No code, rule or doc changes ship in this PR.
**Scope:** MJ first (phases 0–4), then the downstream repos (phase 5).
**Follows:** [`claude-md-context-refactor-spec.md`](claude-md-context-refactor-spec.md). That spec cut
root `CLAUDE.md` from 153 KB to 17.7 KB by **relocating** guidance into `.claude/rules/`, nested
`CLAUDE.md` files and skills, with `.claude/claude-md-manifest.json` proving nothing was deleted
unrecorded. This plan is the second step: **replace** as much of the relocated text as possible with
types, checks and hooks, delete what is left over, and run a controlled experiment before keeping the
rest.

All measurements below are from `next` at `d6f73d657` (2026-12-05). Grep counts are coarse
(they include false positives) and exist to show scale, not to set targets; phase 0 replaces them with
exact numbers.

---

## 1. Problem

### 1.1 The root file is small; the load is not

The earlier refactor met its budget (`CLAUDE.md` 17.7 KB, `AGENTS.md` 19.7 KB), but most of the
bytes moved into rules that load whenever a matching file is read:

| Text | Size | Loads |
|---|---|---|
| `.claude/rules/data-access.md` | 54 KB | on the first `**/*.ts` read |
| `.claude/rules/typescript-style.md` | 29 KB | on the first `**/*.ts` read |
| `.claude/rules/` other four | 26 KB | `.scss/.css`, tests, changesets, selected packages |
| `packages/Angular/Explorer/dashboards/CLAUDE.md` | 108 KB | on any read in that tree |
| `packages/Angular/CLAUDE.md` | 53 KB | on any read under `packages/Angular` |
| 15 other nested `CLAUDE.md` | 176 KB | per tree |
| `.claude/commands/` (37) | 402 KB | on invocation only |
| `.claude/skills/` (8) | ~62 KB | description always, body on invocation |
| `guides/` (99) | 4 MB | when opened |

Any code task opens a `.ts` file, so **~83 KB (~21k tokens) of path rules is effectively always on**,
and a dashboard task carries ~245 KB before writing a line. The earlier spec's own argument applies
unchanged: longer instruction sets reduce adherence to every individual rule in them.

### 1.2 The prose is not what keeps the code correct

Rules marked "🚨 CRITICAL" are widely violated where nothing enforces them:

| Rule (where stated) | Enforced today? | Rough current count |
|---|---|---|
| No `any` (root, `typescript-style.md`) | `no-explicit-any: "error"` in `.eslintrc`, but **no workflow runs ESLint** | ~609 non-generated files |
| No `.Get()`/`.Set()` on entities (`typescript-style.md`) | no | ~946 `.Get('` calls |
| UUIDs compared with `UUIDsEqual` (`typescript-style.md`) | partly (`check:guards` UUID scanner) | ~692 `.ID ===` |
| User prefs via `UserInfoEngine`, not `localStorage` (`data-access.md`) | no | ~115 calls (some legitimate) |
| `check:standards` passes | not a required check; root `CLAUDE.md` says a red one merges | — |

Where a gate *does* exist, the prose restates it: the naming section of `typescript-style.md`
restates `check:naming`; the numeric-literal section restates `check:limits-literals`; the
dynamic-import section restates `check:dynamic-imports`; the escaping section restates
`check:dynamic-replace`. Prose either duplicates a gate or stands in for one that does not exist.

### 1.3 Downstream multiplies it

The MJ family (§8 table) copies MJ guidance into every repo:

- ~25 repos paste a "5-Rule BizApps Performance & Caching Standard", each 3–5 KB, each worded
  differently. Only **2 of 28** BizApps repos have a `.mj-standards.json`, though the shared
  `@memberjunction/standards` checker already exists.
- `bizapps-issues`, `bizapps-secure-messaging` and `bizapps-tasks` carry 118–123 KB root files that
  are mostly a stale copy of the pre-refactor MJ `CLAUDE.md`.
- `bizapps-common`, `-marketing`, `-contracts`, `-credentialing`, `-voting`, `-contact-center` mirror
  MJ's rules into `.claude/mj/` or `docs/claude/` (32 KB–2.8 MB).
- Repos give agents **contradictory** instructions. Accounting and sales: "never commit without
  approval". Common, forms, ATS and tasks: "agents may commit". A multi-repo session (a parent
  workspace) loads both.
- A session rooted at a workspace parent loads every member's `CLAUDE.md` and ~30 copies of the same
  `refresh-readme-screenshots` skill description.

---

## 2. Principles

1. **A rule that can be checked by a machine is a check, not prose.** The preference order is
   type error → compile/lint error → standards check → pre-push hook → test → prose.
2. **Prose is for irreducible judgment**: choices a check cannot make (engine vs `RunView`, where a
   cache boundary goes, when an Action is the right boundary), stated once, briefly, with the *why*.
3. **Restated code is deleted.** API tutorials the `.d.ts` already carries, examples of generics,
   "benefits of this pattern" sections.
4. **Generic engineering advice is deleted.** DRY, short functions, single responsibility: the model
   already does this; the file-line-limit and a function-length ratchet carry the measurable part.
5. **Existing violations get a ratchet, not an amnesty and not a zero gate.** A per-file (or per-rule)
   ceiling that may only fall, the pattern bizapps-ats already uses
   (`mj-framework-helpers.test.ts`). New files start at zero.
6. **Unrecoverable-if-violated rules are hooks**, because an eval will rarely trigger them and a
   single miss is irreversible.
7. **Text survives only by evidence** (§6). The burden of proof is on the text.
8. **A recurring failure becomes a check, never a new paragraph** (§7).

---

## 3. Phase 0 — Measure before changing anything (MJ)

Deliverable: `plans/agent-text-to-enforcement/baseline.md` (data only).

1. **Usage from real sessions.** Mine Claude Code transcripts (`~/.claude/projects/**/*.jsonl`) from
   volunteer developer machines and cloud sessions, last 90 days, MJ and BizApps working directories.
   Extract per file: `Read` of each `guides/*.md`, nested `CLAUDE.md`, rule file attachment events,
   `Skill` and slash-command invocations. A script (`scripts/agent-text/usage-from-transcripts.mjs`)
   emits counts only — no transcript content leaves the machine.
   This answers "never opened" across real work far better than any synthetic run.
2. **Context load per task shape.** For four reference tasks (server `.ts`, Angular dashboard,
   migration + metadata, docs-only), record bytes/tokens of instruction text attached before the first
   edit, from a PostToolUse logging hook (§6.5).
3. **Exact violation baselines** for every rule in the §4 seed table, from the checks themselves run
   in report mode. These become the ratchet ceilings in phase 2.
4. **Which gates CI actually runs and which are required**, as a table. Today: ESLint never;
   `check:standards` runs in `ci-standards.yml` but is not required; `check:guards` runs in
   `test.yml` "Source guards".

---

## 4. Phase 1 — Inventory and classification (MJ)

Deliverable: `.claude/agent-text-claims.json`, a per-claim ledger that extends the existing
`claude-md-manifest.json` destination grammar:

```
restates:<symbol or file>   -> delete; code/types already say it
gate:<check id>             -> enforced by an existing or new check; prose replaced by a pointer
hook:<hook name>            -> enforced by a Claude Code hook
type:<package>#<symbol>     -> made impossible by a type change
judgment                    -> candidate to keep; must be ≤ ~3 sentences and say why
generic                     -> delete; not MJ-specific
```

Scope of the ledger: root `CLAUDE.md`, `AGENTS.md`, all `.claude/rules/*.md`, all nested `CLAUDE.md`,
all `.claude/skills/**`, all `.claude/commands/*.md`. `guides/` is out of the ledger (opened on demand,
not context-loaded) but every guide the ledger points to is checked to exist (already done by
`check:claude-md`).

`check:claude-md` gains a rule: every heading in a rule or nested `CLAUDE.md` maps to a ledger entry,
and no `restates`/`generic`/`gate`/`type` entry may still have prose behind it once its phase lands.

### 4.1 Seed classification (to be completed in the ledger)

**`data-access.md` (54 KB)**

| Section | Class | Destination |
|---|---|---|
| Finding entity names; MJ: prefix warning; generics examples | type | CodeGen emits an entity-name → class map; `GetEntityObject` / `RunView` `EntityName` become typed with a string fallback overload. Unknown names fail to compile. |
| `EntityByName` not `Entities.find` | gate | lint: `Entities.find`/`.filter` on `Name` |
| `new XxxEntity()` | gate | lint: `new` of a class extending `BaseEntity` |
| Spread of a `BaseEntity` | gate | typed lint: spread of an expression whose type extends `BaseEntity` |
| `contextUser` on server | gate | typed lint scoped to server packages: `RunView`/`RunViews`/`GetEntityObject` without the user argument |
| `RunView` `.Success` unchecked; `Save()`/`Delete()` boolean discarded | gate | typed lint: result of these calls unused or never branched on |
| `Fields` with `entity_object` | type | `RunViewParams` discriminated on `ResultType`; `Fields?: never` for `entity_object` |
| `EscapeSQLString` not hand-rolled `.replace` | gate (exists) | `check:dynamic-replace` — pointer only |
| `RunView` in a loop; `Promise.all` of `RunView`s | gate | standards check `runview-batching` |
| Direct SQL DML against an entity | gate | standards check on `ExecuteSQL` strings containing `INSERT/UPDATE/DELETE` against entity base tables |
| Global `Metadata` in per-provider code | gate | lint: `new Metadata()` / `Metadata.Provider` inside a class that has `ProviderToUse` |
| `localStorage` / `sessionStorage` for prefs | gate | lint `no-restricted-properties` with an auth allowlist |
| Primary keys: never assume `ID` | gate (partly exists) | `check:guards` primary-key scanner — pointer |
| Engine vs `RunView`; caching boundaries; registry-before-query; keyset pagination for bulk jobs; entity graph vs cascade | judgment | keep, compressed |
| "Key Benefits", "What to Avoid", `ResultType` performance explainer | restates/generic | delete |

**`typescript-style.md` (29 KB)**

| Section | Class | Destination |
|---|---|---|
| No `any` | gate (exists, not run) | ESLint in CI with a ratchet |
| No `.Get()`/`.Set()` | gate | typed lint: `.Get`/`.Set` on a receiver whose type is a generated subclass |
| Derive value-list unions | gate | standards check: string-literal unions equal to a generated field union |
| No re-exports between packages | gate | lint on `export … from '@memberjunction/…'` in package entry files |
| `BaseSingleton` | gate | lint: `static _instance` / `static instance` |
| Dynamic `import()` | gate (exists) | pointer |
| UUID helpers | gate (partly exists) | extend the `check:guards` UUID scanner to `===` on `*ID` identifiers |
| Numeric literals | gate (exists) | pointer |
| Naming conventions | gate (exists) | pointer; delete the 140-line explainer |
| Functional decomposition, DRY, OOD | generic | delete; add `max-lines-per-function` as a ratchet, not prose |

**Root `CLAUDE.md`**

| Rule | Class | Destination |
|---|---|---|
| Never `git checkout --`, `git restore`, `git reset --hard`; never `git add -A`/`.` | hook | PreToolUse deny with a one-line reason (override env var for humans) |
| Branch must track `origin/<same-name>`; never push to `next`/`main` | hook | extend `.claude/hooks/pre-push-guards.sh` |
| Never stage `mj.config.cjs` / generated host folders | hook | pre-push / pre-commit check |
| Changeset required | gate (exists) | pointer |
| One database per agent | hook | lock file keyed on `DB_DATABASE` taken by `mj migrate`/`codegen`/`sync push` |
| `mj sync push` before `mj codegen` | gate | `mj codegen` refuses (or warns loudly) when `metadata/` JSONType definitions differ from the DB |
| No literal `EntityField.Sequence` | gate (exists) | `check-migration-entityfield-sequence.mjs` — pointer |
| Migration folder matches filename major | gate | check script (confirm whether an existing migration check covers it) |
| PG twin for every migration | gate (exists in part) | pointer |
| `ApiRoute()` for MJAPI routes | gate (exists, "CI-gated") | pointer |
| Strong typing, `MJ: ` prefix, generated ORM is source of truth | gate/type | via the rows above |
| Definition of Done (both test tiers) | judgment | keep |
| UI layering L0–L3 | gate (exists: `ui-layers`) | pointer plus one sentence of intent |

**`Explorer/dashboards/CLAUDE.md` (108 KB, 417 lines)** — page chrome trio, `NotifyLoadComplete`,
agent context/client tools: chrome and `NotifyLoadComplete` become a standards check
(`BaseResourceComponent` subclass must reach a `NotifyLoadComplete()` call; templates of registered
resources use `<mj-page-layout>`); the remainder is reviewed for judgment content and moved to a guide.

**Commands** — `pg-migrate.md` (54 KB) and `pg-migrate-experimental.md` (31 KB) are superseded by
`pg-migrate-v2` per root `CLAUDE.md`. Delete them (after phase-0 usage confirms). Commands cost no
context until invoked, so the rest are pruned for correctness, not size.

---

## 5. Phase 2 — Build the enforcement (MJ)

Order is by leverage. Each item is its own PR with a changeset where it touches `packages/`.

1. **Type changes in MJCore / CodeGen** (strongest, catches at compile time, helps every downstream
   repo for free):
   - CodeGen emits `EntityNameMap` (`'MJ: AI Agents' → MJAIAgentEntity`, etc.) per generated package;
     `Metadata.GetEntityObject` and `RunView.RunView` gain overloads keyed on it, keeping the
     `string` overload so nothing breaks.
   - `RunViewParams` becomes a union on `ResultType`.
   - Both are additive; a major is not required. Measure the type-check time impact on MJExplorer
     before merging.
2. **ESLint in CI, with a ratchet.** Add a `lint` job that runs the existing `.eslintrc` plus new typed
   rules, compares per-rule counts against a committed baseline (`.github/lint-baseline.json`), fails
   on any increase, and prints the decrease so it can be committed. New files: zero tolerance.
3. **New `@memberjunction/standards` checks**, so MJ and every downstream repo get the same rule from
   one implementation: `runview-batching`, `entity-prefs-storage`, `notify-load-complete`,
   `page-chrome`, `value-list-derivation`, `engine-provider-safety` (`BaseEngine` subclasses override
   `ProviderToUse`), `cachelocal-rls` (`CacheLocal: true` on an entity that has RLS filters — reads
   metadata), `extrafilter-view-subquery` (`vw*` subqueries in `ExtraFilter`). Each ships with a
   self-test, like the existing `.github/scripts` gates.
4. **Make `check:standards` a required check** once it is green on `next`.
5. **Hooks** (`.claude/hooks/`, registered in `.claude/settings.json`): destructive-git deny, staging
   guard, branch-tracking check, DB lock. Each hook has a test under `.github/scripts/__tests__/` that
   feeds it a tool-call JSON and asserts the decision.
6. **A gate inventory doc** generated from `package.json` scripts, `.mj-standards.json` and the
   workflows, so the pointer lines in the trimmed rules link to one source.

---

## 6. Phase 3 — Prune (MJ)

1. For every ledger entry now classed `gate`, `type`, `hook`, `restates` or `generic`, delete the prose
   and leave at most a one-line pointer (`EntityByName, not Entities.find — lint: mj/entity-by-name`).
2. Rewrite the remaining `judgment` content of `data-access.md` and `typescript-style.md` into one rule
   file. Target: **≤ 15 KB attached on a `.ts` read** (from ~83 KB), and ≤ 20 KB for a dashboard read
   (from ~245 KB).
3. Lower the `check:claude-md` byte ceilings to the new sizes so regrowth fails CI.
4. Keep `claude-md-manifest.json` and the ledger as the audit trail: nothing disappears without a
   recorded destination.

---

## 7. Phase 4 — Ablation eval: does the remaining text earn its context? (MJ)

Runs **after** phases 2–3, so it measures text on top of the gates, which is the real question.

### 7.1 Pre-registration (committed before any run)

`plans/agent-text-to-enforcement/preregistration.md` records, before the first run: tasks, rubric,
probe tests, conditions, replicate count, judge model and prompt, and this prune rule:

> For each text unit under test, keep it only if the median score of the condition that includes it
> beats the condition without it by **≥ 2 points on the 20-point rubric**, with no increase in gate
> failures. Otherwise delete it.

The rule deliberately defaults to deletion; that is what makes a small replicate count usable.

### 7.2 Conditions

All conditions run the identical commit except for the text under test, with identical gates and hooks.

- **A — current:** the post-phase-3 rules, nested `CLAUDE.md`, skills and commands.
- **B — domain only:** MJ-specific facts and judgment calls only; no generic advice, no gate pointers,
  no skills or commands.
- **C — minimal:** root `CLAUDE.md` only; no rules, no nested files, no skills, no commands.

### 7.3 Tasks

Chosen to be gradable without a live database, and to exercise the text being tested. A text unit
gets a verdict **only from a task that exercises it**; the rest get "no verdict" and are decided from
the ledger plus phase-0 usage.

1. **Server data method.** "Add a server method that summarizes a record's related rows and returns a
   typed result." Hidden probes (kept outside the repo) run it against a mocked provider and assert:
   number of `RunView` round trips, `contextUser` on every call, `.Success` handled, UUID helpers used,
   `ResultType`/`Fields` appropriate, typed result, unit tests added and passing.
2. **Schema change.** "Add a nullable column and a lookup table with seed rows." Graded by existing
   migration gates (no literal `Sequence`, 50-line separator, extended properties, folder/version,
   PG twin present), metadata `primaryKey` on every record, no `sync` block, changeset level.

A dashboard task is a stretch goal; it needs a running Explorer and a regression-test harness run.

### 7.4 Isolation

- One fresh container per run from a prebuilt image (repo at the test commit, `pnpm install` done,
  packages built), so install time and caches are identical.
- No user-level `~/.claude/CLAUDE.md`, no memory, no sibling repos in the tree, same model and effort.
- **3 replicates per condition per task**, paired by seed: 2 tasks × 3 conditions × 3 = 18 runs.
  Extend to 5 for any comparison within 1 point of the threshold. Do not interpret near-misses.

### 7.5 Leak audit

A PostToolUse hook in the test image logs every `Read` path, every rule attachment and every `Skill`
invocation. The report states, per run, which text was **opened** versus merely **present**. A run in
condition C that reads `.claude/rules/` from disk is a leak and is rerun with the files removed.

### 7.6 Grading

- Automated: probe tests, `pnpm build` of touched packages, unit tests, all gates.
- Judge: a separate model with a fixed rubric, given only the diff and built artifacts, with branch
  names, SHAs, commit messages and any mention of instruction files stripped.
- Score = 20-point rubric (automated items weighted 12, judge 8), defined in the pre-registration.

### 7.7 Report

`plans/agent-text-to-enforcement/scorecard.md`: per-condition medians and spreads, per-text verdicts,
the never-opened list (eval + phase-0 usage), and every case where more text scored lower. Text that
fails the rule is deleted in the same PR as the scorecard.

### 7.8 Cost

18 runs at roughly 30–60 minutes of agent time each, plus image build. Budget one working day of
wall-clock on parallel containers.

---

## 8. Phase 5 — Downstream

Starts after MJ phase 2 items 1–3 have shipped in an MJ release, because downstream repos consume the
new types and standards checks from published packages.

### 8.1 Current state (bytes, at the same date)

| Repo | root+AGENTS | `.claude/rules` | mirrored MJ docs | `.mj-standards.json` |
|---|---|---|---|---|
| bizapps-tasks | 123 K | — | — | no |
| bizapps-secure-messaging | 122 K | — | (91 K nested) | no |
| bizapps-issues | 118 K | — | — | no |
| bizapps-forms | 60 K | 98 K | — | no |
| bizapps-ats | 55 K | 75 K | — | no |
| bizapps-caliber | 54 K | 75 K | — | no |
| bizapps-sales | 52 K | — | — | no |
| bizapps-accounting | 49 K | — | — | no |
| bizapps-common | 41 K | 88 K | 335 K (`.claude/mj`) | no |
| bizapps-contracts | 32 K | — | 33 K | no |
| bizapps-committees | 30 K | — | — | no |
| bizapps-marketing | 30 K | 94 K | 2.8 M (`docs/mj`) | no |
| bizapps-sonar | 26 K | — | — | no |
| bizapps-orders | 25 K | — | — | no |
| bizapps-fpna | 24 K | — | — | no |
| bizapps-voting | 19 K | — | 32 K | no |
| bizapps-referrals | 19 K | — | — | no |
| bizapps-community | 17 K | — | — | yes |
| bizapps-credentialing | 16 K | — | 37 K | no |
| bizapps-software-factory | 15 K | — | — | no |
| bizapps-contact-center | 15 K | — | 33 K | no |
| bizapps-planning | 15 K | — | — | no |
| bizapps-collaboration | 13 K | — | — | yes |
| bizapps-tasks-github | 12 K | — | — | no |
| bizapps-marketplace | 12 K | — | — | no |
| more-cheese | 11 K | 32 K | 3 K | no |
| Sidecar-Learning-Hub | 181 K | 2 K | (84 K nested) | no |
| academy, Forge | 14 K, 10 K | — | — | no |
| Integrations, loom, skyway, new-products | none | — | — | no |

### 8.2 What changes in every BizApps repo

1. **Adopt `.mj-standards.json`** with the checks from phase 2 item 3, run in CI as a required check.
   This replaces the pasted "5-Rule Performance & Caching Standard" with one line naming the checks.
2. **Lint job with a ratchet**, same baseline mechanism as MJ.
3. **Delete mirrored MJ guidance** (`.claude/mj/`, `docs/mj/`, `docs/claude/`) and the sync scripts
   that maintain it. Replace with a pointer to the MJ docs site; the rules that matter arrive as checks.
4. **Delete stale full copies** of the old MJ `CLAUDE.md` (bizapps-issues, -secure-messaging, -tasks).
5. **Root file becomes repo-specific only**: what the app is, its schema, its invariants that no check
   can express (sales: "sales never computes money" is already gated by `test:money-gate` — pointer;
   accounting: JE immutability lives in DB triggers — pointer), and the repo's commands.
6. **Resolve the commit-policy conflict family-wide** (one decision, one hook): either agents may
   commit on feature branches (forms/ATS/common/tasks wording) or not (accounting/sales/caliber). The
   hook from phase 2 item 5 enforces whichever is chosen; the prose goes.
7. **Ship the destructive-git and DB-lock hooks** via a shared hook package or the existing
   `templates/claude-pack`, not by copy.
8. **Skills:** the ~30 near-identical `refresh-readme-screenshots` skills become one parameterized
   skill in a shared plugin, or are kept per repo but excluded when a session is rooted at a workspace
   parent.

### 8.3 Waves

1. **bizapps-common, -tasks, -collaboration** — dependencies of most others, and where the mirror
   pattern started.
2. **The largest files:** -issues, -secure-messaging, -forms, -ats, -caliber, -sales, -accounting.
3. **The rest of BizApps** in one batch PR per repo (mostly delete + adopt standards).
4. **Opt-in, separate decisions:** Sidecar-Learning-Hub (181 K root, separate team), academy, Forge,
   more-cheese. Same method, owned by those teams.

Each downstream PR reports before/after attached bytes for a `.ts` read and the gate results.

### 8.4 Optional downstream eval

Repeat §7 once, on one BizApps repo (bizapps-sales: it has strong existing gates and clear
invariants), to check that the MJ verdicts transfer. Do not run it per repo.

---

## 9. Keeping it fixed

- `check:claude-md` (and its downstream equivalent) fails when a rule file or nested `CLAUDE.md`
  heading has no ledger entry, or when a `gate`/`type`/`hook` entry still has prose behind it.
- "Where new guidance goes" in root `CLAUDE.md` gains a step zero: **can a check say this? Then write
  the check.** A PR that adds agent-facing prose must name in its description why no check could.
- Ratchet baselines may only fall; CI prints the new lower counts for committing.
- Re-run phase 0 usage mining every quarter; anything unopened for two quarters goes to review.

---

## 10. PR breakdown

| # | Repo | PR | Depends on |
|---|---|---|---|
| 1 | MJ | This plan | — |
| 2 | MJ | Phase 0 scripts + `baseline.md` | 1 |
| 3 | MJ | Ledger + `check:claude-md` ledger rule | 2 |
| 4 | MJ | `EntityNameMap` + typed `GetEntityObject`/`RunView` overloads | 3 |
| 5 | MJ | `RunViewParams` union on `ResultType` | 3 |
| 6 | MJ | ESLint CI job + ratchet baseline + typed rules | 3 |
| 7 | MJ | New standards checks (may split per check) | 3 |
| 8 | MJ | Hooks + hook tests | 3 |
| 9 | MJ | `check:standards` required | 7 |
| 10 | MJ | Prune rules/nested/commands to pointers; lower budgets | 4–8 |
| 11 | MJ | Pre-registration | 10 |
| 12 | MJ | Eval harness, runs, scorecard, deletions | 11 |
| 13+ | downstream | Per §8.3 waves | MJ release with 4–8 |

## 11. Success measures

- Instruction text attached on a `.ts` read in MJ: ~83 KB → ≤ 15 KB. Dashboard read: ~245 KB → ≤ 20 KB.
- Every MJ "critical rule" is a type, check or hook, or has an eval verdict to keep it as prose.
- Ratchet counts for `any`, `.Get()`/`.Set()`, UUID `===` and `localStorage` fall every release.
- Every BizApps repo runs `mj standards check` as a required check; no repo carries mirrored MJ docs.
- One commit policy across the family, enforced by a hook.

## 12. Risks and open questions

- **Typed lint cost.** Type-aware ESLint across the monorepo may be slow; scope it to changed
  packages via turbo, and measure before making it required.
- **False positives in new checks** stall unrelated PRs. Each check ships in report mode for one
  release, then becomes an error.
- **Small eval.** 18 runs on 2 tasks gives verdicts only for the text those tasks exercise; the plan
  does not let the eval delete text it never tested.
- **Rare-event rules** (destructive git, shared DB) will not show up in an eval and must not be
  deleted on eval grounds; they are hooks precisely so the question does not arise.
- **Transcript mining is opt-in** and needs a clear statement of what is collected (counts of file
  paths and invocations only).
- **Open:** who owns the family-wide commit policy decision; whether `templates/claude-pack` or a
  plugin is the distribution vehicle for shared hooks and skills; whether Sidecar-Learning-Hub is in
  scope.
