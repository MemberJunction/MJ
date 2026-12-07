/**
 * Shared types for the `mj dev workspace` generator.
 *
 * The generator creates the three ephemeral files that join sibling repo checkouts
 * into a single pnpm workspace at their common parent directory:
 * `pnpm-workspace.yaml`, `.npmrc`, `package.json`.
 *
 * The generated contents reproduce the manual setup this command replaces: every
 * value was proven by joining these repos by hand before it was automated.
 *
 * @module lib/dev-workspace/types
 */

/** One pnpm packageExtensions value: the sections pnpm merges into the target package's manifest. */
export interface PackageExtension {
  dependencies?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  optionalDependencies?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  peerDependencies?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}

/**
 * The `pnpm` config block a member's root package.json may carry. pnpm honors
 * NONE of these at a workspace member — only the workspace root's block applies
 * (it warns per field, and in the field "the warning drowns") — so the generator
 * must hoist them into the parent manifest or the workspace silently runs
 * without the member's overrides and patches (field finding on #3795: the
 * 14-member workspace ran unpatched type-graphql and lost MJ's 26 pins).
 */
export interface MemberPnpmBlock {
  overrides?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** `pkg@version` -> patch file path RELATIVE TO THE MEMBER REPO ROOT — re-rooted on hoist. */
  patchedDependencies?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  packageExtensions?: Record<string, PackageExtension>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  peerDependencyRules?: { allowedVersions?: Record<string, string>; ignoreMissing?: string[] };  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}

/** The root-level package.json fields the workspace generator reads from member repos. */
export interface MemberPackageJson {
  name?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  version?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  packageManager?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  dependencies?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  devDependencies?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  peerDependencies?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  pnpm?: MemberPnpmBlock;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Read by doctor's build-output check: a package with no `build` script has no output to check. */
  scripts?: Record<string, string>;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Entry points, read by doctor's build-output check to find where a package builds to. */
  main?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  module?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** A string, or a conditions object whose `.` entry names the root export — any other shape is ignored. */
  exports?: unknown;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}

/** One package.json found under a member repo's workspace globs. */
export interface MemberPackageInfo {
  /** Package directory path relative to the repo root (e.g. `packages/AI/Engine`). */
  RelPath: string;
  PackageJson: MemberPackageJson;
}

/** One `packages.client[]` / `server[]` / `shared[]` entry in a member's committed `mj-app.json`. */
export interface MjAppPackageEntry {
  name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  /**
   * One of the manifest schema's seven roles (`bootstrap`, `actions`, `engine`, `provider`, `module`,
   * `components`, `library`). Read for reporting, and as the fallback for `platform` below when a
   * manifest leaves it unset: `role: 'actions'` defaults to `platform: 'node'`, every other role to
   * `'both'`. See `readShellImportedEntries`.
   */
  role?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  /** See ResolvePackagePlatform in packages/OpenApp/Engine/src/manifest/package-platform.ts. */
  platform?: 'node' | 'browser' | 'both';  // case-violation-ok-legacy-back-compat: mirrors the `platform` key of a member's mj-app.json, read off parsed JSON; a rename compiles and silently reads undefined
  startupExport?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
}

/**
 * The subset of a member's committed `mj-app.json` this generator reads.
 *
 * This is an Open App's OWN declaration of what it ships — tracked in its repo, and therefore
 * stable in a way the host's `mj.config.cjs` `dynamicPackages` is not (that file is rewritten by
 * `mj app install`/`enable`/`disable`). Reading the app's declaration rather than the host's
 * registration is also what keeps the linking half independent of the registration half, per the
 * axiom in `guides/OPEN_APP_WORKSPACE_LINKING_SPEC.md` (§17): a workspace links an app whether or
 * not a host has registered it.
 */
export interface MjAppJson {
  name?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  packages?: {  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
    client?: MjAppPackageEntry[];
    server?: MjAppPackageEntry[];
    shared?: MjAppPackageEntry[];
  };
}

/**
 * A client-side package an Open App member declares in its own `mj-app.json`.
 *
 * Collected from `packages.client[]` AND `packages.shared[]`, at every role except those whose
 * platform excludes the browser (#4428), because that is exactly the set the host emits into
 * `dynamicPackages.client` and therefore the set an app shell imports without ever declaring.
 * `packages.server[]` is excluded: the host routes it to
 * `dynamicPackages.server`, a Node process that resolves importer-relative, not from the vite root.
 */
