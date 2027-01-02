# @memberjunction/cli-core

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [ff750f8]
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/dynamic-packages@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- Updated dependencies [d0ba4d4]
- Updated dependencies [e778978]
- Updated dependencies [077e75d]
- Updated dependencies [40bc8ae]
- Updated dependencies [bdff0b8]
- Updated dependencies [71607a5]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [fd45e9d]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [a9aeb09]
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/dynamic-packages@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [1e799b1]
- Updated dependencies [19cfc3a]
- Updated dependencies [15b8d88]
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/dynamic-packages@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/dynamic-packages@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [0d6674c]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [7ba0ca6]
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/dynamic-packages@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- @memberjunction/dynamic-packages@6.3.0-edge.4
- @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [00cb061]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/dynamic-packages@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [d635ec5]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/dynamic-packages@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [2d938cf]
- Updated dependencies [2b4969f]
- Updated dependencies [6ea73e6]
- Updated dependencies [ce32cbf]
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/dynamic-packages@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 16ac431: Fix dynamic imports that break under pnpm (#3741). SearchEngine declares `@elastic/elasticsearch` and `@huggingface/transformers` as optional dependencies and its load errors no longer tell users to add them to their own project. MJServer now logs which resolver module failed to load. Plugin, check-module, AI driver and realtime-bridge native addon names that come from configuration load through `ImportFromHost`, so a package installed by the host application resolves; AIEngine skips the import when the driver class is already registered. A new `check:dynamic-imports` guard fails on a dynamic import of a package the importing package does not declare.
- Updated dependencies [03bb8b6]
- Updated dependencies [31cc053]
- Updated dependencies [6fd9fb7]
- Updated dependencies [5c4fa7c]
- Updated dependencies [7ace3ee]
- Updated dependencies [c889b72]
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/dynamic-packages@6.3.0-edge.0

## 6.2.0

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [709de1a]
- Updated dependencies [dfe40a4]
- Updated dependencies [29b16ee]
- Updated dependencies [81aea34]
- Updated dependencies [59e32e0]
- Updated dependencies [4283a82]
- Updated dependencies [914e6ff]
- Updated dependencies [2274f42]
- Updated dependencies [80905a1]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [4d647e6]
- Updated dependencies [17a4137]
- Updated dependencies [36a3f9e]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/global@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [59e32e0]
  - @memberjunction/global@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [29b16ee]
- Updated dependencies [4283a82]
- Updated dependencies [4ef13d6]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
  - @memberjunction/global@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- Updated dependencies [709de1a]
- Updated dependencies [914e6ff]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [5b41d48]
  - @memberjunction/global@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [81aea34]
- Updated dependencies [2274f42]
- Updated dependencies [17a4137]
  - @memberjunction/global@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [25f7b82]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/global@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [dfe40a4]
  - @memberjunction/global@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [4d647e6]
  - @memberjunction/global@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- Updated dependencies [80905a1]
  - @memberjunction/global@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Patch Changes

- 574008d: Make the `mj` CLI agent-first, following the model the ElevenLabs CLI adopted.

  **Prompting now follows the terminal.** A command prompts when stdin and stdout are both
  TTYs — so nothing changes for a human — and does not when either is piped, when a CI
  environment variable is set, or when `TERM=dumb`. In those cases a command that needs a
  value it wasn't given fails immediately naming the flag that supplies it, instead of
  blocking on stdin forever. Previously `mj sync init` had four prompts and no escape flags
  at all, and `mj install --legacy` had two dozen; both hung an agent indefinitely. Override
  the detection with the global `--interactive` / `--no-interactive`, or pin it for a session
  with `MJ_CLI_INTERACTIVE`.

  **Output follows the pipe.** With no explicit `--format`, a non-TTY stdout resolves to
  `json` and all decorative chrome (banner, spinners, color) is suppressed — no flag
  required. `MJ_CLI_FORMAT` pins the format for a shell session.

  **One `--format` spelling CLI-wide.** `mj test *` (`console|json|markdown`) and `mj ai *`
  (`compact|json|table`) now also accept the canonical `--format text|json|md`. Every
  existing value keeps working, and an explicit legacy value still wins over inference.

  **`mj usage` covers the whole CLI.** The tier-1 domain map went from 3 domains to 23, and
  every domain now has a `mj <domain> usage` page. Entries for commands that aren't
  `BaseCLIPlugin` plugins are derived from oclif's own manifest at runtime, so they cannot
  drift; only the per-domain runtime budget is hand-maintained.

  **Richer result envelope.** `MJCLIResult` now carries a `version` field (stamped on every
  serialized result) and `MJCLIResultError` gains machine-readable `code` and actionable
  `suggestion` fields. JSON output is compact when piped and pretty on a terminal.

  Behavioral change: a command that used to prompt when spawned or piped now fails with an
  actionable error instead of hanging. Interactive use at a terminal is unchanged.
  `mj sync init` gains `--setup-entity`, `--entity`, `--dir`, and `--overwrite` to make it
  fully scriptable.

- 64bc5dc: New `mj dev workspace` command set: generates the four parent files of the multi-repo Open App dev workspace (`pnpm-workspace.yaml`, `.npmrc`, `package.json`, `turbo.json`) reproducing the manual setup it replaces, with sibling-repo member detection (+ include/exclude), an opt-out `pnpm install` step, a `status` subcommand, and never-overwrite-silently protection (`--force` writes `.bak` backups). App registration into a running host is deliberately out of scope for this MVP.

  Generation also writes a `.mj-dev-workspace.json` sentinel manifest at the parent — the `generatedBy` marker, the files written, and the member repo names, with no timestamp so regenerating an unchanged workspace is byte-identical. `mj dev workspace clean` uses it as proof of ownership: it removes exactly the workspace residue (the four files, the sentinel, `pnpm-lock.yaml`, `node_modules`) and refuses to touch a parent whose sentinel is missing or not ours unless given `--force`, so a hand-made workspace can't be torn down by accident. `--dry-run` lists what would go without deleting, `.bak` backups are always kept, absent paths are reported as already gone rather than failing, and `status` now reports whether a sentinel is present.

  All three commands bind `--dir` to the `MJ_DEV_WORKSPACE_DIR` environment variable, so a shell that exports it once can drive generate/status/clean without repeating the path; an explicit `--dir` still wins, and `status` reports which of flag, environment, or default supplied the directory it used.

  `mj dev usage` joins the progressive-disclosure surface: `dev` now appears in `mj usage`, and the tier-2 command documents each dev command's flags, examples, and runtime expectations — including the rules an agent would otherwise have to guess (the parent must be a plain directory rather than a git repo root, how members are detected, what the sentinel gates, and that a shell declares its own auth-SDK peers). Because the dev commands are plain oclif commands that must stay bootstrap-free rather than `BaseCLIPlugin` plugins, `@memberjunction/cli-core` gains `CLIPluginRegistry.RegisterUsage()` so a command shipping inside the CLI can declare usage without being plugin-backed; plugin-declared usage still wins on a key collision.

  The generated `.npmrc` carries no `public-hoist-pattern[]` block. The 78-entry hoist set the manual setup carried was written for the npm-hoisted era; an attribution audit of all 78 entries against the monorepo found none that still needs hoisting — every package an MJ library imports is declared by that library, and every third-party peer relationship in the set is satisfied by a real declaration, because pnpm's strict layout forced those fixes during the pnpm conversion. The only residue is the auth SDK family, which MJ correctly exposes as `peerDependencies` of `@memberjunction/ng-auth-services` because the choice of provider belongs to the shell; the command now prints that as guidance instead of hoisting the whole family.

- Updated dependencies [834f8d7]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [1940a4d]
- Updated dependencies [a5f92d2]
- Updated dependencies [cefc302]
- Updated dependencies [080f4cd]
- Updated dependencies [be0bdb2]
- Updated dependencies [48ff99f]
- Updated dependencies [23c2521]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [1bd9674]
- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [7fcdc2d]
  - @memberjunction/global@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- Updated dependencies [197fdf8]
  - @memberjunction/global@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 574008d: Make the `mj` CLI agent-first, following the model the ElevenLabs CLI adopted.

  **Prompting now follows the terminal.** A command prompts when stdin and stdout are both
  TTYs — so nothing changes for a human — and does not when either is piped, when a CI
  environment variable is set, or when `TERM=dumb`. In those cases a command that needs a
  value it wasn't given fails immediately naming the flag that supplies it, instead of
  blocking on stdin forever. Previously `mj sync init` had four prompts and no escape flags
  at all, and `mj install --legacy` had two dozen; both hung an agent indefinitely. Override
  the detection with the global `--interactive` / `--no-interactive`, or pin it for a session
  with `MJ_CLI_INTERACTIVE`.

  **Output follows the pipe.** With no explicit `--format`, a non-TTY stdout resolves to
  `json` and all decorative chrome (banner, spinners, color) is suppressed — no flag
  required. `MJ_CLI_FORMAT` pins the format for a shell session.

  **One `--format` spelling CLI-wide.** `mj test *` (`console|json|markdown`) and `mj ai *`
  (`compact|json|table`) now also accept the canonical `--format text|json|md`. Every
  existing value keeps working, and an explicit legacy value still wins over inference.

  **`mj usage` covers the whole CLI.** The tier-1 domain map went from 3 domains to 23, and
  every domain now has a `mj <domain> usage` page. Entries for commands that aren't
  `BaseCLIPlugin` plugins are derived from oclif's own manifest at runtime, so they cannot
  drift; only the per-domain runtime budget is hand-maintained.

  **Richer result envelope.** `MJCLIResult` now carries a `version` field (stamped on every
  serialized result) and `MJCLIResultError` gains machine-readable `code` and actionable
  `suggestion` fields. JSON output is compact when piped and pretty on a terminal.

  Behavioral change: a command that used to prompt when spawned or piped now fails with an
  actionable error instead of hanging. Interactive use at a terminal is unchanged.
  `mj sync init` gains `--setup-entity`, `--entity`, `--dir`, and `--overwrite` to make it
  fully scriptable.

- Updated dependencies [1940a4d]
- Updated dependencies [23c2521]
  - @memberjunction/global@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [4586215]
- Updated dependencies [a5f92d2]
  - @memberjunction/global@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- 64bc5dc: New `mj dev workspace` command set: generates the four parent files of the multi-repo Open App dev workspace (`pnpm-workspace.yaml`, `.npmrc`, `package.json`, `turbo.json`) reproducing the manual setup it replaces, with sibling-repo member detection (+ include/exclude), an opt-out `pnpm install` step, a `status` subcommand, and never-overwrite-silently protection (`--force` writes `.bak` backups). App registration into a running host is deliberately out of scope for this MVP.

  Generation also writes a `.mj-dev-workspace.json` sentinel manifest at the parent — the `generatedBy` marker, the files written, and the member repo names, with no timestamp so regenerating an unchanged workspace is byte-identical. `mj dev workspace clean` uses it as proof of ownership: it removes exactly the workspace residue (the four files, the sentinel, `pnpm-lock.yaml`, `node_modules`) and refuses to touch a parent whose sentinel is missing or not ours unless given `--force`, so a hand-made workspace can't be torn down by accident. `--dry-run` lists what would go without deleting, `.bak` backups are always kept, absent paths are reported as already gone rather than failing, and `status` now reports whether a sentinel is present.

  All three commands bind `--dir` to the `MJ_DEV_WORKSPACE_DIR` environment variable, so a shell that exports it once can drive generate/status/clean without repeating the path; an explicit `--dir` still wins, and `status` reports which of flag, environment, or default supplied the directory it used.

  `mj dev usage` joins the progressive-disclosure surface: `dev` now appears in `mj usage`, and the tier-2 command documents each dev command's flags, examples, and runtime expectations — including the rules an agent would otherwise have to guess (the parent must be a plain directory rather than a git repo root, how members are detected, what the sentinel gates, and that a shell declares its own auth-SDK peers). Because the dev commands are plain oclif commands that must stay bootstrap-free rather than `BaseCLIPlugin` plugins, `@memberjunction/cli-core` gains `CLIPluginRegistry.RegisterUsage()` so a command shipping inside the CLI can declare usage without being plugin-backed; plugin-declared usage still wins on a key collision.

  The generated `.npmrc` carries no `public-hoist-pattern[]` block. The 78-entry hoist set the manual setup carried was written for the npm-hoisted era; an attribution audit of all 78 entries against the monorepo found none that still needs hoisting — every package an MJ library imports is declared by that library, and every third-party peer relationship in the set is satisfied by a real declaration, because pnpm's strict layout forced those fixes during the pnpm conversion. The only residue is the auth SDK family, which MJ correctly exposes as `peerDependencies` of `@memberjunction/ng-auth-services` because the choice of provider belongs to the shell; the command now prints that as guidance instead of hoisting the whole family.

- Updated dependencies [834f8d7]
- Updated dependencies [cefc302]
- Updated dependencies [be0bdb2]
- Updated dependencies [f5ec13b]
- Updated dependencies [1bd9674]
  - @memberjunction/global@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [080f4cd]
- Updated dependencies [48ff99f]
- Updated dependencies [de343b5]
  - @memberjunction/global@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [9c07270]
  - @memberjunction/global@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [c1f2d3d]
  - @memberjunction/global@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [5396d90]
  - @memberjunction/global@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [9f6aa87]
  - @memberjunction/global@5.43.0

## 5.42.0

### Patch Changes

- 34152e1: Pluggable mj CLI with AI agent and automation friendly output: new cli-core package (BaseCLIPlugin + runtime host), json formatting for machine readable output and two tier progressive disclosure. with per-command runtime/timeout hints, and a fix for sync/push/pull hanging on DB-pool teardown after emitting results
- Updated dependencies [0fa3cbc]
  - @memberjunction/global@5.42.0
