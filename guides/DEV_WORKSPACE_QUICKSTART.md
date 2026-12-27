# Dev Workspace Quickstart — `mj dev workspace`

**One sentence:** `mj dev workspace` turns a plain folder of sibling repo clones (MJ + any Open App repos) into one pnpm workspace, so an edit in any repo is live in every other repo in about a second — with nothing committed to any repo.

This is the practical setup guide. The normative spec (what the generator MUST do and why) is
[`OPEN_APP_WORKSPACE_LINKING_SPEC.md`](OPEN_APP_WORKSPACE_LINKING_SPEC.md).

## Availability

The command lives in `@memberjunction/cli` on `next` (merged 2026-08-14). Until the next edge
release ships it, run it **from an MJ source checkout** — that works today and is the flow below.
Once the edge release is out, a global `npm i -g @memberjunction/cli@edge` gives you the same
commands as plain `mj dev workspace ...`.

## Prerequisites

- Node 20+ with corepack enabled (`corepack enable`) — pnpm versions are pinned per repo and the
  generated workspace pins its own; corepack fetches them automatically.
- `gh auth login` (the app repos are private).

## Setup (one time, ~10 minutes)

1. **Make a plain parent folder.** Not a git repo — the generator refuses a git-repo-root parent
   on purpose. Sibling clones go inside it:

   ```bash
   mkdir ~/dev/mj-workspace && cd ~/dev/mj-workspace
   git clone -b next https://github.com/MemberJunction/MJ.git
   gh repo clone MemberJunction/bizapps-common     # default branch is main — that's correct
   gh repo clone MemberJunction/bizapps-tasks -- -b next
   # ...any other member repos you want linked
   ```

2. **Bootstrap-build MJ once** (you need the CLI before the workspace exists):

   ```bash
   cd MJ && pnpm install && pnpm run build && cd ..
   ```

3. **Generate the workspace.** From the parent folder:

   ```bash
   node MJ/packages/MJCLI/bin/run.js dev workspace
   ```

   It detects members (anything with `mj-app.json`, `@mj-biz-apps/*` packages, or the MJ monorepo
   itself), writes three files at the parent (`pnpm-workspace.yaml`, `package.json`, `.npmrc`)
   plus a `.mj-dev-workspace.json` sentinel, then runs the install. There is no parent
   `turbo.json`: each member keeps its own, and a regenerate moves one an earlier version wrote
   to `turbo.json.bak`.

   When it offers to **remove members' own standalone installs, say yes** — the MJ clone's
   `node_modules` from step 2 must be replaced by the workspace install, or MJ's code resolves
   against a second package store (split singletons, baffling type errors). This is the most
   common first-run mistake; the prompt (and `--clean-members`) exists because of it.

4. **Build everything from the parent** and check health:

   ```bash
   pnpm run build          # every member package, in dependency order, one at a time
   node MJ/packages/MJCLI/bin/run.js dev workspace status
   ```

## Daily loop

- Edit code in any member repo. Build just that package from the parent:
  `pnpm --filter <package-name> run build`. Consumers see it immediately via workspace links.
- `... dev workspace status` any time you're unsure of workspace health — it names problems and fixes.
- Set `MJ_DEV_WORKSPACE_DIR=/path/to/parent` in your shell profile to run the commands from
  anywhere without `--dir`.

## What the generator handles for you (v2)

- **Member globs** come from each repo's own `pnpm-workspace.yaml` — nested package layouts work.
- **MJ's `overrides` and `patchedDependencies` are hoisted** to the parent (patch paths re-rooted),
  so pnpm doesn't silently re-resolve hundreds of packages away from MJ's committed lockfile.
- **Versions are pinned from each member's committed lockfile** (exact, per-major) — the workspace
  reproduces what each repo's own CI installs instead of re-floating to latest.
- Genuine version conflicts between members are **reported, not hidden** (highest committed
  version wins; the report names every declaring package).

### Open App client packages

Every entry in a member's `mj-app.json` `packages.client[]` **and** `packages.shared[]` is
registered in the generated parent `package.json` as `dependencies` at `workspace:*`, **at every
role**. That set is not a choice — it mirrors the host exactly: `GetClientPackagesFromManifest`
builds `dynamicPackages.client` as `[...client, ...shared]` with no role filter, and
`mj codegen manifest --open-app-client-bootstrap` turns every entry there into an import in the
shell's *generated* class-registrations manifest. Anything narrower leaves a package the shell
imports and nothing declares, so pnpm never links it. (`packages.server[]` is excluded: it goes to
`dynamicPackages.server`, a Node process that resolves importer-relative, not from the vite root.)