export interface OpenAppClientPackage {
  /** Package name, e.g. `@mj-biz-apps/caliber-ng`. */
  Package: string;
  /** Member repo directory whose `mj-app.json` declares it. */
  Repo: string;
  /** Whether a workspace member actually provides the package — a declaration can outrun the tree. */
  Provided: boolean;
}

/** An Angular app shell the workspace enumerates, with everything it declares. */
export interface WorkspaceShell {
  /** Package name from the shell's own package.json, e.g. `mj_explorer`. */
  Name: string;
  /** Package directory relative to its member repo root. */
  RelPath: string;
  /** Member repo that provides it. */
  Repo: string;
  /** Every name in the shell's `dependencies` + `devDependencies` — what it can already resolve. */
  Declares: string[];
}

/**
 * A peer an Open App client-side package needs that a given shell will NOT resolve.
 *
 * Reported per shell rather than once: a workspace can enumerate several shells, and a peer one
 * shell happens to declare must not mask another shell's gap. Measured on the real workspace, the
 * shell-agnostic form of this rule produced a false negative — a demo app declaring
 * `@angular/elements` hid MJExplorer's real gap (#4364).
 */
export interface ShellPeerGap {
  /** The shell that will fail to resolve it. */
  Shell: string;
  /** The client-side package whose `peerDependencies` names it. */
  Package: string;
  /** The unmet peer, e.g. `@angular/elements`. */
  Peer: string;
  /** The range the client package asks for. */
  Range: string;
  /** Exact version the parent's assembled overrides already pin, or null when nothing pins it. */
  Pin: string | null;
}

/**
 * One client-side package that more than one member declares.
 *
 * Reported rather than resolved silently, the way {@link DuplicateFamilyPackage} already is: which
 * member the parent links is decided by repo sort order, and that is an ambiguity the developer
 * should be told about, not a fact the generator should keep to itself.
 */
export interface DuplicateClientPackage {
  Package: string;
  /** Every member repo whose `mj-app.json` declares it, in sort order — the first is the one linked. */
  Repos: string[];
}

/** Which declared client-side packages are linked at the parent root. */
export interface ClientPackageCensus {
  Entries: Array<{ Package: string; Repo: string; Provided: boolean; Linked: boolean }>;
  /**
   * Members whose `mj-app.json` could not be parsed, so their declarations are unknown.
   *
   * Carried rather than thrown because `doctor` diagnoses where `generate` writes: aborting the
   * whole report over one unreadable file costs the ten checks that have nothing to do with it —
   * the one-copy census and standalone-install detection especially, which are the reason someone
   * runs doctor in the first place. `generate` still refuses outright, which is correct: it emits a
   * manifest and must not do so from a declaration it could not read.
   */
  Unreadable: Array<{ Repo: string; Message: string }>;
}

/**
 * Build state of one member package, as doctor's build-output check reads it.
 *
 * `missing`: the package's entry file (or, with no entry declared, its `dist/`) does not exist.
 * `stale`: a source file is newer than every file in the output folder.
 * `fresh`: the output exists and is at least as new as the newest source file.
 */
export type BuildOutputState = 'missing' | 'stale' | 'fresh';

/** One member package that has a `build` script and a `src/` folder, with its build state. */
export interface BuildOutputEntry {
  Package: string;
  /** Member repo directory that provides it. */
  Repo: string;
  /** Package directory relative to the repo root, e.g. `packages/Angular`. */
  RelPath: string;
  /** Output folder relative to the package directory, e.g. `dist`. */
  OutputDir: string;
  State: BuildOutputState;
}

