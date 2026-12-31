# Release Engineering Runbook

Operator manual for MJ releases. Audience: whoever is running the release — the release
engineer for routine Edge releases, the certification owner for cuts, line builds, and flips.

- Policy (the *why* and the rules): [`plans/lts-process.md`](../plans/lts-process.md) — canon.
- Concepts for everyone else: [`VERSIONING.md`](../VERSIONING.md).
- Machine-readable release state: [`release-lines.json`](../release-lines.json).

There are four distinct operations. Know which one you're doing before you start:

| Operation | Frequency | Who | Automation today |
|---|---|---|---|
| 1. Routine Edge release | on demand | Release engineer | Reviewed PR: `release/*` prep branch → `main` |
| 2. LTS candidate cut | per cycle (~bimonthly) | Cert owner | Button (`cut-candidate` job) |
| 3. LTS line patch release | as fixes land on a line | Cert owner | **One button** (`Publish LTS line release` workflow) |
| 4. Certification flip | once per certification | Cert owner | Scripted-manual |

> **Red publish run with an open `chore/backmerge-v*` PR?** That is a designed state, not a
> broken one — the release shipped and only the back-merge is outstanding. Go straight to
> [*Recovery: released, but the back-merge did not land*](#recovery-released-but-the-back-merge-did-not-land)
> and do not re-run the release.

---

## 1. Routine Edge release

**A reviewed PR from a `release/*` prep branch into `main`.** There is no button, and that
is deliberate — see *Why there is no button* below.

1. Cut `release/vX.Y-prep` from the `next` commit you intend to release, and push it with
   same-named remote tracking.
2. Run [`DEPLOYMENT.md`](../DEPLOYMENT.md) Steps 0–8 **on that branch**. Every release has
   prep: the AI-model PR, a metadata-sync migration, PG counterparts, npm placeholders for
   new packages, the integration suite.
3. Open a PR `release/vX.Y-prep → main` and merge it once checks pass.

```
next ──●──────────────────────────●────────────►   keeps moving throughout
       │ cut here                  ▲
       └── release/vX.Y-prep ──────┼──► PR → main ──► publish.yml
                 (Steps 2–8)       └────────── back-merge main → next
```

**`next` is never frozen and nobody stops merging.** Prep runs for hours; because the branch
was cut at a known commit, whatever lands on `next` afterwards rides the *next* release.
**The branch is the pin** — there is no separate pinning mechanism to remember.

The push to `main` triggers `publish.yml`, which does everything else — this has always
been the automatic half: `changeset version` (pre mode → the next `X.Y.0-edge.N`), the
version-grammar guard, build, `changeset publish --tag edge`, the release commit +
`vX.Y.0-edge.N` tag, a GitHub prerelease (never latest), and the merge of `main` back
into `next` with a lockfile update.

Verify afterwards: `npm view @memberjunction/core dist-tags` — **`edge` moved,
`latest` did not**; the GitHub Release exists, marked prerelease, not latest.

**Then write the canonical release notes** — the one piece of a release no workflow
produces. Run `/notes` to generate [`releases/v<version>.md`](../releases/) and PR it into
`next` ([`DEPLOYMENT.md`](../DEPLOYMENT.md) Step 11). It goes *after* publish because the
filename carries the version `changeset version` just computed. Nothing fails if you skip
it; the release simply has no notes anyone reads. During the Edge era the file is committed
but does not render publicly — `docs.yml` builds `lts/5`, not `main` — so write it for the
record and expect it to appear when versioned docs land.

Guard behavior you may hit: `publish.yml` **hard-fails an unsuffixed 6.x version** on this
path. That is the era gate doing its job — a plain version (a candidate) must never ship
through the routine pipeline. Stop and find the cert owner; don't work around it.

Never run `changeset pre enter` or `changeset pre exit` in this operation. Pre-mode state
changes only during era opens and candidate cuts (operation 2).

### Why there is no button

There was one — `release-edge.yml`, built 2026-08-03, which merged `next → main` on a
guarded manual dispatch. It was deleted without ever having been dispatched, because the
workflow it encoded cannot be correct:

- **Every release needs prep.** There is no prep-free Edge release, so a button that ships
  the tip of `next` always ships something whose Steps 0–8 were never run. Its guards
  checked CI only, and CI going green says nothing about whether a metadata-sync migration
  was generated.
- **Prep must be reviewed.** A metadata-sync migration is permanent, append-only history.
  The PR into `main` is the review instrument for it; a button bypasses review entirely.

Pointing the button at a prep branch would fix the first problem and make the second worse.
Merging a reviewed PR is already a single click, and `publish.yml` does everything after
the push — so there was nothing left for a button to add.

The LTS line release (operation 3) remains a button and is unaffected: line patches ship
backported fixes that were already reviewed on `next`.

---

## 2. LTS candidate cut (the pre-exit dance)

Trigger: the cert owner declares the stream ready ("current `6.1.0-edge.N` is our candidate").
The cut is built from the **newest published Edge tag of the line** (`v6.1.0-edge.N`), not
the tip of `next`: the candidate is exactly what shipped as Edge, minus the suffix. It is one
workflow dispatch, takes about as long as an Edge release, and freezes nothing: anything merged
to `next` after that tag (including during the run) is not in 6.1.0 and rides the next stream.

Actions -> "Build and publish new package versions" -> Run workflow -> leave the ref at
`next` -> `cut_line: 6.1` -> `confirm_branch: lts/6.1`. That is invocation 4 in
`publish.yml`; the job is `cut-candidate`, the logic is `ci/candidate-cut.mjs`.

**Before you press it** (the job checks all of these and refuses otherwise):

1. `release-lines.json` on `next` carries `lines["6.1"]` as `{ "status": "candidate",
   "candidateDate": "YYYY-MM-DD" }`. That is a reviewed PR (CODEOWNERS: the cert owner);
   status fields never arrive by direct push, so the job only appends the mechanical
   `newest` and `releases` fields afterwards.
2. The Edge build you mean to certify is the newest one. The job resolves the highest
   `v6.1.0-edge.N` tag and refuses if there is none, if that tag's tree is not that version
   in Edge pre-mode, or if npm does not have it with `edge` pointing at it (an Edge release
   in flight, or a tag npm never got). It logs how many commits `next` is ahead of the tag;
   those are not in the candidate. If they should be, run an Edge release first.
3. That Edge release finished landing: `main` is still at the Edge tag's commit, and the tag
   is an ancestor of `next` (its main -> next back-merge landed; if a back-merge fallback PR
   is open, merge it first). A non-release commit pushed straight to `main` after the tag
   (a `[skip ci]` lockfile reconcile, say) also fails this: release `edge.(N+1)` first and cut
   that.
4. Nothing named `lts/6.1`, `v6.1.0` or `@memberjunction/core@6.1.0` exists yet.

**While it runs, merge nothing into `main`** (no `release/*` -> `main` PR). A push to main
queues an Edge release behind the cut that would publish a build of the stream the cut just
closed and back-merge it into `next`. The job re-checks `main` after `version` and again
right before the publish, and refuses with nothing published if it moved; once 6.1.0 is
tagged or on npm, the Edge job itself refuses to publish any `6.1.0-edge.*`. Merges into
`next` are fine throughout.

Also, once per repo and not something the job can do: an admin creates a ruleset for
`lts/**` (pull request required, no force-push, no deletion). `lts/5` was found unprotected
on 2026-09-03; a line born without the ruleset stays that way until someone notices.

**What the job does**, in an order where nothing is pushed until the packages are on npm:

1. Preflight (above, on `next`), then check out the Edge tag (detached) and from it
   `changeset pre exit`, `changeset version` (the changesets present at the tag resolve;
   every `@memberjunction/*` package versions to plain **`6.1.0`**),
   `pnpm install` and a lockfile commit, and a frozen install as the proof the lockfile is
   in sync. All local commits so far.
2. Pre-publish check: `main` still at the Edge tag, and a trial merge (`git merge-tree`)
   of the candidate into `origin/next` with no conflict outside `package.json` files and
   the lockfile, the right changeset partition, and every internal dependency spec on `next`
   one the sync can move to 6.1.0 (an exact version or this line's Edge range; `workspace:`
   is left alone). Then build, the same check again, and
   `changeset publish --tag lts-6.1`.
3. Commit the post-release generated files, tag **`v6.1.0`** and push the tag, whether or
   not the publish succeeded, so the commit npm was built from is on origin before
   anything else can fail. Then verify against the registry (`lts-6.1` points at 6.1.0,
   `latest` did not move), create **`lts/6.1`** at the tag and the GitHub Release with
   `--latest=false`. All before anything touches `next`.
4. Check out `origin/next` and merge `v6.1.0` into it: `next` takes 6.1.0's versions and
   changelogs, loses the changesets 6.1.0 consumed, and keeps every changeset merged after
   the Edge tag (the job asserts exactly that set survives). `package.json` and lockfile
   conflicts (the candidate's pin rewrite against post-tag dependency edits; 14 files in a
   typical Edge window) resolve to `next`'s side; then, as a fixed-group release would, every
   workspace `@memberjunction/*` package's version and every exact or Edge-range pin on one
   moves to `6.1.0`, whatever it was (packages added after the tag, or landed at 6.0.0 from
   a long-lived branch, included), the lockfile is regenerated the way the Edge back-merge does it and proven with a
   frozen install, and the whole fixed group must be at 6.1.0. Then `changeset pre enter edge`
   (fresh `pre.json`: every initial version 6.1.0, nothing marked released) plus the seed changeset
   (`.changeset/open-6-2-edge-stream.md`, a `minor`), so the next routine release is
   `6.2.0-edge.0` and carries the kept changesets. Without the seed a patch-only
   merge would version Edge to `6.1.1-edge.0`, which the line's own first patch owns; this
   was reproduced on a scratch clone, so the seed is load-bearing, not a courtesy.
5. Push `next` (merging in anything that landed during the build, bounded retries, with the
   same resolver and version/pin/lockfile sync), append `lines["6.1"].newest` and
   `releases["6.1.0"]` to the ledger, dispatch docs and release notes.

**If it fails.** Before the publish step: `next`, npm and GitHub are untouched, re-dispatch.
After it: the packages are on npm and the run stops red at the first step it could not
complete. That is "released, not yet recorded", the same posture as every other release path
here; finish the remaining steps by hand from the run log, do not re-run (a re-dispatch
refuses, because npm has 6.1.0).

The tag step runs after the publish on any outcome, including a failed, cancelled or
timed-out publish, so `v6.1.0` on origin is the commit npm was built from. Find where the
run stopped, then:

1. **Publish failed before anything reached npm** (`npm view @memberjunction/core@6.1.0`
   is empty and no other `@memberjunction/*@6.1.0` exists): delete the pushed `v6.1.0` tag
   and re-dispatch.
2. **Partial publish** (some packages at 6.1.0, the run red or cancelled in Publish):
   finish the publish from the tag, with the same npm publishing identity the workflow uses.
   `changeset publish` skips what is already on npm:

   ```bash
   git fetch origin --tags && git checkout --detach v6.1.0
   pnpm install --frozen-lockfile && pnpm run build && node .github/scripts/stage-package-licenses.mjs
   pnpm exec changeset publish --tag lts-6.1
   ```

   Then continue with 3.
3. **Verify failed or timed out**: check npm yourself with a fresh cache
   (`npm view --cache "$(mktemp -d)" @memberjunction/core@lts-6.1 version` is 6.1.0, and
   `dist-tags.latest` is what it was before the run). If `latest` moved, stop and restore it
   with `ci/dist-tag-all.mjs`. If npm is fine, continue with 4.
4. **Stopped at "Create lts/6.1" or the GitHub Release**: create whatever is missing.
   `git push origin refs/tags/v6.1.0:refs/heads/lts/6.1`, then
   `gh release create v6.1.0 --title "v6.1.0 (LTS candidate)" --generate-notes --latest=false --target lts/6.1`.
   Continue with 5.
5. **Stopped at or after "Merge v6.1.0 into next"**, or you got here from 2–4 (the tag,
   `lts/6.1` and the GitHub Release exist; `next` is untouched until "Push next" succeeds). First check whether `next` already
contains the candidate (`git merge-base --is-ancestor v6.1.0 origin/next`). If it does, only
the ledger step is left: skip to the last command below. If it does not, redo the job's own
steps locally, so nothing is rewritten by hand:

```bash
git fetch origin --tags && git checkout --detach v6.1.0
# next's copy of the scripts, as the workflow stages it (the tag's may be older):
git show origin/next:ci/candidate-cut.mjs > /tmp/candidate-cut.mjs
git show origin/next:ci/back-merge.mjs > /tmp/back-merge.mjs
node /tmp/candidate-cut.mjs merge-into-next --line 6.1 --edge-tag v6.1.0-edge.N
node /tmp/candidate-cut.mjs reenter --line 6.1
git push origin HEAD:refs/heads/fix/cut-6.1-next   # then open a PR into next (it is protected)
```

Merge that PR with a **merge commit, never squash or rebase**: `next` must contain `v6.1.0`
as an ancestor (the `--is-ancestor` check above and
`git describe` all depend on it), and a squash drops that ancestry.

`merge-into-next` asserts the changeset partition and the fixed group itself. After the PR
merges, append the ledger by hand from a checkout of `next`:
`node ci/append-release-line.mjs --version 6.1.0 --since <describe of v6.1.0^> --until v6.1.0`,
as the workflow step does, and open it as a PR too.

**Afterwards.** Open the certification tracking issue; gates run against 6.1.0 **on
`lts/6.1`**, whose history is the Edge tag's commit plus the exit and version commits. A fix
that merged to `next` after the Edge tag and belongs in the line is a backport like any
other: label `backport lts/6.1` -> bot cherry-picks -> line patch builds (6.1.1, 6.1.2, ...)
via operation 3. Certification names whichever build passes.

Pinning an Edge build *older than the newest* is not something the job supports, on purpose:
the newest Edge tag is what Edge users are running, and cutting behind it would ship a
candidate that is older than the stream it closes. Run the cut before the next Edge release,
or certify the newest one.

---

## 3. LTS line patch release

One button, but read the inputs before you press it: the workflow is **`publish.yml`**, and
you dispatch it **from `next`** — not from the line. Actions → **"Build and publish new
package versions"** → leave the branch selector on `next` → set `line_branch` to the line
(`lts/5`, `lts/6.1`, …) → type the same value into `confirm_branch` → Run workflow. The job
checks out the line branch itself.

There is no `publish-lts.yml`. It was retired because npm trusted publishing (OIDC) is scoped
per package to the workflow **filename** `publish.yml`; a second publishing file would mean a
second trusted publisher entered by hand on ~300 packages. The line is a **parameter rather
than the ref** for a second reason: the maintained copy of the workflow always runs, so a
release can never execute stale workflow code that was never backported to the line. Picking
an `lts/*` ref in the dialog cannot silently do the wrong thing either — that ref's
`publish.yml` has no `line_branch` input, so GitHub rejects the dispatch outright.

The workflow automates the verified manual sequence: `changeset version` (normal mode —
backported changesets resolve to a patch, or a minor pre-certification in the bootstrap
era) → lockfile refresh → build → `changeset publish --tag lts-<line>` (tag derived from
`line_branch`) → push the release commit + git tag to the line branch → GitHub Release
with `make_latest: false`. It refuses pre-mode leakage, empty changesets, and
prerelease-shaped versions, and asserts afterward that npm `latest` did not move.

**Manual fallback** (if Actions is unavailable — this sequence is dry-check-verified,
process doc §14.1): fresh checkout of the line branch → `npm ci` → `npx changeset version`
→ `npm install` + commit `package-lock.json` → build → `npx changeset publish --tag lts-5`
→ push the version commit and tags to the line branch. (That is `lts/5`'s sequence — the
last npm-era line. On 6.x-era lines the same steps run under pnpm: `pnpm install
--frozen-lockfile`, `pnpm install`, commit `pnpm-lock.yaml`. The workflow auto-detects
the package manager per branch; match it when working by hand.)

Hard rules, either path: line publishes never merge to `main` or back to `next`; `latest`
never moves here; GitHub Releases from a line stay `make_latest: false` until the line is
the newest certified. **Dispatch from `next` and name the line in `line_branch`; never
dispatch from the line ref itself.**

That rule reads the same as the old one but for a different reason, so it is worth stating
plainly: the 2026-08-01 dry-check found the *then-current* `publish.yml` unsafe to dispatch
from a line, because its publish step ran a bare `changeset publish` (no `--tag`, so a line
build would have landed on `latest`) and its `main`-gated steps silently skipped. The
dedicated `publish-lts` job and the dispatch guard fixed exactly that. What survives is the
ref discipline: dispatch the maintained copy, not whatever the line happens to carry.

DB-touching line changes need their §12 label (`metadata-migration`, `codegen-repair`, or
`security-exception`). The line guard that is supposed to enforce this on `lts/*` PRs is
**not built yet** (process doc §15 item 6), so today the label is a review convention and
the human reading the migration diff is the only control. Do not treat a green line PR as
evidence that the labels were checked.

**Release notes for a line release do go live** — this is the one operation where they do,
because the docs site builds the certified line. But they have to *reach* the line branch:
PR `releases/v<version>.md` into `next`, then apply the `backport lts/<line>` label. Notes
that stop at `next` publish nothing.

---

## 4. Certification flip

When the gates pass on a specific line build (say 6.1.2):

1. Update [`release-lines.json`](../release-lines.json): the line becomes `certified`,
   `certifiedBuild: "6.1.2"`; the superseded line moves to its grace state. This PR is the
   sign-off instrument — CODEOWNERS routes it to the cert owner.
2. From a checkout of the certified tag (`v6.1.2`), run `ci/dist-tag-all.mjs` to move npm's
   **`latest`** across all packages, with its post-move assertions.
3. Mark the GitHub Release for 6.1.2 as latest.
4. Commit the scorecard: `certifications/6.1.2.md`, linked from the release.
5. Comms: certification announcement (process doc, Appendix A.3 template).

---

## Recovery: released, but the back-merge did not land

**A red publish run with an open `chore/backmerge-v*` PR is a designed state, not a broken
one.** Read this before touching anything — the instinct to "fix" it by hand is how you end
up with two competing back-merge branches.

`publish.yml` does its last two jobs after the packages are already on npm: merge `main`
back into `next`, and record the release in `release-lines.json`. If the back-merge cannot
be completed, the release itself is **fine** — packages published, tag pushed, GitHub
Release created — and only the merge is outstanding.

Two things cause it, and the workflow responds to both the same way:

| Cause | What it looks like |
|---|---|
| **A real conflict.** `ci/back-merge.mjs` auto-resolves only `pnpm-lock.yaml` and a `package.json` whose `main` side is nothing but the release's version bump (it keeps `next`'s file at the new version), because `next` accumulates hours of merges while a release builds and guessing would silently discard them. | The step log names the conflicting paths. |
| **A rejected push.** `next` is protected; the release App must hold a ruleset bypass, and that is GitHub configuration living outside this repo. | `GH013: Repository rule violations found for refs/heads/next`. |