It is also deliberate over-linking: a package is linked whether or not a host has registered it,
because linking and registration are independent
([`OPEN_APP_WORKSPACE_LINKING_SPEC.md`](OPEN_APP_WORKSPACE_LINKING_SPEC.md) §17) — an unregistered
package resolves but does not load.

If one of those packages declares a peer your app shell does not, the generator **warns and names
it with the version the parent already pins**; it does not add it for you. Declare it in the
shell's own `package.json`, the way MJExplorer declares `@angular/service-worker` and
`@angular/elements`. An Angular dev server externalizes `@angular/*` and resolves it from the
**vite root** (the shell), so a copy in the library's own `node_modules` is never consulted — which
is why this fails at page load with a completely green build.

`mj dev workspace doctor` also verifies **workspace globs**: it checks that the parent
`pnpm-workspace.yaml` effectively selects every included member's packages and nested globs (and
carries its negations), failing if a stale parent is missing newly added nested globs or retains a
stale exclusion that drops required member packages. Equivalent positive globs (such as
`MJ/packages/**`) are accepted.

`mj dev workspace doctor` fails when a **member's** declared client package is not linked at the
parent. A package declared by a repo that is not a workspace member is ignored (it can never be
linked — that is what excluding it means), and the check skips entirely until `pnpm install` has
run at the parent, since linkage is the install's output rather than the generator's.

Doctor also reads build output. Linking a member package links its source folder, so a package that
was never built, or was edited after its last build, installs cleanly and fails only when Explorer
loads it (a missing export, or "No form is registered for …"). For every member package with a
`build` script and a `src/` folder, doctor FAILS when its entry file (`main`, else `module`, else
the `exports` root; `dist/` when none is declared) does not exist, and WARNS when a `src/` file is
newer than everything in the output folder. Test files do not count. Rebuild with
`pnpm --filter <package> run build` at the parent.

### Explorer's prebundle exclude

Explorer's Vite dev server pre-bundles dependencies into a cache, so a linked package rebuilt by
`pnpm run watch` is served stale unless its scope is in `serve.options.prebundle.exclude` in the
shell's `angular.json`. MJ commits `@memberjunction/*` there. On join, `mj dev workspace` adds the
npm scopes of the packages the other members link (`@mj-biz-apps/*`, ...) to every enumerated app
shell that already has that list, and records the additions in `.mj-dev-workspace.json`. `status`
and `doctor` list them (doctor warns if one went missing, e.g. after a `git checkout` of the file),
a re-join drops the scopes of members that left, and `clean` removes exactly the recorded entries,
leaving the file as it was. Do not commit the change: CI's guards job (and `npm run check:guards`)
fails any committed `angular.json` whose exclude holds anything but `@memberjunction/*`. An
`angular.json` with comments is not edited; the command names it so you can add the scope by hand.

## Recovery

Someone (or an IDE) ran `npm install` / `pnpm install` **inside** a member repo? `status` will flag
it loudly (`STANDALONE INSTALL: <member> ...`). Fix:

```bash
node MJ/packages/MJCLI/bin/run.js dev workspace --force --clean-members
```

## Teardown

```bash
node MJ/packages/MJCLI/bin/run.js dev workspace clean
```

Removes only the generated parent files (sentinel-verified — it refuses to delete a workspace it
didn't generate unless you `--force`) and takes the recorded prebundle-exclude entries back out of
the shell's `angular.json`. That file is the one member file the workspace edits; everything else in
the member repos is untouched. The workspace never commits anything to any repo.

## Gotchas

| Symptom | Cause / fix |
|---|---|
| Generator refuses to run | The parent is a git repo root. Use a plain folder of sibling clones. |
| A member won't build from its own directory | The repo is still npm-pinned (`packageManager: npm@...`) — corepack refuses pnpm there. Build it from the parent with `pnpm --filter <pkg> run build`. The pnpm migration (in progress across the app repos) removes this. |
| Split singletons / two copies of `@angular/core` / weird type mismatches | A member has its own standalone install — see Recovery above. |
| Peer-dependency warnings at install | Expected while app repos' `^5.x` MJ peers meet a `6.x` source checkout; era-based comparison is the planned fix. Warnings, not errors. |
| Existing parent files in the way | The generator never overwrites without `--force`, and `--force` writes `.bak` copies first. |

---

## Related Guides & Package References

- [Open App Workspace Linking Specification](OPEN_APP_WORKSPACE_LINKING_SPEC.md) — Normative spec for multi-repo Open App workspace linking
- [Dynamic Package Loading Guide](DYNAMIC_PACKAGE_LOADING_GUIDE.md) — Loading linked and published packages at runtime
- [`packages/OpenApp/README.md`](../packages/OpenApp/README.md) — Open App tooling and package structure
- [`packages/MJCLI/README.md`](../packages/MJCLI/README.md) — `mj dev workspace` CLI commands