/** One dependency resolution read from a member's committed lockfile. */
export interface ResolvedLockEntry {
  Name: string;
  /** Concrete resolved version (peer-suffix stripped), e.g. `1.64.1` or `2.0.0-beta.3`. */
  Version: string;
  /**
   * For at-depth entries (`Types` and `Resolutions`): the package names that depend on this
   * resolution, where the lockfile makes parentage derivable (npm v3 nesting
   * paths; pnpm v9 snapshot dependencies). Undefined/empty = parentage unknown
   * (hoisted or importer-direct). For `@types` an unknown parentage is treated as
   * legitimate authority; it is used to exclude `@types` that exist ONLY beneath
   * registry copies of family packages: those graphs cannot exist in the generated
   * workspace, where family packages are workspace-linked, so they are not pin
   * authority. For other resolutions it decides whether the version is a floor a
   * pin may not go below (a non-family dependent needs it).
   */
  Dependents?: string[];
  /** For DIRECT entries only: the importer that declares it, repo-relative (`.` = the repo root). */
  Importer?: string;
  /** For DIRECT entries only: the declared specifier (`^8.0.0`) — a range any pin must keep satisfying. */
  Specifier?: string;
}

/** A lockfile pin set above every direct declaration's resolution, and the packages that needed it. */
export interface RaisedLockfilePin {
  /** The override key (`name` or `name@^N`). */
  Package: string;
  /** The highest direct declaration's resolution — what the pin would have been. */
  From: { Repo: string; Version: string };
  /** The pin emitted. */
  To: { Repo: string; Version: string };
  /** `package (repo)` entries whose committed resolution of the name is above `From`. */
  RequiredBy: string[];
}

/**
 * A pin that overrides a specifier a member's importer declares. Only possible when the declared
 * specifiers cannot all be met together (members exact-pin different versions of one name), or meeting
 * them would put the pin below a version a non-family package in a committed graph needs — the floor
 * wins, because going below it is what breaks a package nobody chose to override.
 */
export interface SpecifierOverridingPin {
  /** The override key (`name` or `name@^N`). */
  Package: string;
  /** The pin emitted. */
  Version: string;
  /** The declared specifiers the pin does not satisfy. */
  Overridden: Array<{ Repo: string; Specifier: string }>;
}

/** A lockfile entry the pin derivation dropped — always carried to output, never silent. */
export interface LockfileSkip {
  Name: string;
  Version: string;
  Reason: string;
}

/** Everything the generator reads from one member's committed lockfile. Pure data — no network. */
export interface MemberLockfile {
  Kind: 'pnpm' | 'npm';
  /** Resolved versions of every DIRECT dependency of the member's importers. */
  Direct: ResolvedLockEntry[];
  /** Every `@types/*` resolution at ANY depth (duplicate @types are a guaranteed nominal-type break). */
  Types: ResolvedLockEntry[];
  /**
   * EVERY resolved `name@version` at ANY depth. Pin derivation reads this so a
   * name pinned for one member's direct use also pins per-major for every OTHER
   * committed major in any member's graph — a single global pin would force
   * transitive consumers cross-major (review probe: MJ's graph holds chalk
   * 2.4.2 / 4.1.2 / 5.3.0 / 5.6.2 simultaneously).
   */
  Resolutions: ResolvedLockEntry[];
  Skipped: LockfileSkip[];
}

/** A committed lockfile in a format the derivation does not read — reported loudly, never a silent zero. */
export interface UnsupportedLockfile {
  Kind: 'unsupported';
  /** The lockfile's filename (`pnpm-lock.yaml` or `package-lock.json`). */
  File: string;
  /** The detected lockfileVersion, or 'unknown'. */
  Version: string;
}

/** Why a sibling directory qualified as a workspace member candidate. */
export type CandidateReason = 'mj-app-json' | 'bizapps-packages' | 'mj-monorepo';

/**
 * Where a member's {@link CandidateRepo.WorkspaceGlobs} came from:
 * - `member-workspace-yaml` — parsed from the member's own pnpm-workspace.yaml.
 * - `no-workspace-yaml` — the member has no workspace file; the proven `packages/*` default.
 * - `workspace-yaml-without-packages-globs` — the member HAS a workspace file but it
 *   yielded no packages-rooted positive glob (unsupported shape, or a layout this
 *   generator excludes); the default was substituted and the command MUST warn —
 *   a silent fallback is the #3795 failure mode.
 */
export type WorkspaceGlobsSource = 'member-workspace-yaml' | 'no-workspace-yaml' | 'workspace-yaml-without-packages-globs';