### What the workflow already did for you

1. Opened **`chore/backmerge-v<version>` → `next`**, carrying `main`'s actual tip with the
   failure output in the PR body. It is idempotent: re-running the job reuses the open PR
   and will not push over a branch you have been resolving conflicts on.
2. Recorded the release in `release-lines.json` anyway — that step is independent and does
   not wait for the back-merge.
3. **Failed the run deliberately.** The release is not complete until the PR merges, and a
   green run would say otherwise.

### What ELSE stopped, that nobody tells you about

`publish.yml` is the trigger for two `workflow_run` workflows, and **both refuse to run when
the triggering run did not conclude `success`** ("Error out if the trigger did not succeed").
So a failed back-merge silently takes them with it:

| Workflow | Consequence of the skip |
|---|---|
| [`docker.yml`](../.github/workflows/docker.yml) | **None during the Edge era.** It skips any prerelease version by design — *"no Docker image for Edge builds, by decision, not by omission."* Nothing to catch up. |
| [`docs.yml`](../.github/workflows/docs.yml) | **Real.** The `/v6/` docs set builds from `main`, which the release DID advance, so the published site silently keeps documenting the previous release. |

When v6.1.0-edge.6 failed this way on 2026-09-11, the docs site stayed on the 2026-09-02
(edge.5) build and nothing surfaced it — the release PR was recovered, the ledger was
recorded, and the stale docs went unnoticed until someone went looking.

