# Dependency Security Guide

How MemberJunction and the BizApps / Open App repositories keep third-party dependencies patched
week to week, with as little human review as is safe. Platform moves (Node, Angular, SQL Server,
PostgreSQL) still ride an MJ major. This guide covers everything that happens between majors.

The short version: **automation finds and fixes, a person reviews evidence.** Renovate proposes
and, for the lowest-risk tier, merges updates. A weekly report turns the audit into one row per
package. A gate stops any automated merge that touches something a person must see. MJ's autodev
engine drafts fixes for the worst open package.

## Why a pipeline and not a habit

Measured on 2026-11-29 with `pnpm audit --prod` (`npm audit --omit=dev` for npm-based production hosts):

| Repository | Critical | High | Note |
|---|---|---|---|
| Production host app | 2 | 366 | example downstream host |
| MJ | 9 | 193 | 7 critical **packages**: basic-ftp, convict, protobufjs, proxy-addr, shell-quote, simple-git, tar |
| bizapps-caliber | 5 | 88 | all dependency types |
| bizapps-common | 5 | 68 | all dependency types |

MJ's 451 advisories come from about 54 distinct packages at high or critical, and many of those
clear with one parent bump. Counted by advisory the backlog looks hopeless; counted by package
it is about an hour a week. Nobody had been counting by package, and nothing reported it.

## Where a fix actually lands

Open Apps declare MJ as a peer, and MJ's third-party dependencies are mostly caret ranges (830
caret, 109 exact, at the time of writing). So the version that runs in production is chosen by
the **host's** lockfile, not by MJ's or an Open App's. A fix lands in one of four places:

| Place | What it means | Release needed |
|---|---|---|
| A host lockfile (downstream MJ host apps) | A refresh inside the ranges already declared. Most transitive fixes are this. | No |
| MJ's declared ranges | An exact pin, or a floor too low to exclude the vulnerable version. Lands on `next`, then a `backport lts/X.Y` label for each open line. | An LTS patch |
| A bundled artifact (the Forms and Caliber widgets, Explorer builds, Docker images) | The fix is baked in at build time. | A rebuild |
| A BizApps repository's own lockfile | Mostly CI and development hygiene. | No |

Prioritize in that order. A fix in an Open App's lockfile alone protects that repository's CI and
nothing a customer runs.

## The pieces