/** A sibling repo checkout that qualifies (or was explicitly included) as a workspace member. */
export interface CandidateRepo {
  /** Directory basename — this is the name used in the workspace globs. */
  Name: string;
  /** Absolute path to the repo checkout. */
  Path: string;
  /** Detection reasons; empty when the repo was force-included via `--include`. */
  Reasons: CandidateReason[];
  RootPackageJson: MemberPackageJson;
  /** Every package the member's OWN workspace globs enumerate (nested dirs included). */
  Packages: MemberPackageInfo[];
  /** Positive globs whose shape the expander does not support — reported by the command, never silent. */
  UnsupportedGlobs: string[];
  /**
   * App-shell globs admitted for THIS member by `--apps <member>=<glob>[,<glob>]` (e.g. `apps/API`,
   * `apps/MJAPI`): the runnable hosts of a repo like Skip-Brain, which the packages-rooted rule drops
   * by default because shell names collide across repos (#3795). Admitted explicitly, per member, and
   * checked for name collisions against every other workspace package before the yaml is written.
   * Absent or empty unless the user asked.
   */
  AppGlobs?: string[];
  /** The member's committed lockfile data, an unsupported-format marker, or null when the repo commits none. */
  Lockfile: MemberLockfile | UnsupportedLockfile | null;
  /**
   * Why the member's `mj-app.json` could not be parsed, or null when it parsed (or is absent).
   *
   * Detection walks EVERY sibling directory, before the candidate filter and long before
   * `--exclude` is applied, so throwing here would let one broken file in a repo the user
   * deliberately excludes abort the whole command. The failure is carried instead and raised by
   * whoever actually reads the declaration, for members it actually reads.
   *
   * A broken root `package.json` still throws in `LoadRepo`: that one means the directory is not a
   * loadable repo at all, which is a different statement.
   */
  MjAppJsonError: string | null;
  /**
   * The member's committed `mj-app.json`, or null when it ships none (a non-Open-App member such
   * as the MJ monorepo). Its `packages.client[]` is the only registration-independent record of
   * which packages an app shell will be asked to import.
   */
  MjAppJson: MjAppJson | null;
  /**
   * The member's own workspace globs, relative to its repo root: the `packages:`
   * list of its `pnpm-workspace.yaml` with positives filtered to packages-rooted
   * entries and negations all kept (a `!**\/dist\/**` guard included — they only subtract),
   * or `['packages/*']` when the repo has no workspace file. Never empty. The MJ
   * monorepo declares 42 nested globs (`packages/AI/*`,
   * `packages/Angular/Explorer/*`, ...) — assuming `packages/*` for it silently
   * dropped 248 of its 307 packages from the workspace (#3795).
   */
  WorkspaceGlobs: string[];
  /** Provenance of {@link CandidateRepo.WorkspaceGlobs}; the command warns on the fallback case. */
  WorkspaceGlobsSource: WorkspaceGlobsSource;
}

/** A specifier conflict a resolver decided (never silently) — devDeps, overrides, patches, or pins. */
export interface DevDepConflict {
  Package: string;
  Winner: { Repo: string; Version: string };
  Losers: Array<{ Repo: string; Version: string }>;
}

/** A package name more than one member provides — link target becomes sort-order dependent. */
export interface DuplicateFamilyPackage {
  Package: string;
  Repos: string[];
}

/**
 * One consumer-scoped `link:` override that keeps a member's OWN copy of a
 * duplicated package name in front of that member's own consumers (every
 * MJ-based app repo ships a `mj_generatedentities` / `mj_generatedactions`, so
 * two such repos in one workspace always collide on those names).
 */
export interface DuplicateProviderLink {
  /** The consuming package's name (the `parent` of pnpm's `parent>child` override selector). */
  Consumer: string;
  /** The duplicated package name (the `child`). */
  Package: string;
  /** The override value: `link:<member>/<provider relPath>`, root-relative. */
  Target: string;
  /** The member whose copy this link keeps in front of the consumer. */
  Repo: string;
}