**Catching docs up is a manual dispatch:** Actions → *Update package documentation* → Run
workflow (it carries `workflow_dispatch`). Check the last successful run first — if a later
release already deployed, you do not need this.

### What you do

1. Open the PR. Resolve conflicts there and merge it. That is the whole recovery.
2. Dispatch *Update package documentation* to catch up the docs site (see above) — the
   failed run skipped it.
3. If the run is red but there is **no** PR, the fallback itself failed — check its step,
   then finish by hand: `git checkout next && git merge origin/main`.
4. If the run warns *"main is already an ancestor of next — nothing to back-merge"*, the
   merge had in fact landed before the step reported failure. Nothing is outstanding; read
   the back-merge step's log to find out why it failed anyway.

**Do not re-run the publish workflow to fix this.** The packages are already on npm; a
re-run cannot republish them and will not help.

### Preventing the rejected-push case

[`DEPLOYMENT.md`](../DEPLOYMENT.md) Step 0 item 2 runs **Actions → "Verify the release App token"**. It is
read-only, takes under a minute, and reports whether the App's bypass on `next` is still
live. A revoked bypass is invisible until a release is half-done, which is exactly how
v6.1.0-edge.6 went ([#4382](https://github.com/MemberJunction/MJ/pull/4382)).

---

## Safety rails (all operations)

- `latest` moves **only** in operation 4. No build ever publishes to it.
- Plain (unsuffixed) versions exist only at cuts and on lines. The era gate enforces this
  on the routine path; don't fight it.
- `changeset pre enter`/`exit` happen only in operation 2 (and era opens). Nowhere else.
- Lines never merge into `main` or `next`. Fixes flow `next` → line, never the reverse.
- The post-publish `main` → `next` back-merge deterministically resolves pure version-bump
  `package.json` conflicts, 3-way `metadata/**/*.json` MetadataSync conflicts (failing closed
  on real semantic/deleteRecord/duplicate-add conflicts), and `pnpm-lock.yaml` (regenerated),
  and **aborts rather than guessing** on any other conflict. An abort means the release
  succeeded and only the back-merge is outstanding — **never re-run the release**.
  `publish.yml` opens a fallback PR for you; see *Recovery: released, but the back-merge did not land* above.
- A green `docs.yml` does **not** mean your docs change shipped. It checks out `lts/5` on
  every trigger but an explicit-`ref` dispatch, so a `main` push rebuilds the LTS site and
  reports success while ignoring the commit that triggered it.
- Every loop in this document is bounded by a human noticing. If a step's verification
  fails, stop — don't improvise past a red check.

---

## Estate Certification (`mj test estate-certify`)

Layered certification across `core-mj` (Layer 0), `bizapps-common` (Layer 1), and downstream
BizApps (Layers 2..N) is planned and orchestrated with `mj test estate-certify`:

```bash
# Dry-run plan + SHA-bound receipt (no database mutations)
mj test estate-certify --ref=HEAD --tier=edge --dialects=mssql,postgres \
  --concurrency=4 \
  --manifest-out=./world-manifest.json \
  --receipt-out=./release-cert-receipt.json \
  --dry-run

# Auto-discover OpenApp/BizApp topological levels (0..N) from cloned repos' mj-app.json.
# All referenced upstream dependencies must be cloned into --repos-dir, and each layer needs
# either a certification block in mj-app.json or an entry in --layer-overrides.
mj test estate-certify --ref=HEAD --tier=edge --repos-dir=.. --layer-overrides=./layer-overrides.json --concurrency=4 --dry-run
```

Key contracts:

- **`world-manifest.json`** (`SchemaVersion: 1`): Additive, immutable OpenApp DAG contract recording
  each layer (`AppSlug`, `Version`, `GitSha`, `HasNewCommitsSincePriorEdge`, `DependsOn`), canonical
  fixed-UUID test identities (`Identities`), keyed domain records (`Records`), security expectations
  (`SecurityExpectations`), and UI coverage mappings (`UiCoverageMap`). Every canonical (non-`Scratch`)
  record `Id` and every identity `UserId` **must** be a hardcoded, non-nil **RFC-4122 UUID**
  (`NEWID()`, empty strings, placeholder zero-version UUIDs, and `00000000-0000-0000-0000-000000000000`
  are rejected by `ValidateWorldManifest`), and duplicate UUIDs across distinct non-alias records of
  the same entity are rejected both within a single manifest and across composed layers. Compose layers
  with `ComposeWorldManifests(...)` (rejects duplicate layer conflicts, cross-layer duplicate UUIDs,
  and identity UUID mismatches across layers). Substitute `{{world.*}}` placeholders via
  `ResolveWorldVariables(...)` in tests or `docker/regression/scripts/lib/world-vars.mjs` in Docker
  regression runs (fails closed on unknown tokens when a manifest is provided; substitutes
  `MJ_TEST_VAR_baseUrl`, `TEST_SUITE_NAME`, `TEST_NAMES`, and temp copies of synced regression/extra
  metadata directories without mutating the host bind mount).
- **Provisioning stages, `--skip-provision`, and `--isolate-dbs`**: Unless `--skip-provision` is
  passed (explicitly recorded as `ProvisioningSkipped: true` in the receipt), each layer emits the
  canonical clean-room provisioning stages **from the host root cwd**: `migrate`, `sync-push`
  (primary metadata dir + optional `TestMetadataDirs`, defaulting `core-mj` to include
  `metadata-optional/integration-test`, run against an isolated staged copy that mirrors ancestor
  directories for outward relative `{@include}`/`@file:` references and copies ancestor
  `.mj-sync.json` files so source repos are never mutated), `codegen --skipfiles --skip-commands --no-ai`
  (with an isolated temp `--sql-output-dir` unless supplied by the caller), `app-install` (non-core layers),
  and `rls-reconcile`. Discovery defaults `MigrationsDir` from `mj-app.json`'s `migrations.directory`
  when `certification.migrationsDir` is omitted; if an app layer has no `migrate` step, `app-install`
  always runs **before** `sync-push` so the app schema and tables exist first. For PostgreSQL,
  explicit `MigrationsDir` resolves `<migrationsDir>-pg` (or `MigrationsDirByDialect.postgres`) and
  fails cleanly at plan time if missing. Passing `--isolate-dbs` (or setting a per-layer
  `DbDatabase` / `PG_DATABASE` that differs from `core-mj`) derives distinct database names per
  layer so sibling layers run in parallel, and automatically replays the upstream provisioning chain
  (core `migrate` + `sync-push` + `codegen` from host root, then each upstream app at its verified
  SHA) into the isolated database before the layer's own steps.
- **Per-layer clean-tree, SHA, and `HostBacked` verification**: Every selected layer resolves its
  own 40-hex `HEAD` commit SHA (matching any explicit `CurrentSha`), verifies a clean working tree
  via `git status --porcelain --untracked-files=all` inside `RepoDir`, and fails closed if any
  modified or untracked file exists. A non-core layer without `RepoDir` is rejected on live runs
  unless explicitly marked `HostBacked: true` (indicating it lives in the host MJ repository, in
  which case it is verified against host `HEAD` and clean-tree state). Plan-time errors from
  `BuildEstateCertPlan` write a failed receipt with `VerificationError` so stale passing receipts
  never remain at `--receipt-out`.
- **Topological-level parallelism (`Levels`)**: `mj test estate-certify` discovers BizApp dependencies
  from each repo's `mj-app.json` object map (`Object.keys(manifest.dependencies ?? {})`) via
  `--repos-dir` (combinable with `--layer-overrides` JSON or an optional `certification` block in
  `mj-app.json`, or supplied directly via `--dag-config`) and groups layers into strict topological
  levels (`Levels` in both the `--dry-run` plan and `release-cert-receipt.json`): Level 0 (`core-mj`),
  Level 1 zero-BizApp-dep apps (e.g. `mj-bizapps-common`, `mj-bizapps-sonar`), and Levels 2..N whose
  upstream dependencies are all satisfied. All referenced upstream OpenApp/BizApp dependencies must
  be cloned into `--repos-dir` (discovery fails closed on missing dependencies). Each discovered layer
  resolves its own git `HEAD` commit SHA and `LastEdgeTag` change detection in its `RepoDir`. Step
  working directories follow runtime requirements: all provisioning steps (`migrate`, `sync-push`,
  `codegen`, `rls-reconcile`, `app-install`) always run from the host root cwd, `world-seed` runs in
  `RepoDir`, `integration-tests` and `benchmark` run in `RepoDir` only when `mj.config.cjs` exists
  there (otherwise falling back to the host MJ config root), and `ui-regression` always runs from the
  MJ monorepo root. Independent apps within the same level execute concurrently up to
  `--concurrency <N>` (default `4`), subject to resource isolation: `ui-regression` steps are always
  serialized across layers (because `docker/regression/docker-compose.test.yml` uses fixed project
  `mj-regression` and host ports `11433`, `14000`, `4200`); host-root-writing provisioning steps
  (`sync-push`, `codegen`, `rls-reconcile`, `app-install`) are always serialized on a dedicated
  host-root mutex **in addition to** the DB lock (acquired DB-outer, HostRoot-inner to keep lock
  ordering strictly acyclic) so concurrent siblings on distinct databases never mutate host
  `package.json`, lockfile, `mj.config.cjs`, `angular.json`, generated/synced artifacts, or RLS
  state simultaneously; and DB-mutating steps (`migrate`, `sync-push`, `codegen`, `app-install`,
  `rls-reconcile`, `world-seed`, `integration-tests`, `benchmark`) serialize per effective
  `(DB_PLATFORM, host, port, DB_DATABASE)` target (inheriting process env, treating unknown
  databases as conflicting with same-platform DB steps, while `migrate`, `world-seed`,
  `integration-tests`, and `benchmark` run truly in parallel when each concurrent layer is
  configured with its own `DbDatabase` / `DB_DATABASE`). A strict level
  barrier composes and persists the upstream `world-manifest.json` after every passing level (using a
  run-scoped temp file when `--manifest-out` is omitted), refuses to delete or overwrite any input
  manifest path, deletes any stale `--manifest-out` at the start of a live run, and composes each
  downstream layer's own manifest with upstream into a per-layer file so every step receives both
  upstream and own keys via `WORLD_MANIFEST_PATH` (`ui-regression` always stages a copy into an
  isolated per-layer temp directory so Docker never mounts the repo checkout or `.env`). Any failed,
  skipped, or zero-step layer fails the run and skips all downstream levels.
- **Test retirement status (`CK_Test_Status`)**: The SQL Server and PostgreSQL `CK_Test_Status`
  constraint allows only `('Pending', 'Active', 'Disabled')` — `'Deprecated'` is rejected by
  existing databases. To retire a test without a breaking schema migration or deleting/reusing its
  append-only test ID, set:
  - `Status: "Disabled"`
  - `Configuration.deprecatedReason: "<why this test was retired>"`
  - `Configuration.supersededBy: "<replacement test ID>"` (optional)
- **`noTeardown` throwaway DBs**: Setting `MJ_ESTATE_CERTIFICATION=1` (or `MJ_IT_NO_TEARDOWN=1`, or
  `Configuration.noTeardown: true`) enables `noTeardown` mode. Fail-safe default: `IntegrationTestDriver`
  only sets `ctx.PreserveData = true` and skips `BundleLifecycle.Teardown` (data row deletion) for
  bundles that explicitly separate data cleanup via `BundleLifecycle.ResourceTeardown` or opt in with
  `SupportsPreserveData: true`, recording `teardownSkipped: true` + reason in result metadata.
  Non-data resource and state restoration placed in `BundleLifecycle.ResourceTeardown` (timers,
  LLM/API stubs, env vars, `StartupManager` mode, role/FLS resets, disposable harnesses) **always**
  runs even when `noTeardown` is active; bundles with only a combined `Teardown` continue to run it
  so stubs, timers, and security state never leak.
- **Unchanged-app canary rule**: When comparing each layer against its prior edge tag, apps with no
  new commits receive `ReleaseAction: 'skip-release'` while **always** retaining
  `TestAction: 'run-full-tests'`. An unchanged app is never skipped during certification testing.
- **Tiered benchmarks**: `--bench` schedules `k=2` repetitions for `--tier=edge` and `k=3` for
  `--tier=lts`, invoking `mj test benchmark --suite <name> --db-engine <sqlserver|postgresql>`.
- **`release-cert-receipt.json`**: SHA-256 hash-bound receipt (`ReceiptHash` computed over canonical
  JSON excluding `ReceiptHash`) recording `Ref`, `GitSha`, `Tier`, `Dialects`, `OverallStatus`,
  per-layer actions/results, benchmark config, and UI regression status. Never reports `'passed'`
  unless every planned layer and step actually ran and passed; a missing runner or any `'skipped'`
  step produces `OverallStatus: 'failed'` and a non-zero exit. Written even on partial failure.

CI gating is opt-in and inert by default: `.github/workflows/release-test.yml` contains a commented
`estate-cert` job template (add a `run_estate_cert` dispatch input and set `vars.ESTATE_CERT_ENABLED = 'true'`
when arming it), and `.github/workflows/publish.yml` documents the `ESTATE_CERT_ENABLED` repo variable hook.

---

## Automated Release Train Orchestrator (`scripts/release/release-train.mjs`)

The deterministic Node.js release train orchestrator (`scripts/release/release-train.mjs`, zero external
dependencies) and its GitHub Actions control-plane workflows (`.github/workflows/release-train.yml` and
`.github/workflows/estate-certify.yml`) codify the full release lifecycle into an auditable, resumable
8-step state machine with SHA-256 hash-bound JSON receipts.

### Two-Stage Prep for `Metadata_Sync` & PostgreSQL Migrations

Preflight fails closed whenever files under `metadata/` have changed since the newest `Metadata_Sync` migration or when any SQL Server migration lacks its `migrations-pg/` counterpart. On releases that require `DEPLOYMENT.md` Steps 3–4 (`Metadata_Sync` and PostgreSQL conversion) on the prep branch before freezing `pre-publish-checkpoint.json`, run prep in two stages:

1. **Stage 1 (`--prep-phase cut-only`):** Cuts the prep branch and opens the Draft PR cleanly while warning (not failing) on pending `Metadata_Sync`.
2. **Operator Step:** Run `DEPLOYMENT.md` Steps 3–4 (`Metadata_Sync` + PG migration conversion) on the prep branch and note the resulting commit SHA (`<approved-prep-sha>`).
3. **Stage 2 (`--prep-phase freeze-checkpoint --resume <run-id> --approved-prep-sha <approved-prep-sha>`):** Re-runs preflight strictly (verifying `Metadata_Sync` and PG parity are now clean), confirms `HEAD === <approved-prep-sha>` before invoking `pnpm`/`npm`, bumps versions, freezes `pre-publish-checkpoint.json` (with cryptographic `releaseTreeSha`), and rehearses the back-merge.

### Dry-Run Rehearsal Commands

Always rehearse locally or in CI with `--dry-run` (the default in `release-train.yml`) before executing
any mutating step. Dry-run performs read-only live npm registry validation unless `--offline` is passed:

```bash
# Weekly Edge release train full dry-run rehearsal
node scripts/release/release-train.mjs \
  --mode weekly-edge \
  --line next \
  --dry-run \
  --receipt-dir /tmp/mj-release-receipts

# LTS-First Cyber Fast-Track dry-run (enforces certified production `latest` first;
# Wave #1 owning `latest` executes under Private GitHub Security Advisory embargo)
node scripts/release/release-train.mjs \
  --mode lts-cyber-fast-track \
  --line lts/6.2 \
  --dry-run \
  --receipt-dir /tmp/mj-release-receipts

# Post-embargo Wave #2+ requires explicit prior-wave verification (--verified-prior-waves)
node scripts/release/release-train.mjs \
  --mode lts-cyber-fast-track \
  --line lts/6.1 \
  --verified-prior-waves \
  --dry-run \
  --receipt-dir /tmp/mj-release-receipts

# Simulate a 200/421 mid-publish stall and verify deterministic --resume roll-forward recovery
node scripts/release/release-train.mjs \
  --mode weekly-edge \
  --line next \
  --dry-run \
  --offline \
  --simulate-partial-publish 200/421 \
  --receipt-dir /tmp/mj-release-receipts

node scripts/release/release-train.mjs \
  --mode weekly-edge \
  --line next \
  --dry-run \
  --offline \
  --resume <run-id-from-above> \
  --receipt-dir /tmp/mj-release-receipts
```

### Eight Deterministic Steps

1. **`preflight`** — Verifies git tree/branch hygiene, GitHub App token readiness (fail-closed in
   `.github/workflows/verify-release-app-token.yml`), fast parallel npm package inventory
   (`.github/scripts/validate-npm-packages.sh --strict`, 20-way concurrency + 2-day unseeded
   trusted-publisher expiry warning), the **4-tier Package Visibility Policy**, the `#8482`
   mixed-changeset guard (`scripts/release/lib/mixed-changeset-guard.mjs`), and AI model metadata scans.
2. **`cyber-fast-track-order`** — Runs **before** any branch or PR is created. In
   `lts-cyber-fast-track` mode, enforces strict **LTS-First** release ordering from `release-lines.json`
   (certified `latest` line first, e.g. `lts/6.2`, then maintenance LTS lines `lts/6.1` / `lts/5` in
   parallel via per-line concurrency groups, and Edge cut from `main` + cherry-pick last), refuses
   brand-new npm packages (guaranteed 0 interactive 2FA prompts), and fails closed on Wave #2+ unless
   prior waves are verified via `--verified-prior-waves`.
3. **`cut-and-draft-pr`** — For routine `weekly-edge` releases, cuts `release/vX.Y-edgeN-prep` with
   `--no-track` from the pinned commit and opens the Draft Release PR immediately (via the CI bot GitHub
   App token in `release-train.yml` so `changes.yml` fires at Minute 2 instead of merge time; on LTS
   lines at 0 commits ahead of base, Draft PR creation defers until `prep-version-and-checkpoint` pushes
   the version bump). For `lts-cyber-fast-track` Wave #1 (the line owning `latest`), enforces **Private
   GitHub Security Advisory embargo** — halting live runs at `PRIVATE_PUBLICATION_HANDOFF` with zero
   public branches, PRs, or public branch merges until npm `latest` is published from the private
   publication channel and verified live (resuming post-publish with `--verified-embargo-published`).
   Post-embargo waves use neutral maintenance branch/PR names. Public `release-train.yml` dispatch is
   scoped to routine releases only so embargoed security releases never appear in public workflow logs.
4. **`prep-version-and-checkpoint`** — Runs `changeset version` + lockfile refresh on the prep branch,
   commits the versioned state, and freezes an immutable `pre-publish-checkpoint.json` inventory +
   SHA-256 manifest before the first npm PUT. `publish.yml` verifies pre-bumped checkpoint ancestry so
   protected branches do not need post-upload version commits.
5. **`rehearse-back-merge`** — On `next` (Edge) releases, runs an isolated detached git worktree merge
   rehearsal (`prep -> origin/next`, synthesizing a disposable bump commit in `--dry-run` and failing
   closed on no-op live merges) invoking `ci/back-merge.mjs`, always pruning the temporary worktree.
   Skipped cleanly on `lts/*` maintenance lines (which do not back-merge into `next`).
6. **`publish-reconcile`** — Evaluates **5 orthogonal publish dimensions** (`execution`, `artifacts`,
   `channels`, `git`, `postRelease`) against `pre-publish-checkpoint.json`, live GitHub Actions
   `publish.yml` execution state (`--publish-run-id`, refusing re-publish while `ACTIVE` or `UNKNOWN`),
   a 2-read npm registry quorum probe (verifying existence, dist-tag quorum, tarball `dist.integrity`, and
   `gitHead` provenance), and uploaded `publish.log` artifacts. On a terminal partial publish (e.g.
   200/421 packages uploaded before an `ENEEDAUTH` or runner timeout), `--resume <run-id> --dispatch-publish`
   triggers checkpoint-bound recovery of the remaining unpublished packages from the immutable checkpoint
   SHA — **never re-bumping versions or moving tags** and never permitting `--resume` across
   `--dry-run` / live or mode / line / SHA boundaries.
7. **`estate-matrix-plan`** — Replaces sequential multi-wave downstream cascades with **ONE parallel
   registry-consumer certification matrix** (`.github/workflows/estate-certify.yml`), classifying each
   downstream repository as `pass-through-consumer` (0 republish PRs), `selective-republish` (dirty
   subset ordered topologically with cycle detection), `pinned-other-line` (explicitly accounted for),
   or `template-non-publishable`. Supports `ESTATE_MANIFEST_JSON` secret injection (must be single-line minified JSON via `jq -c .` so GitHub secret masking never masks brace lines) with opaque IDs for
   private downstream inventories.
8. **`release-notes-and-comms`** — Extracts newly consumed changesets from the `.changeset/pre.json`
   delta (zero truncation cap) to generate canonical `releases/v<version>.md` drafts (using neutral
   titles during cyber fast-track) plus ready-to-post Release Chat and Dev Group summaries.

### Key Phase 0 Hardening Controls

- **Per-line `publish.yml` concurrency groups:** Edge publishes and candidate cuts serialize under
  `publish-edge-stream` (preventing stream-close races), while `publish-lts/6.2`, `publish-lts/6.1`,
  `publish-lts/5`, and `publish-seed` run independently in parallel, backed by a bounded rebase-and-retry
  push loop on `release-lines.json`.
- **Streaming `ci/append-release-line.mjs`:** Scans SQL migrations via an O(1)-memory streaming lexical
  scanner (eliminating the 8 MiB buffer cap on large `Metadata_Sync` migrations, including dynamic SQL),
  writes `release-lines.json` atomically, and advances `newest` monotonically.
- **Deterministic `ci/back-merge.mjs`:** Performs 3-way record/key JSON merging on `metadata/**/*.json`
  with `preserve-dirty` default (so `mj sync push --incremental` still pushes unpushed `next` edits on
  the next release) and exact `MetadataSync` SHA-256 checksum computation when regenerating `sync` blocks.
- **4-Tier Package Visibility Policy:** `.github/scripts/seed-new-npm-package.sh` and
  `.github/scripts/validate-npm-packages.mjs` hard-refuse `--access public` and `--provenance` on
  `restricted`, `public-private`, or `workspace-private` packages (with monotonic tier checks so CLI
  flags can never loosen a restricted package).
- **OIDC `npm dist-tag` catch-up:** On npm `>= 11.21.0` / `12.2.0`, `publish.yml` attempts OIDC
  `npm dist-tag` catch-up first before gracefully falling back to the stored dist-tag token (including on
  partial OIDC sweeps), enabling stored write tokens to be retired cleanly once trusted publishers opt
  into `Allow npm dist-tag`.

## Related Guides & Package References

- [Turbo Remote Cache Guide](TURBO_REMOTE_CACHE_GUIDE.md) — Remote build cache accelerating CI and publish workflows
- [Dependency Security Guide](DEPENDENCY_SECURITY_GUIDE.md) — Renovate automation, pinning tiers, and security triage
- [Open App CI/CD & GitHub Rulesets Guide](OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) — Rulesets, required status checks, and release workflows for Open Apps
- [Integration Testing Quickstart](INTEGRATION_TESTING_QUICKSTART.md) — Deterministic and live-model integration verification before release
- [`@memberjunction/open-app` README](../packages/OpenApp/README.md) — Open App packaging and compatibility model
- [`MJAPI CLAUDE.md`](../packages/MJAPI/CLAUDE.md) — Server runtime configuration and startup modes