| Piece | Where | Does |
|---|---|---|
| Shared Renovate policy | [`renovate/default.json`](../renovate/default.json) | One policy for every repository. Each repository extends it with one line. |
| MJ's Renovate config | [`renovate.json`](../renovate.json) | Extends the policy. Actions stay with Dependabot here. |
| Renovate runner | [`.github/workflows/renovate.yml`](../.github/workflows/renovate.yml) | Runs Renovate self-hosted on GitHub Actions using a dedicated GitHub App token (avoids Mend's 3 GB hosted memory cap). Reusable. |
| Release-age wait | [`pnpm-workspace.yaml`](../pnpm-workspace.yaml) `minimumReleaseAge` | No version resolves until it has been public for three days. [`docs-site/.npmrc`](../docs-site/.npmrc) sets the same wait for the docs site, which installs with npm outside the workspace. |
| Weekly report | [`.github/workflows/dependency-security.yml`](../.github/workflows/dependency-security.yml) | Audit → one row per package → one issue, updated each Monday. Reusable. |
| Dependency PR gate | [`.github/workflows/dependency-pr-gate.yml`](../.github/workflows/dependency-pr-gate.yml) | Decides whether a Renovate PR may merge itself. Reusable. |
| The tool behind both | [`.github/scripts/dependency-security.mjs`](../.github/scripts/dependency-security.mjs) | No dependencies. Its header documents every rule and exit code. |
| Accepted risks | [`.github/dependency-exceptions.json`](../.github/dependency-exceptions.json) | Each with an owner, a reason, and an expiry. |
| The agent | [`autodev`](../autodev/README.md), source `dependency-advisory` | Drafts the smallest fix for the worst open package, with proof. |

## The tiers

| Tier | What | Who decides |
|---|---|---|
| **0** | Dev-dependency minor and patch updates, GitHub Actions digests and minor versions | Merges itself once every check is green, including the Dependency PR gate |
| **1** | Runtime-dependency minor and patch updates (one grouped PR a week), the weekly lockfile refresh, container base images, every security fix | One click, after reading the gate summary |
| **2** | Major versions; identity, crypto, SQL drivers, the sandbox, the HTTP and GraphQL servers; Node, TypeScript, the package manager | A real review. Majors never open a PR until someone ticks them on the Dependency Dashboard |
| Governed | `@memberjunction/*`, `@mj-biz-apps/*`, internal org scopes, Angular, `rxjs`, `zone.js` | Renovate never touches them. They move through each repository's pinning model: bump-pins, the mj-upgrade skill, the Angular platform pin. The weekly report still lists their advisories, marked *governed*. |

Renovate also never edits peer ranges (they are compatibility claims) or `overrides` /
`resolutions` (they record decisions such as the single-copy rule).

The weekly lockfile refresh is Tier 1, not Tier 0. A refresh has no package name or dependency
type, so the Tier 1 and security-sensitive rules cannot match it, and one refresh can move
`express`, `pg`, `mssql` and the other security-sensitive packages inside their declared ranges.
A person approves it after reading the gate summary.

### What makes Tier 0 safe to merge without a person

1. **A three-day release-age wait, in two places.** Compromised releases, such as the 2025 npm
   account takeovers, are usually found and pulled within days. Renovate waits three days before
   proposing a version (`minimumReleaseAge`). But Renovate only ages the dependency it updates:
   the versions a refresh resolves underneath it are held back only by the package manager. So
   pnpm's `minimumReleaseAge: 4320` is set too, and the gate fails a lockfile change in any
   repository that does not set it.
2. **The gate fails, and Renovate waits for a person, when:**
   - a governed package moved. In an Open App, a refresh can float `@memberjunction/*` inside its
     caret range, which is an MJ upgrade nobody asked for;
   - a package name appears that the lockfile never had. This is how event-stream 3.3.6 shipped
     its payload in 2018: it added `flatmap-stream` as a new dependency;
   - the package manager sets no release-age wait.
   A person who has looked adds the `deps:reviewed` label, the gate re-runs and passes.
3. **Every check, not only the required ones.** `platformAutomerge: false` makes Renovate itself
   check that the whole branch is green before it merges.
4. **Install scripts stay off.** `onlyBuiltDependencies` already allowlists the few packages
   allowed to run a build script.

## Exceptions

An advisory that cannot be fixed yet, or whose vulnerable code is not reachable, goes in
`.github/dependency-exceptions.json`:

```json
{
  "exceptions": [
    {
      "advisory": "GHSA-xxxx-xxxx-xxxx",
      "package": "vitest",
      "reason": "Dev-only test runner; the UI server it exposes never runs in CI or production.",
      "owner": "github-login",
      "expires": "2027-02-28"
    }
  ]
}
```

- **An exception lasts at most 180 days.** After it expires the report fails until someone fixes
  the package or writes a new reason. Accepting a risk is a decision to make again, not once.
- **The owner is a person.** The autodev agent never writes an exception.
- **An exception that matches nothing is reported for removal.**
- pnpm's own `auditConfig.ignoreGhsas` is not used, because it records no owner, reason or expiry.

## The weekly routine

| When | What | Who |
|---|---|---|
| Monday before 06:00 Central | Renovate opens the week's grouped PRs. Tier 0 merges itself through the day as checks pass. | Renovate |
| Monday 05:17 Central | The report updates the **Dependency security report** issue in each repository. | Workflow |
| Monday | Work the report issue top down; approve the Tier 1 PRs; triage the Dependency Dashboard. Budget 30 to 60 minutes. | The person on **dependency duty**, rotating weekly |
| Within 72 hours | A critical advisory in code that ships and can be reached. Renovate opens security fixes immediately, without the wait. The PR also adds the fixed version to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`, so pnpm's own wait does not block the lockfile update. Remove that entry once the version is three days old. | The person on duty |
| Monthly | Tick the non-security majors worth taking on the Dependency Dashboard, so the next MJ major is not a cliff. | The person on duty |

On a Tier 1 PR:
- **A runtime `dependencies` change in a published package needs a `patch` changeset.** Add it
  before merging. Lockfile and dev-dependency changes change nothing a consumer installs, so they
  carry none.
- **A security fix also needs a `backport lts/X.Y` label** for each open release line, so it
  reaches what hosts install.

## The autodev source

`dependency-advisory` runs inside MJ's [autodev](../autodev/README.md) engine like any other
source, and only drafts PRs. The full procedure is in
[`/autodev-tick`](../.claude/commands/autodev-tick.md). Each tick:

1. Takes the worst package in the report that is not governed and has no exception.
2. Applies the smallest fix that works, in this order:
   - a lockfile update inside the existing ranges;
   - a raised floor on the direct dependency that pulls the package in;
   - a scoped override, with a removal note.
3. Proves the fix the same way as break-the-fix: the package is gone from the report with the
   fix, back without it, and gone again.
4. Runs the lockfile gate, and the build and tests of every package whose resolution changed.
5. Logs `blocked` and leaves the decision to a person when the only fix is a major version or no
   fix exists.

## Adopting this in another repository

One pull request per repository, cut from `next`:

1. **`renovate.json`** at the root:
   ```json
   { "$schema": "https://docs.renovatebot.com/renovate-schema.json", "extends": ["local>MemberJunction/MJ//renovate/default"] }
   ```
   `ignorePaths` is replaced, not merged, so a repository that sets it restates the defaults (see MJ's `renovate.json`).
2. **The release-age wait.**
   - pnpm: add to `pnpm-workspace.yaml`:
     ```yaml
     minimumReleaseAge: 4320
     minimumReleaseAgeExclude:
       - '@memberjunction/*'
       - '@mj-biz-apps/*'
       # - '@your-org/*'  # optional: exclude your organization's internal npm scopes
     ```
     `bizapps-collaboration` and `bizapps-community` already carry exclude lists for exact MJ edge versions, but set no wait.
   - npm: `min-release-age=3` in `.npmrc`. npm 11.10 or later enforces it; older versions ignore it with a warning, so also set `"constraints": { "npm": "11.21.3" }` in `renovate.json`, as MJ does for `docs-site`. Copy two more things from MJ's `renovate.json` with it. The first is the `packageRules` entry that turns off `renovate-config` for `tool-constraint`: without it Renovate looks up the `npm` package itself in the registry on every run, a 26 MB download that timed out for MJ and ended the whole run. The second is the `customManagers` entry, so Renovate proposes newer npm versions from the `npm/cli` GitHub releases instead. Use one exact version, 11.10.0 or later, never a range. Without the `.npmrc` line, the gate hands every lockfile change in that repository to a person, which is the right answer for a production host application.
3. **Caller workflows**, `.github/workflows/dependency-security.yml` and `.github/workflows/renovate.yml`:
   ```yaml
   # .github/workflows/dependency-security.yml
   name: Dependency security
   on:
     schedule:
       - cron: '17 11 * * 1'
     workflow_dispatch:
     pull_request:
       types: [opened, synchronize, reopened, labeled, unlabeled]
       paths: ['pnpm-lock.yaml', 'package-lock.json', '**/pnpm-lock.yaml', '**/package-lock.json']
   jobs:
     report:
       if: github.event_name != 'pull_request'
       uses: MemberJunction/MJ/.github/workflows/dependency-security.yml@next
       permissions:
         contents: read
         issues: write
     gate:
       if: github.event_name == 'pull_request'
       uses: MemberJunction/MJ/.github/workflows/dependency-pr-gate.yml@next
   ```
   ```yaml
   # .github/workflows/renovate.yml
   name: Renovate
   on:
     schedule:
       - cron: '17 */4 * * *'
       - cron: '17 10 * * 1'
     workflow_dispatch:
   jobs:
     renovate:
       uses: MemberJunction/MJ/.github/workflows/renovate.yml@next
       with:
         app-id: ${{ vars.RENOVATE_APP_ID }}
       secrets:
         RENOVATE_APP_PRIVATE_KEY: ${{ secrets.RENOVATE_APP_PRIVATE_KEY }}
         # NPM_TOKEN: ${{ secrets.NPM_TOKEN }} # include a read-only token if the repo consumes private npm scopes
   ```
   Pass only the needed secrets by name (avoid `secrets: inherit`, especially when referencing `@next`). `@next` means a policy change in MJ reaches every repository at once. Pin a commit SHA instead if a repository must not change under it.
4. **Settings, done by an org or repository admin:**
   - install the `memberjunction-renovate` GitHub App on **selected repositories only** (just the ones adopting Renovate — external organizations should create their own App) and set `RENOVATE_APP_ID` (variable) + `RENOVATE_APP_PRIVATE_KEY` (secret), plus a read-only `NPM_TOKEN` if the repository uses private npm scopes;
   - keep Dependabot **alerts** on, because Renovate reads them;
   - turn Dependabot **security updates** off, so the two bots do not open duplicate PRs.
5. **Decide whether Tier 0 may merge without a review** (next section). Until then, Tier 0 PRs
   wait for one approval like everything else, which still saves the reading.

Suggested order, from where code runs in production to where it does not:
1. Primary production host application;
2. MJ (this repository);
3. Other downstream host apps;
4. The BizApps repositories.

## Decisions this needs from people

- **Merge rights for Renovate.** A ruleset that requires an approving review stops Tier 0 from
  merging itself. On MJ `next`, `next-protect` requires one, and its only bypass actor is the
  release App. That App is deliberately barred from merging PRs: an identity that both opens and
  merges is a direct write. See `.github/scripts/check-app-token-no-merge.mjs`. Letting
  `memberjunction-renovate` merge is the same trade made on purpose, for Tier 0 only, behind the
  gate. Make it per repository, or not at all.
- **Who is on dependency duty**, and the rotation.
- **`fail-on` for the weekly report.** It starts at `none`, so the existing backlog reports
  rather than turning every run red. Raise it to `critical` once the critical rows are cleared,
  so new criticals fail loudly.

## Troubleshooting

| Symptom | Cause |
|---|---|
| The report step exits 2 and the issue is not updated | The audit did not run: a registry outage, a missing lockfile, or a zero-dependency scan. By design, a scan that inspected nothing never reports clean. |
| `ERR_PNPM_NO_MATURE_MATCHING_VERSION` on `pnpm add` or `pnpm update` | Nothing in range is three days old yet. For a same-day security fix, add that one package to `minimumReleaseAgeExclude` in the same PR. Renovate's security PRs do this for the package they update (`toolSettings.pnpmMinimumReleaseAgeExcludeSecurityUpdates`), but not for new versions the fix pulls in underneath it; add those by hand if the PR shows a lockfile error. |
| `pnpm add` installed an older version than the newest | The newest is younger than three days, and pnpm took the newest one old enough, with no warning. |
| `Lockfile matches package.json` fails on "Every tarball dependency carries an integrity hash" | pnpm wrote a tarball dependency's lockfile entry without its hash. It does that on a `--lockfile-only` run when the store already holds the tarball from an earlier one, which is how Renovate runs. Restore the entry from the base branch. A dependency that is only published as a tarball belongs in [`vendor/`](../vendor/README.md), where pnpm computes the hash from the file every time. |
| A Renovate run succeeds but creates and rebuilds nothing; its log ends with `External host error causing abort` | A registry request failed and Renovate gave up on the whole repository. If the URL in the log is `registry.npmjs.org/npm`, Renovate is looking up the npm package for `constraints.npm` in `renovate.json`: restore the `packageRules` entry that turns off `renovate-config` for `tool-constraint`, and keep the constraint an exact version. For any other package the download ran past the request timeout; the log shows how long it took. Two things keep that rare: the `hostRules` entry in `renovate.json` gives `registry.npmjs.org` three minutes, not one, and `renovate.yml` keeps Renovate's package cache between runs so only packages that changed are downloaded again. Check that the run's `Restore Renovate's package cache` step found a cache, then run it again. The first run of each ISO week starts without one, because the cache is reset weekly to keep it small. Do not set `abortOnError` to `false`: Renovate would then close the open pull request for a package whose lookup failed. |
| A Renovate PR is green but has not merged | It is Tier 1 or 2; or a ruleset requires a review; or Renovate has not run since the checks finished. |
| A Renovate PR is behind `next` and Renovate has not rebuilt it | By design. Renovate rebuilds a Tier 1 or Tier 2 PR only when it conflicts, because each rebuild runs the full CI suite. Tick the rebase box in the PR body and it is rebuilt on the next run. Tier 0 PRs are kept current so they can merge themselves. |
| A Dependency Dashboard checkbox was ticked but no PR opened yet | Renovate runs on a 4-hour schedule; wait for the next run or trigger `Renovate` manually via `workflow_dispatch`. |
| A governed package shows in the report | It is fixed through its pinning model (an MJ, Open App or Angular upgrade), not by Renovate. |

---

## Related Guides & Package References

- [Release Engineering Runbook](RELEASE_ENGINEERING_RUNBOOK.md) — Release flow, publish rails, and branch governance
- [Open App CI/CD & GitHub Rulesets Guide](OPEN_APP_CI_CD_AND_RULESETS_GUIDE.md) — PR checks, rulesets, and automated Renovate/CI alignment
- [Turbo Remote Cache Guide](TURBO_REMOTE_CACHE_GUIDE.md) — Build caching across CI workflows
- [Integration Testing Quickstart](INTEGRATION_TESTING_QUICKSTART.md) — Running deterministic and live integration checks
- [`@memberjunction/open-app` README](../packages/OpenApp/README.md) — Open App packaging and dependency pinning model
- [`MJAPI CLAUDE.md`](../packages/MJAPI/CLAUDE.md) — Server runtime packaging and configuration notes