/** Everything the parent-manifest assembly decided — the command reports ALL of it, never silently. */
export interface ParentManifestReport {
  /** Lockfile-derived override entries emitted (EXACT versions; per-major `name@^N` keys for multi-major names). */
  LockfilePinCount: number;
  /** Same-major lockfile disagreements the highest committed exact resolution won. */
  PinConflicts: DevDepConflict[];
  /** Pins raised above every direct resolution because a committed graph needs the higher version. */
  RaisedPins: RaisedLockfilePin[];
  /** Pins that override a member importer's declared specifier (exact-pin disagreements, or a floor above it). */
  SpecifierOverridingPins: SpecifierOverridingPin[];
  /** Per-member lockfile entries the derivation dropped, with reasons. */
  LockfileSkips: Array<{ Repo: string; Skip: LockfileSkip }>;
  /** Members whose committed lockfile is a format the derivation cannot read — they contribute NO pins. */
  UnsupportedLockfiles: Array<{ Repo: string; File: string; Version: string }>;
  /** Member `pnpm.overrides` entries hoisted into the parent. */
  HoistedOverrideCount: number;
  /** Conflicts among member pnpm blocks (overrides / patches / extensions / peer rules). */
  BlockConflicts: DevDepConflict[];
  /** Patches hoisted, with their re-rooted paths. */
  Patches: Array<{ Package: string; Path: string; Repo: string }>;
  /** `workspace:*` overrides emitted for member-provided package names. */
  FamilyOverrideCount: number;
  /** Package names provided by more than one member. */
  DuplicateFamilyPackages: DuplicateFamilyPackage[];
  /** Consumer-scoped `link:` overrides emitted so each providing member's own consumers get its own copy. */
  DuplicateProviderLinks: DuplicateProviderLink[];
  /**
   * Consumers of a duplicated name that could NOT be given a scoped link: the consumer's own name
   * is duplicated too (a `parent>child` selector would hit every copy), or the consumer lives in a
   * member that provides no copy (it gets whichever provider pnpm picks — sort order).
   */
  UnlinkedDuplicateConsumers: Array<{ Consumer: string; Package: string; Repo: string; Reason: 'ambiguous-consumer' | 'no-own-copy' }>;
  /** `@types/*` devDependencies excluded from the union (duplicate @types = nominal-type break). */
  SkippedTypesDevDeps: string[];
  /** `workspace:` devDependency specifiers on packages NO member provides — dropped. */
  DroppedWorkspaceDevDeps: Array<{ Package: string; Repo: string }>;
  /** Entries a stronger layer displaced: a member override, a patched-package pin, or a family workspace:* override. */
  SupersededPins: string[];
  /** Override keys pinned to the exact version a member's patch is keyed to (a patch applies to that version only). */
  PatchPins: string[];
  /**
   * Open App client-side packages found in members' `mj-app.json`. Entries with
   * `Provided: false` are NOT registered — the declaration names a package no member ships — and
   * the command warns on each.
   */
  OpenAppClientPackages: OpenAppClientPackage[];
  /** Per-shell unmet peers of the registered client packages — reported, never auto-added. */
  ShellPeerGaps: ShellPeerGap[];
  /** Client-side packages more than one member declares; the first by repo sort order is linked. */
  DuplicateClientPackages: DuplicateClientPackage[];
  /**
   * Members whose root has a `build` script but no package name, so the parent `build` cannot
   * exclude it and that whole-repo build still runs inside the recursion.
   */
  UnexcludedRootBuilds: string[];
}

/** Result of building the parent `package.json` and the pnpm settings that accompany it. */
export interface RootPackageJsonResult {
  Content: string;
  /**
   * The pnpm settings for `pnpm-workspace.yaml` (peer switches, peer rules,
   * overrides, patches, extensions). Kept OUT of the manifest: pnpm 10 ignores a
   * `pnpm` block at a workspace root and reads these only from the workspace yaml.
   */
  PnpmSettings: Record<string, unknown>;
  Conflicts: DevDepConflict[];
  /** Which member repo (or fallback) supplied the pnpm `packageManager` pin. */
  PinSource: string;
  Pin: string;
  /** Every absorption decision the assembly made. */
  Report: ParentManifestReport;
}

/** One generated file, by name relative to the parent directory. */
export interface GeneratedFile {
  Name: string;
  Content: string;
}

/** Outcome of writing the generated files. */
export interface WriteResult {
  Written: string[];
  /** Files that existed and were saved to `<name>.bak` before overwrite (only with force). */
  BackedUp: string[];
}

/**
 * Contents of the `.mj-dev-workspace.json` sentinel written beside the other
 * generated files. Lowercase keys: this is a JSON wire shape, not a class.
 */
export interface WorkspaceSentinel {
  /** Fixed marker identifying the writer — what `clean` checks before deleting. */
  generatedBy: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Every file name (relative to the parent) the generator wrote, sorted. */
  files: string[];  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Member repo directory names the workspace was generated for, sorted. */
  members: string[];  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /**
   * Entries the generator added to app shells' `angular.json` prebundle exclude lists (#3875).
   * `clean` removes exactly these. Absent in sentinels written before the generator managed the list.
   */
  prebundleExcludes?: PrebundleExcludeRecord[];  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}

/**
 * One `angular.json` project whose `serve.options.prebundle.exclude` list the generator added
 * entries to. Lowercase keys: part of the sentinel's on-disk shape.
 */
export interface PrebundleExcludeRecord {
  /** Path of the `angular.json`, relative to the workspace parent, `/`-separated (e.g. `MJ/packages/MJExplorer/angular.json`). */
  file: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Key under the file's `projects` object. */
  project: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** The globs the generator added, e.g. `@mj-biz-apps/*`. */
  entries: string[];  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}

/** Outcome of reading the sentinel: ours, not there, or there but not ours. */
export type SentinelReadResult =
  | { Kind: 'valid'; Sentinel: WorkspaceSentinel }
  | { Kind: 'absent' }
  | { Kind: 'invalid'; Reason: string };

/** One path `dev workspace clean` owns at the parent directory. */
export interface CleanTarget {
  /** Path relative to the parent directory. */
  Name: string;
  Kind: 'file' | 'directory';
  Exists: boolean;
}

/** What `dev workspace clean` would remove at a parent directory. */
export interface CleanPlan {
  ParentDir: string;
  /** Every owned path, in removal order (the sentinel last). */
  Targets: CleanTarget[];
  /** `.bak` files present at the parent — never removed, always reported. */
  PreservedBackups: string[];
}

/** Outcome of executing a clean plan. */
export interface CleanResult {
  Removed: string[];
  /** Owned paths that were already absent — reported, never an error. */
  AlreadyGone: string[];
}

/**
 * Where a command's `--dir` value came from. oclif resolves flag > env > default;
 * this records which of the three won so `status` can report it.
 */
export type DirSource = 'flag' | 'env' | 'default';

/** Everything `dev workspace status` reports. */
export interface WorkspaceStatus {
  ParentDir: string;
  /** Which input supplied {@link WorkspaceStatus.ParentDir}. */
  DirSource: DirSource;
  /** Whether the parent dir itself looks like a git repo root (it must not). */
  ParentIsGitRepo: boolean;
  /** Existence of each generated file at the parent. */
  Files: Array<{ Name: string; Exists: boolean }>;
  LockfileExists: boolean;
  NodeModulesExists: boolean;
  /** Member repo names parsed from pnpm-workspace.yaml (empty when the file is absent). */
  Members: string[];
  /**
   * Package globs the workspace file negates (`'!MJ/packages/MJAPI'`, without the `!`): packages on
   * disk that are deliberately not workspace packages, so checks of member packages skip them.
   */
  ExcludedPackageGlobs: string[];
  /** Members listed in the workspace file whose directory no longer exists. */
  MissingMemberDirs: string[];
  /**
   * Members carrying their OWN install (a member-root `.pnpm` store or npm's
   * `.package-lock.json`) — resolution forked away from the parent workspace.
   */
  MembersWithStandaloneInstalls: string[];
  /** Candidate repo names detected on disk right now. */
  DetectedCandidates: string[];
  /** Detected candidates that are not members of the current workspace. */
  CandidatesNotInWorkspace: string[];
  /** Whether the parent carries the generator's sentinel manifest, and if not, why. */
  Sentinel: SentinelReadResult;
  /** The pnpm version pinned in the parent package.json (`pnpm@X.Y.Z`), or null. */
  PinnedPnpm: string | null;
  /** Output of `pnpm --version` at the parent, or null when pnpm was not runnable. */
  ActivePnpmVersion: string | null;
}
