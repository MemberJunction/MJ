/**
 * Package management for MJ Open Apps.
 *
 * Adds/removes app packages to/from workspace package.json files and runs
 * the appropriate package manager install from the monorepo root.
 *
 * Provider-agnostic: supports npm, pnpm, and yarn with automatic detection.
 * Layout-agnostic: supports configurable workspace paths and multiple targets.
 * Version-agnostic: supports semver ranges, pnpm catalog:, and workspace:*.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { resolve, dirname, basename, join } from 'node:path';
import semver from 'semver';
import type { ManifestPackageEntry } from '../manifest/manifest-schema.js';
import { ResolveServerPackagePath, ResolveClientPackagePath } from './workspace-paths.js';
import { HasTopLevelYamlOverridesKey, MergePnpmWorkspaceYamlOverrides } from './pnpm-workspace-yaml.js';

/** Supported package managers. */
export type PackageManagerType = 'npm' | 'pnpm' | 'yarn';

/**
 * Strategy for writing dependency versions into package.json.
 * - 'semver': Standard `^version` range (works everywhere)
 * - 'exact': Exact version pin with no range prefix (e.g., '1.0.7')
 * - 'catalog': pnpm `catalog:` protocol (requires pnpm-workspace.yaml catalog)
 * - 'workspace': pnpm/yarn `workspace:*` protocol (for local packages)
 * - 'auto': Detects from environment — uses 'catalog' if pnpm + catalog exists, else 'semver'
 */
export type VersionStrategy = 'semver' | 'exact' | 'catalog' | 'workspace' | 'auto';

/* Workspace-layout detection is shared with config-manager — see workspace-paths.ts (#3270). */

/**
 * A single workspace target for package operations.
 * Allows specifying multiple server/client targets for monorepos with several apps.
 */
export interface WorkspaceTarget {
  /** Path to workspace relative to RepoRoot */
  Path: string;
  /** Role: 'server' or 'client' — determines which manifest packages go here */
  Role: 'server' | 'client';
}

/**
 * Options for package operations.
 */
export interface PackageManagerOptions {
  /** Absolute path to the monorepo root */
  RepoRoot: string;
  /** Server packages to add/remove */
  ServerPackages: ManifestPackageEntry[];
  /** Client packages to add/remove */
  ClientPackages: ManifestPackageEntry[];
  /**
   * Shared packages — dependency DECLARATION is added to both server and client `package.json`,
   * deliberately not platform-routed. Declaring a dependency is not the same as bundling it: a
   * Node-only shared package may still need to be a declared client dependency for type-only
   * imports even though it must never be BUNDLED into the client. `dynamicPackages.client`
   * (see `GetClientPackagesFromManifest`) is what decides bundling, filtered by platform (#4428);
   * this list is not.
   */
  SharedPackages: ManifestPackageEntry[];
  /** Package version (used as the semver range for each package) */
  Version: string;
  /** Enable verbose output */
  Verbose?: boolean;
  /** Path to server workspace relative to RepoRoot (default: detected — 'packages/MJAPI' or 'apps/MJAPI') */
  ServerPackagePath?: string;
  /** Path to client workspace relative to RepoRoot (default: detected — 'packages/MJExplorer' or 'apps/MJExplorer') */
  ClientPackagePath?: string;
  /** Package manager to use (default: auto-detected from lockfile) */
  PackageManager?: PackageManagerType;
  /**
   * Version strategy for writing deps (default: 'auto').
   * 'auto' uses 'catalog' when pnpm + pnpm-workspace.yaml catalog section exists,
   * otherwise falls back to 'semver'.
   */
  VersionStrategy?: VersionStrategy;
  /**
   * Additional workspace targets beyond the default server/client pair.
   * Each target specifies a path and role. Packages are distributed by role.
   */
  AdditionalTargets?: WorkspaceTarget[];
  /**
   * Package names that must SURVIVE a removal because another installed app still declares
   * them (shared npm deps). Honored by {@link RemoveAppPackages} and by the
   * {@link PackageManagerOptions.PreviousPackages} pruning in {@link AddAppPackages}: any package
   * whose name is in this list is never removed, so changing one app cannot strip a dependency
   * another installed app needs to boot.
   */
  RetainPackages?: string[];
  /**
   * Upgrade only: the packages the version being replaced declared, by group. {@link AddAppPackages}
   * then removes, from each workspace, every one of them the new manifest does not place there — a
   * package moved between groups (shared → server leaves a client pin) or dropped. Without this an
   * upgrade only ever adds, and the old pin installs a second copy of the app's packages (#6789).
   * Dependencies the previous version did not declare are never touched.
   */
  PreviousPackages?: AppPackageGroups;
  /**
   * Package names already present as local workspace members (e.g. inside a joined pnpm dev
   * workspace or when `--local-workspace` is enabled). Each matching package is written as
   * `workspace:*` instead of the default version range, and excluded from npm registry
   * preflight; packages not in this set continue to use `VersionStrategy` and are preflighted.
   */
  WorkspacePackageNames?: ReadonlySet<string>;
}

/** An app's packages by manifest group. */
export interface AppPackageGroups {
  Server: ManifestPackageEntry[];
  Client: ManifestPackageEntry[];
  Shared: ManifestPackageEntry[];
}

/**
 * Result of a package operation.
 */
export interface PackageOperationResult {
  /** Whether the operation succeeded */
  Success: boolean;
  /** Packages that were added */
  Added: string[];
  /** Packages that were removed (from AddAppPackages: stale pins removed from at least one workspace) */
  Removed: string[];
  /** Error message if the operation failed */
  ErrorMessage?: string;
  /** Where `install` actually ran (RunPackageInstall only). */
  InstallRoot?: string;
  /** Set when the install ran at an `mj dev workspace` parent instead of the repo itself (RunPackageInstall only). */
  DevWorkspaceParent?: string;
  /** Result of checking/updating host `@memberjunction/*` overrides during `AddAppPackages`. */
  HostOverrides?: HostMjOverridesResult;
  /** Non-fatal warnings emitted during the package operation. */
  Warnings?: string[];
}

/**
 * Adds app packages to the appropriate workspace package.json files.
 *
 * Distributes packages by role:
 * - Server packages -> server workspace(s)
 * - Client packages -> client workspace(s)
 * - Shared packages -> all workspaces (dependency DECLARATION only — see `SharedPackages` on
 *   {@link PackageManagerOptions}; this is intentional, not a missed platform-routing call site)
 *
 * With `PreviousPackages` (an upgrade), each workspace first loses the previous version's pins
 * that the new manifest does not place there. Both edits share the snapshot below, so a failure
 * puts every workspace back as it was, stale pins included.
 *
 * @param options - Package manager configuration
 * @returns Operation result
 */
export function AddAppPackages(options: PackageManagerOptions): PackageOperationResult {
  const added: string[] = [];
  const removed: string[] = [];
  const versionStr = resolveVersionString(options);
  // Original text of each package.json, taken before its first write, so a failure on a later
  // target puts the earlier ones back instead of leaving a half-written workspace (#3796).
  const snapshots = new Map<string, string | null>();

  try {
    const targets = buildTargetList(options);
    const wanted = PackagesByRole({ Server: options.ServerPackages, Client: options.ClientPackages, Shared: options.SharedPackages });
    const stale = FindStalePins(wanted, options.PreviousPackages, options.RetainPackages);

    for (const target of targets) {
      const pkgs = wanted[target.Role];
      const stalePkgs = stale[target.Role];
      if (pkgs.length === 0 && stalePkgs.length === 0) continue;
      const pkgJsonPath = resolve(options.RepoRoot, target.Path, 'package.json');
      SnapshotPackageJson(snapshots, pkgJsonPath);
      if (stalePkgs.length > 0) {
        RemoveDependenciesFromPackageJson(pkgJsonPath, stalePkgs);
        removed.push(...stalePkgs.map((p) => p.name));
      }
      if (pkgs.length > 0) {
        AddDependenciesToPackageJson(pkgJsonPath, pkgs, versionStr, options.WorkspacePackageNames);
        added.push(...pkgs.map((p) => p.name));
      }
    }

    const hostOverrides = EnsureHostMjOverridesInternal(options, snapshots);

    return {
      Success: true,
      Added: [...new Set(added)],
      Removed: [...new Set(removed)],
      HostOverrides: hostOverrides,
      ...(hostOverrides.Warnings.length > 0 ? { Warnings: hostOverrides.Warnings } : {}),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { Success: false, Added: [], Removed: [], ErrorMessage: `${message}${RestorePackageJsonSnapshots(snapshots)}` };
  }
}

/** What each workspace role declares: its own group plus shared. */
function PackagesByRole(groups: AppPackageGroups): Record<WorkspaceTarget['Role'], ManifestPackageEntry[]> {
  return { server: [...groups.Server, ...groups.Shared], client: [...groups.Client, ...groups.Shared] };
}

/**
 * Per role, the previous version's packages the new manifest no longer places there, minus any
 * package another installed app still declares. Empty for both roles when there is no previous
 * version (an install).
 */
function FindStalePins(
  wanted: Record<WorkspaceTarget['Role'], ManifestPackageEntry[]>,
  previous: AppPackageGroups | undefined,
  retainPackages: string[] | undefined,
): Record<WorkspaceTarget['Role'], ManifestPackageEntry[]> {
  if (!previous) return { server: [], client: [] };
  const retained = new Set(retainPackages ?? []);
  const was = PackagesByRole(previous);
  const staleFor = (role: WorkspaceTarget['Role']): ManifestPackageEntry[] => {
    const keep = new Set(wanted[role].map((p) => p.name));
    return was[role].filter((p) => !keep.has(p.name) && !retained.has(p.name));
  };
  return { server: staleFor('server'), client: staleFor('client') };
}

/** Records a file's current text (or null when creating a new file) the first time it is about to be written. */
function SnapshotPackageJson(snapshots: Map<string, string | null>, pkgJsonPath: string, recordAbsent = false): void {
  if (snapshots.has(pkgJsonPath)) return;
  try {
    snapshots.set(pkgJsonPath, readFileSync(pkgJsonPath, 'utf-8'));
  } catch {
    if (recordAbsent) {
      snapshots.set(pkgJsonPath, null);
    }
    // Otherwise nothing to restore — the parse in AddDependenciesToPackageJson throws the path-qualified error
  }
}

/**
 * Writes every snapshotted file back to its original text (or removes a newly created file).
 * Returns a sentence to append to the failure message: which files were restored, or which could
 * not be and need a hand edit.
 */
function RestorePackageJsonSnapshots(snapshots: Map<string, string | null>): string {
  if (snapshots.size === 0) return '';
  const unrestored: string[] = [];
  for (const [pkgJsonPath, original] of snapshots) {
    try {
      if (original === null) {
        if (typeof rmSync === 'function') {
          rmSync(pkgJsonPath, { force: true });
        }
      } else {
        writeFileSync(pkgJsonPath, original, 'utf-8');
      }
    } catch {
      unrestored.push(pkgJsonPath);
    }
  }
  if (unrestored.length === 0) return ` No package.json was changed (${snapshots.size} file(s) restored).`;
  return ` Could not restore ${unrestored.join(', ')}: remove the app's packages from its dependencies by hand.`;
}

/**
 * Removes app packages from the appropriate workspace package.json files.
 *
 * @param options - Package manager configuration
 * @returns Operation result
 */
export function RemoveAppPackages(options: PackageManagerOptions): PackageOperationResult {
  const removed: string[] = [];

  try {
    const targets = buildTargetList(options);
    // Never remove a package another installed app still declares — see RetainPackages.
    const retained = new Set(options.RetainPackages ?? []);
    const serverPkgs = [...options.ServerPackages, ...options.SharedPackages].filter((p) => !retained.has(p.name));
    const clientPkgs = [...options.ClientPackages, ...options.SharedPackages].filter((p) => !retained.has(p.name));

    for (const target of targets) {
      const pkgs = target.Role === 'server' ? serverPkgs : clientPkgs;
      if (pkgs.length > 0) {
        const pkgJsonPath = resolve(options.RepoRoot, target.Path, 'package.json');
        RemoveDependenciesFromPackageJson(pkgJsonPath, pkgs);
        removed.push(...pkgs.map((p) => p.name));
      }
    }

    return { Success: true, Added: [], Removed: [...new Set(removed)] };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { Success: false, Added: [], Removed: removed, ErrorMessage: message };
  }
}

/**
 * Detects which package manager is in use by checking for lockfiles.
 */
export function DetectPackageManager(repoRoot: string): PackageManagerType {
  if (existsSync(resolve(repoRoot, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(resolve(repoRoot, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

/** @deprecated Use {@link DetectPackageManager}. */
export function detectPackageManager(repoRoot: string): PackageManagerType {
  return DetectPackageManager(repoRoot);
}

/** The sentinel `mj dev workspace` writes at the parent directory that joins sibling repos into one pnpm workspace. */
export const DEV_WORKSPACE_SENTINEL = '.mj-dev-workspace.json';

/** Where a package install must run, and with what. */
export interface InstallRootResolution {
  /** Directory to run `install` in. */
  Root: string;
  PackageManager: PackageManagerType;
  /** Set when Root is an `mj dev workspace` parent the repo is a member of. */
  DevWorkspaceParent?: string;
}

/**
 * Decides where `install` runs. Normally the repo root, with its own package manager.
 *
 * When the repo is a MEMBER of an `mj dev workspace` — its parent directory carries the
 * generator's sentinel naming this directory, next to the parent's `pnpm-workspace.yaml` —
 * the install belongs to the parent: pnpm treats a member that has its own
 * `pnpm-workspace.yaml` as a root, so an in-place install silently creates a second,
 * standalone store beside the parent's links (split singletons, and the app's packages
 * resolved from the registry instead of the sibling checkout the workspace links). Field
 * `mj app install` inside the MJ member does exactly that.
 */
export function ResolveInstallRoot(repoRoot: string, packageManager?: PackageManagerType): InstallRootResolution {
  const parent = dirname(repoRoot);
  const sentinelPath = join(parent, DEV_WORKSPACE_SENTINEL);
  if (parent !== repoRoot && existsSync(sentinelPath) && existsSync(join(parent, 'pnpm-workspace.yaml'))) {
    try {
      const sentinel = JSON.parse(readFileSync(sentinelPath, 'utf-8')) as { generatedBy?: unknown; members?: unknown };
      if (sentinel.generatedBy === 'mj dev workspace' && Array.isArray(sentinel.members) && sentinel.members.includes(basename(repoRoot))) {
        return { Root: parent, PackageManager: 'pnpm', DevWorkspaceParent: parent };
      }
    } catch {
      // an unreadable sentinel is not a workspace claim — install in the repo itself
    }
  }
  return { Root: repoRoot, PackageManager: packageManager ?? DetectPackageManager(repoRoot) };
}

/**
 * Checks if the pnpm-workspace.yaml has a catalog section.
 * Returns true if there's a `catalog:` or `catalogs:` key in the file.
 */
export function HasPnpmCatalog(repoRoot: string): boolean {
  const wsPath = resolve(repoRoot, 'pnpm-workspace.yaml');
  if (!existsSync(wsPath)) return false;
  try {
    const content = readFileSync(wsPath, 'utf-8');
    return /^catalogs?:/m.test(content);
  } catch {
    return false;
  }
}

/** @deprecated Use {@link HasPnpmCatalog}. */
export function hasPnpmCatalog(repoRoot: string): boolean {
  return HasPnpmCatalog(repoRoot);
}

/**
 * Validates a custom npm registry URL before it is passed to the package manager (B40).
 * Must be a well-formed http(s) URL and free of shell metacharacters / whitespace. The install
 * itself now runs via `execFileSync` with an argv array (no shell), so this is defense-in-depth
 * — it still rejects a malformed URL / wrong protocol before it reaches the package manager.
 */
function ValidateRegistryUrl(url: string): { Valid: boolean; Reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { Valid: false, Reason: `'${url}' is not a valid URL` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { Valid: false, Reason: `registry URL must use http(s), got '${parsed.protocol}'` };
  }
  // URL parsing tolerates some shell-significant characters in the path/query; reject them
  // explicitly since the value is interpolated into a command string.
  if (/[;&|`$(){}<>\s'"\\]/.test(url)) {
    return { Valid: false, Reason: 'registry URL contains illegal characters' };
  }
  return { Valid: true };
}

/**
 * True when `url` points at the public npm registry itself. Compares the parsed host — a
 * substring test would also accept `https://evil.example/registry.npmjs.org` and
 * `https://registry.npmjs.org.evil.example`. An unparseable URL is not the default, so it goes
 * on to {@link ValidateRegistryUrl}, which rejects it.
 */
export function IsDefaultNpmRegistry(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === 'registry.npmjs.org';
  } catch {
    return false;
  }
}

/** Default ceiling for one package install run by the app engine: 30 minutes. */
export const DEFAULT_PACKAGE_INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Environment variable that overrides {@link DEFAULT_PACKAGE_INSTALL_TIMEOUT_MS}, in milliseconds.
 * A first install on a cold package store or a slow registry can legitimately take many minutes;
 * an app whose packages were not installed is left Disabled, so a ceiling that is too low turns a
 * slow-but-healthy install into a broken one.
 */
export const PACKAGE_INSTALL_TIMEOUT_ENV_VAR = 'MJ_APP_PACKAGE_INSTALL_TIMEOUT_MS';

/** Resolves the package-install timeout: the env override when it is a positive number, else the default. */
export function ResolvePackageInstallTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[PACKAGE_INSTALL_TIMEOUT_ENV_VAR];
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PACKAGE_INSTALL_TIMEOUT_MS;
}

/** What one package install will run, worked out before anything is spawned. */
interface PackageInstallPlan {
  Target: ReturnType<typeof ResolveInstallRoot>;
  Bin: string;
  Argv: string[];
}

/**
 * Builds the install command: resolves where it runs and with which package manager, and
 * validates a custom registry. Returns an error message instead of a plan when the registry is bad.
 */
function BuildPackageInstallPlan(
  repoRoot: string,
  verbose: boolean | undefined,
  registryUrl: string | undefined,
  packageManager: PackageManagerType | undefined,
): PackageInstallPlan | { ErrorMessage: string } {
  const target = ResolveInstallRoot(repoRoot, packageManager);
  const pm = target.PackageManager;

  // Only pass --registry for non-default registries. The standard npm registry
  // (https://registry.npmjs.org) is already the default, and passing it explicitly
  // overrides scoped registry + auth token settings in .npmrc, breaking private packages.
  const isCustomRegistry = !!registryUrl && !IsDefaultNpmRegistry(registryUrl);

  // Defense-in-depth: validate the registry URL is a clean http(s) URL before using it. It is
  // passed as a literal argv element (no shell), but a malformed URL / wrong protocol is
  // still worth rejecting up front (B40).
  if (isCustomRegistry) {
    const validation = ValidateRegistryUrl(registryUrl!);
    if (!validation.Valid) {
      return { ErrorMessage: `Invalid custom registry URL: ${validation.Reason}` };
    }
  }

  // The argv is an ARRAY run with no shell, so the registry URL — and every other argument —
  // is a single literal element that a shell can never interpret (B40). On Windows the
  // package-manager binaries are `.cmd` shims, which only resolve when the name carries the extension.
  const argv: string[] = ['install'];
  if (pm === 'pnpm') argv.push('--no-frozen-lockfile');
  if (pm === 'npm' && !verbose) argv.push('--loglevel=warn');
  if (isCustomRegistry) argv.push(`--registry=${registryUrl}`);
  // All package managers natively read .npmrc / .pnpmrc / .yarnrc.yml for scoped registries,
  // auth tokens, and other settings — running in the right `cwd` is all they need.
  return { Target: target, Bin: process.platform === 'win32' ? `${pm}.cmd` : pm, Argv: argv };
}

/** Matches an active pnpm hoisting configuration in `.npmrc`. */
const PNPM_HOIST_SETTING_RE = /^\s*(?:shamefully-hoist\s*=|node-linker\s*=\s*hoisted|public-hoist-pattern\[\]\s*=\s*\*)/m;

/** True when `repoRoot` is a dev-workspace parent or member (carries `.mj-dev-workspace.json`). */
function IsInsideDevWorkspace(repoRoot: string): boolean {
  if (existsSync(join(repoRoot, DEV_WORKSPACE_SENTINEL))) {
    return true;
  }
  const parent = dirname(repoRoot);
  return parent !== repoRoot && existsSync(join(parent, DEV_WORKSPACE_SENTINEL));
}

/**
 * Ensures `<root>/.npmrc` sets `shamefully-hoist=true` for standalone pnpm distribution
 * workspaces so Angular/Vite can resolve transitive Open App client dependencies when
 * `@scope/*` is excluded from prebundling. Never modifies `.npmrc` if `shamefully-hoist`,
 * `node-linker=hoisted`, or `public-hoist-pattern[]=*` is already present.
 */
export function EnsurePnpmHoistNpmrc(root: string): boolean {
  const npmrcPath = join(root, '.npmrc');
  let existing = '';
  try {
    existing = readFileSync(npmrcPath, 'utf-8') ?? '';
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code && code !== 'ENOENT') {
      throw error;
    }
  }
  if (PNPM_HOIST_SETTING_RE.test(existing)) {
    return false;
  }
  const prefix = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
  writeFileSync(
    npmrcPath,
    `${existing}${prefix}# Hoist dependencies so Angular/Vite can resolve transitive Open App imports\nshamefully-hoist=true\n`,
    'utf-8',
  );
  return true;
}

/** Ensures `.npmrc` hoisting before running `pnpm install` on standalone (non-dev-workspace) roots. */
function PreparePnpmHoistingIfStandalone(repoRoot: string, target: InstallRootResolution): void {
  if (target.PackageManager === 'pnpm' && !target.DevWorkspaceParent && !IsInsideDevWorkspace(repoRoot)) {
    EnsurePnpmHoistNpmrc(target.Root);
  }
}

function InstallSucceeded(target: PackageInstallPlan['Target']): PackageOperationResult {
  return { Success: true, Added: [], Removed: [], InstallRoot: target.Root, DevWorkspaceParent: target.DevWorkspaceParent };
}

function InstallFailed(message: string, target?: PackageInstallPlan['Target']): PackageOperationResult {
  return { Success: false, Added: [], Removed: [], ErrorMessage: message, InstallRoot: target?.Root, DevWorkspaceParent: target?.DevWorkspaceParent };
}

/**
 * Runs package install from the monorepo root using the appropriate package manager —
 * or, when the repo is a member of an `mj dev workspace`, from that workspace's parent
 * with pnpm (see {@link ResolveInstallRoot}); the result says where it ran.
 *
 * Registry configuration is resolved in this order:
 * 1. Explicit `registryUrl` parameter (passed from manifest)
 * 2. Scoped registry from .npmrc / .pnpmrc (automatic — package managers read these natively)
 * 3. Default registry for the package manager
 *
 * Synchronous: it blocks the calling thread until the install finishes. Long-running hosts
 * (the install orchestrator, anything holding database connections) should use
 * {@link RunPackageInstallAsync}, which keeps the event loop free.
 *
 * @param repoRoot - Absolute path to the monorepo root
 * @param verbose - Enable verbose output
 * @param registryUrl - Optional custom registry URL (overrides .npmrc/.pnpmrc for this run)
 * @param packageManager - Package manager to use (auto-detected if not provided)
 */
export function RunPackageInstall(repoRoot: string, verbose?: boolean, registryUrl?: string, packageManager?: PackageManagerType): PackageOperationResult {
  const plan = BuildPackageInstallPlan(repoRoot, verbose, registryUrl, packageManager);
  if ('ErrorMessage' in plan) return InstallFailed(plan.ErrorMessage);
  PreparePnpmHoistingIfStandalone(repoRoot, plan.Target);
  try {
    execFileSync(plan.Bin, plan.Argv, {
      cwd: plan.Target.Root,
      encoding: 'utf-8',
      timeout: ResolvePackageInstallTimeoutMs(),
      stdio: verbose ? 'inherit' : 'pipe',
    });
    return InstallSucceeded(plan.Target);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return InstallFailed(`${plan.Target.PackageManager} install failed: ${message}`, plan.Target);
  }
}

/** How much of the installer's stderr to keep for the error message. */
const STDERR_TAIL_CHARS = 4000;

/**
 * Async form of {@link RunPackageInstall}: same command, same result, but the package manager
 * runs as a child process the event loop keeps servicing.
 *
 * The synchronous form froze the whole host for the length of the install — every timer,
 * socket and in-flight database request stalled with it. Inside `mj app install` a dependency
 * chain runs one install per app, and a first install on a cold store can take many minutes.
 *
 * @param timeoutMs - Ceiling for the run; defaults to {@link ResolvePackageInstallTimeoutMs}.
 */
export async function RunPackageInstallAsync(
  repoRoot: string,
  verbose?: boolean,
  registryUrl?: string,
  packageManager?: PackageManagerType,
  timeoutMs: number = ResolvePackageInstallTimeoutMs(),
): Promise<PackageOperationResult> {
  const plan = BuildPackageInstallPlan(repoRoot, verbose, registryUrl, packageManager);
  if ('ErrorMessage' in plan) return InstallFailed(plan.ErrorMessage);
  PreparePnpmHoistingIfStandalone(repoRoot, plan.Target);
  const outcome = await RunChildProcess(plan.Bin, plan.Argv, plan.Target.Root, verbose === true, timeoutMs);
  if (outcome.Kind === 'ok') return InstallSucceeded(plan.Target);
  const pm = plan.Target.PackageManager;
  if (outcome.Kind === 'spawn-error') return InstallFailed(`${pm} install could not start: ${outcome.Message}`, plan.Target);
  const detail = outcome.StderrTail ? `\n${outcome.StderrTail}` : '';
  switch (outcome.Kind) {
    case 'timeout':
      return InstallFailed(
        `${pm} install did not finish within ${Math.round(timeoutMs / 60000)} minute(s) and was stopped. ` +
          `Run '${pm} install' in ${plan.Target.Root} to finish it, or raise ${PACKAGE_INSTALL_TIMEOUT_ENV_VAR}.${detail}`,
        plan.Target,
      );
    default:
      return InstallFailed(`${pm} install failed (exit code ${outcome.ExitCode ?? 'unknown'}).${detail}`, plan.Target);
  }
}

type ChildProcessOutcome =
  | { Kind: 'ok'; Stdout: string }
  | { Kind: 'exit'; ExitCode: number | null; StderrTail: string; Stdout: string }
  | { Kind: 'timeout'; StderrTail: string }
  | { Kind: 'spawn-error'; Message: string };

/**
 * Spawns a command (no shell) and resolves when it exits, is stopped by the timeout, or fails
 * to start. Output streams to the console when verbose; stderr's tail is kept either way.
 * With `captureStdout`, stdout is collected (its tail) instead of streamed or discarded.
 */
function RunChildProcess(bin: string, argv: string[], cwd: string, verbose: boolean, timeoutMs: number, captureStdout = false): Promise<ChildProcessOutcome> {
  return new Promise((resolvePromise) => {
    let stderrTail = '';
    let stdoutTail = '';
    let timedOut = false;
    let settled = false;
    const finish = (outcome: ChildProcessOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(outcome);
    };
    const child = spawn(bin, argv, { cwd, stdio: ['ignore', captureStdout ? 'pipe' : verbose ? 'inherit' : 'ignore', 'pipe'] });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutTail = (stdoutTail + chunk.toString('utf-8')).slice(-STDERR_TAIL_CHARS);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (verbose) process.stderr.write(chunk);
      stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-STDERR_TAIL_CHARS);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.on('error', (error: Error) => finish({ Kind: 'spawn-error', Message: error.message }));
    child.on('close', (code: number | null) => {
      if (timedOut) finish({ Kind: 'timeout', StderrTail: stderrTail.trim() });
      else if (code === 0) finish({ Kind: 'ok', Stdout: stdoutTail.trim() });
      else finish({ Kind: 'exit', ExitCode: code, StderrTail: stderrTail.trim(), Stdout: stdoutTail.trim() });
    });
  });
}

/**
 * @deprecated Use {@link RunPackageInstall} instead.
 */
export function RunNpmInstall(repoRoot: string, verbose?: boolean, registryUrl?: string): PackageOperationResult {
  return RunPackageInstall(repoRoot, verbose, registryUrl, 'npm');
}

// ─────────────────────────────────────────────────────────────────────────────
// Registry preflight (#3796, #5517)
// ─────────────────────────────────────────────────────────────────────────────

/** Ceiling for one `npm view` registry check. */
export const PACKAGE_PREFLIGHT_TIMEOUT_MS = 60 * 1000;

/**
 * Outcome of checking one package against the registry:
 * - 'OK': the registry has a version matching the spec
 * - 'AuthFailed': the registry answered 401/403, or npm has no credentials for it
 * - 'NotPublished': 404 — the name or a matching version is not published, or this login cannot see it
 * - 'Unknown': the check itself could not complete (network, timeout, npm missing)
 */
export type PackagePreflightStatus = 'OK' | 'AuthFailed' | 'NotPublished' | 'Unknown';

/** One package's registry check. */
export interface PackagePreflightCheck {
  /** What was asked of the registry: `name@range`, or the bare name for the catalog strategy */
  Spec: string;
  Status: PackagePreflightStatus;
  /** npm's error output, when the check did not pass */
  Detail?: string;
}

/** Options for {@link PreflightAppPackages}. Same fields as an install, so the check asks for what will be written. */
export type PackagePreflightOptions = Pick<
  PackageManagerOptions,
  'RepoRoot' | 'ServerPackages' | 'ClientPackages' | 'SharedPackages' | 'Version' | 'PackageManager' | 'VersionStrategy' | 'WorkspacePackageNames'
> & {
  /** Custom registry from the manifest, passed to `npm view` as it is to the install */
  RegistryUrl?: string;
  /** Per-check ceiling (default {@link PACKAGE_PREFLIGHT_TIMEOUT_MS}) */
  TimeoutMs?: number;
};

/** Result of {@link PreflightAppPackages}. */
export interface PackagePreflightResult {
  /** False when any package failed auth or is not published — the caller must stop before changing anything */
  Success: boolean;
  Checks: PackagePreflightCheck[];
  /** Why the check did not run (workspace strategy, `mj dev workspace` member) */
  SkippedReason?: string;
  /** Checks that could not complete; they do not fail the preflight */
  Warnings: string[];
  ErrorMessage?: string;
}

/**
 * Checks every package an install or upgrade will write into package.json against the registry,
 * BEFORE anything changes: `npm view <name>@<range> version --json`, run as an argv array in the
 * repo root so `.npmrc` scoped registries and tokens apply exactly as they will for the install.
 *
 * An expired token or an unpublished package otherwise surfaces only after package.json, the
 * config files and (on upgrade) the schema have already moved (#3796, #5517).
 *
 * Skipped for the 'workspace' strategy (packages come from the workspace, not a registry) and when
 * the repo is a member of an `mj dev workspace` (the parent links sibling checkouts).
 */
export async function PreflightAppPackages(options: PackagePreflightOptions): Promise<PackagePreflightResult> {
  const skippedReason = PreflightSkipReason(options);
  if (skippedReason) return { Success: true, Checks: [], SkippedReason: skippedReason, Warnings: [] };

  const allNames = [...new Set([...options.ServerPackages, ...options.ClientPackages, ...options.SharedPackages].map((p) => p.name))];
  const names = options.WorkspacePackageNames
    ? allNames.filter((name) => !options.WorkspacePackageNames!.has(name))
    : allNames;
  if (allNames.length > 0 && names.length === 0) {
    return {
      Success: true,
      Checks: [],
      SkippedReason: 'all app packages are present as local workspace members',
      Warnings: [],
    };
  }

  const registryArgs = BuildPreflightRegistryArgs(options.RegistryUrl);
  if ('ErrorMessage' in registryArgs) return { Success: false, Checks: [], Warnings: [], ErrorMessage: registryArgs.ErrorMessage };

  const versionStr = resolveVersionString(options);
  const specs = names.map((name) => (versionStr === 'catalog:' ? name : `${name}@${versionStr}`));
  const timeoutMs = options.TimeoutMs ?? PACKAGE_PREFLIGHT_TIMEOUT_MS;
  const checks = await Promise.all(specs.map((spec) => CheckPackageInRegistry(spec, options.RepoRoot, registryArgs.Args, timeoutMs)));
  return SummarizePreflight(checks);
}

/** Returns why the preflight does not apply, or undefined when it should run. */
function PreflightSkipReason(options: PackagePreflightOptions): string | undefined {
  if (options.VersionStrategy === 'workspace') return "the 'workspace' version strategy resolves packages from the workspace, not a registry";
  // When WorkspacePackageNames is explicitly supplied, we know the exact per-package workspace
  // membership — so locally-present packages are skipped individually above while any external
  // npm packages are STILL preflighted against the registry.
  if (options.WorkspacePackageNames !== undefined) return undefined;
  const root = ResolveInstallRoot(options.RepoRoot, options.PackageManager);
  if (root.DevWorkspaceParent) return `this repo is a member of the mj dev workspace at ${root.DevWorkspaceParent}, which links sibling checkouts`;
  return undefined;
}

/** `--registry` for a custom, valid registry; nothing for the default one (so .npmrc scopes still apply). */
function BuildPreflightRegistryArgs(registryUrl: string | undefined): { Args: string[] } | { ErrorMessage: string } {
  if (!registryUrl || IsDefaultNpmRegistry(registryUrl)) return { Args: [] };
  const validation = ValidateRegistryUrl(registryUrl);
  if (!validation.Valid) return { ErrorMessage: `Invalid custom registry URL: ${validation.Reason}` };
  return { Args: [`--registry=${registryUrl}`] };
}

/** Runs `npm view <spec> version --json` and classifies the outcome. */
async function CheckPackageInRegistry(spec: string, repoRoot: string, registryArgs: string[], timeoutMs: number): Promise<PackagePreflightCheck> {
  const bin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const outcome = await RunChildProcess(bin, ['view', spec, 'version', '--json', ...registryArgs], repoRoot, false, timeoutMs, true);
  switch (outcome.Kind) {
    case 'ok':
      // Older npm exits 0 with no output when no published version matches the range.
      return IsEmptyNpmViewOutput(outcome.Stdout) ? { Spec: spec, Status: 'NotPublished', Detail: 'no published version matches' } : { Spec: spec, Status: 'OK' };
    case 'exit':
      return { Spec: spec, Status: ClassifyNpmViewFailure(`${outcome.Stdout}\n${outcome.StderrTail}`), Detail: FirstNpmErrorLine(outcome.StderrTail, outcome.Stdout) };
    case 'timeout':
      return { Spec: spec, Status: 'Unknown', Detail: `npm view did not answer within ${Math.round(timeoutMs / 1000)}s` };
    default:
      return { Spec: spec, Status: 'Unknown', Detail: `npm could not start: ${outcome.Message}` };
  }
}

function IsEmptyNpmViewOutput(stdout: string): boolean {
  const text = stdout.trim();
  return text === '' || text === '[]' || text === '""';
}

/**
 * Classifies a failed `npm view` from its output. npm reports the HTTP status as an error code
 * (`E401`, `E403`, `E404`) both in its `--json` error object and on stderr; `ENEEDAUTH` means no
 * credentials are configured for the registry at all.
 */
export function ClassifyNpmViewFailure(output: string): PackagePreflightStatus {
  if (/\bE40[13]\b|\bENEEDAUTH\b/.test(output)) return 'AuthFailed';
  if (/\bE404\b/.test(output)) return 'NotPublished';
  return 'Unknown';
}

/** The `--json` error summary when present, else the first stderr line, for the message. */
function FirstNpmErrorLine(stderr: string, stdout: string): string | undefined {
  const summary = /"summary":\s*"((?:[^"\\]|\\.)*)"/.exec(stdout)?.[1];
  if (summary) return summary;
  return stderr.split('\n').map((line) => line.trim()).find((line) => line.length > 0);
}

/** Builds the overall result: auth failures first (they explain any 404s too), then unpublished packages. */
function SummarizePreflight(checks: PackagePreflightCheck[]): PackagePreflightResult {
  const warnings = checks
    .filter((c) => c.Status === 'Unknown')
    .map((c) => `Could not verify ${c.Spec} against the registry (${c.Detail ?? 'unknown error'}); continuing — the package install will report a real problem.`);
  const authFailed = checks.filter((c) => c.Status === 'AuthFailed');
  const notPublished = checks.filter((c) => c.Status === 'NotPublished');
  if (authFailed.length > 0) {
    return { Success: false, Checks: checks, Warnings: warnings, ErrorMessage: DescribeAuthFailure(authFailed) };
  }
  if (notPublished.length > 0) {
    return { Success: false, Checks: checks, Warnings: warnings, ErrorMessage: DescribeNotPublished(notPublished) };
  }
  return { Success: true, Checks: checks, Warnings: warnings };
}

function DescribeAuthFailure(checks: PackagePreflightCheck[]): string {
  const scopes = [...new Set(checks.map((c) => ScopeOf(c.Spec)).filter((s): s is string => s !== undefined))];
  const scopeHint = scopes.length > 0 ? ` (scope ${scopes.join(', ')})` : '';
  return (
    `npm authentication failed for ${checks.map((c) => c.Spec).join(', ')}${scopeHint}: ${checks[0].Detail ?? 'the registry refused the credentials'}. ` +
    `Run 'npm login' for the registry that serves these packages (an expired or missing token in .npmrc is the usual cause) and retry. Nothing has been changed.`
  );
}

function DescribeNotPublished(checks: PackagePreflightCheck[]): string {
  return (
    `These app packages are not published at the requested version, or this npm login cannot see them (the registry answers 404 for both): ` +
    `${checks.map((c) => `${c.Spec}${c.Detail ? ` (${c.Detail})` : ''}`).join('; ')}. ` +
    `Publish them, or check the npm login and registry settings in .npmrc, then retry. Nothing has been changed.`
  );
}

/** `@scope` of a scoped package spec, else undefined. */
function ScopeOf(spec: string): string | undefined {
  return spec.startsWith('@') ? spec.split('/')[0] : undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Builds the full list of workspace targets from options.
 * Combines the primary server/client paths with any additional targets.
 */
function buildTargetList(options: PackageStepFileOptions): WorkspaceTarget[] {
  const targets: WorkspaceTarget[] = [
    { Path: ResolveServerPackagePath(options.RepoRoot, options.ServerPackagePath), Role: 'server' },
    { Path: ResolveClientPackagePath(options.RepoRoot, options.ClientPackagePath), Role: 'client' },
  ];

  if (options.AdditionalTargets) {
    targets.push(...options.AdditionalTargets);
  }

  return targets;
}

/**
 * Resolves the version string to write into package.json based on the strategy.
 */
function resolveVersionString(options: Pick<PackageManagerOptions, 'RepoRoot' | 'Version' | 'PackageManager' | 'VersionStrategy'>): string {
  const strategy = options.VersionStrategy ?? 'auto';

  switch (strategy) {
    case 'exact':
      return options.Version;
    case 'catalog':
      return 'catalog:';
    case 'workspace':
      return 'workspace:*';
    case 'auto': {
      const pm = options.PackageManager ?? DetectPackageManager(options.RepoRoot);
      if (pm === 'pnpm' && HasPnpmCatalog(options.RepoRoot)) {
        return 'catalog:';
      }
      return `^${options.Version}`;
    }
    case 'semver':
    default:
      return `^${options.Version}`;
  }
}

/**
 * Reads and parses a package.json, turning an opaque ENOENT / SyntaxError into a clear,
 * path-qualified error (B39). The raw `JSON.parse(readFileSync(...))` calls this replaced
 * surfaced "Unexpected token in JSON" with no indication of which file was malformed.
 */
function ParsePackageJson<T>(pkgJsonPath: string): T {
  let content: string;
  try {
    content = readFileSync(pkgJsonPath, 'utf-8');
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read package.json at ${pkgJsonPath}: ${message}`);
  }
  try {
    return JSON.parse(content) as T;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${pkgJsonPath}: ${message}`);
  }
}

/**
 * Adds dependencies to a specific package.json file.
 */
function AddDependenciesToPackageJson(
  pkgJsonPath: string,
  packages: ManifestPackageEntry[],
  versionStr: string,
  workspacePackageNames?: ReadonlySet<string>,
): void {
  const pkgJson = ParsePackageJson<{ dependencies?: Record<string, string> }>(pkgJsonPath);

  if (!pkgJson.dependencies) {
    pkgJson.dependencies = {};
  }

  for (const pkg of packages) {
    pkgJson.dependencies[pkg.name] = workspacePackageNames?.has(pkg.name) ? 'workspace:*' : versionStr;
  }

  writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, null, 2) + '\n', 'utf-8');
}

/**
 * Removes dependencies from a specific package.json file.
 */
function RemoveDependenciesFromPackageJson(pkgJsonPath: string, packages: ManifestPackageEntry[]): void {
  const pkgJson = ParsePackageJson<{ dependencies?: Record<string, string> }>(pkgJsonPath);

  if (!pkgJson.dependencies) {
    return;
  }

  for (const pkg of packages) {
    delete pkgJson.dependencies[pkg.name];
  }

  writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, null, 2) + '\n', 'utf-8');
}

/**
 * Bumps all dependencies matching a package prefix across every package.json in the workspace.
 * This ensures that consumer-added packages (not declared in the manifest) are also updated
 * during install/upgrade when an explicit version is requested.
 *
 * Preserves existing range prefixes: if a dependency is currently "^1.0.6", it becomes
 * "^1.0.7" (not "1.0.7"). Same for ~ and other semver range prefixes.
 *
 * @param repoRoot - Absolute path to the monorepo root
 * @param prefix - npm package prefix to match (e.g., '@bluecypress/bcsaas-')
 * @param bareVersion - The bare version number without range prefix (e.g., '1.0.7')
 * @returns Number of package.json files that were updated
 */
export function BumpPrefixedDependencies(repoRoot: string, prefix: string, bareVersion: string): number {
  const packageJsonFiles = findWorkspacePackageJsonFiles(repoRoot);
  let updatedCount = 0;

  for (const pkgJsonPath of packageJsonFiles) {
    const pkgJson = ParsePackageJson<{
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    }>(pkgJsonPath);

    let fileChanged = false;

    for (const section of [pkgJson.dependencies, pkgJson.devDependencies]) {
      if (!section) continue;
      for (const depName of Object.keys(section)) {
        if (!depName.startsWith(prefix)) continue;

        const currentValue = section[depName];
        // Never rewrite pnpm/yarn workspace: or catalog: protocol specs into invalid ranges like `workspace:*1.0.7`
        if (currentValue.startsWith('workspace:') || currentValue.startsWith('catalog:')) continue;
        // Extract existing range prefix (^, ~, >=, etc.) and preserve it
        const rangePrefix = currentValue.match(/^([^\d]*)/)?.[1] ?? '';
        const newValue = `${rangePrefix}${bareVersion}`;

        if (currentValue !== newValue) {
          section[depName] = newValue;
          fileChanged = true;
        }
      }
    }

    if (fileChanged) {
      writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, null, 2) + '\n', 'utf-8');
      updatedCount++;
    }
  }

  return updatedCount;
}

/** Where the package step of an install or upgrade writes: the workspace layout and package manager. */
export type PackageStepFileOptions = Pick<
  PackageManagerOptions,
  'RepoRoot' | 'ServerPackagePath' | 'ClientPackagePath' | 'AdditionalTargets' | 'PackageManager'
>;

/** Lockfiles a package install can rewrite at its install root. */
const LOCKFILE_NAMES = ['pnpm-lock.yaml', 'package-lock.json'] as const;

/**
 * Every file the package step can write, as absolute paths: the server/client (and additional)
 * workspace `package.json` files {@link AddAppPackages} edits, every workspace `package.json`
 * {@link BumpPrefixedDependencies} may edit, and the lockfiles at the repo root and at the root
 * {@link RunPackageInstallAsync} installs from (an `mj dev workspace` parent, when the repo is a
 * member of one). A lockfile that does not exist yet is listed too, so a caller can tell one the
 * install created. Read-only. `node_modules` is not listed: it cannot be snapshotted.
 */
export function ListPackageStepFiles(options: PackageStepFileOptions): string[] {
  const files = new Set<string>();
  for (const target of buildTargetList(options)) {
    files.add(resolve(options.RepoRoot, target.Path, 'package.json'));
  }
  for (const pkgJson of findWorkspacePackageJsonFiles(options.RepoRoot)) {
    files.add(pkgJson);
  }
  const installRoot = ResolveInstallRoot(options.RepoRoot, options.PackageManager).Root;
  for (const root of new Set([resolve(options.RepoRoot), resolve(installRoot)])) {
    for (const lockfile of LOCKFILE_NAMES) {
      files.add(join(root, lockfile));
    }
  }
  const wsYaml = resolve(options.RepoRoot, 'pnpm-workspace.yaml');
  if (existsSync(wsYaml) || (options.PackageManager ?? DetectPackageManager(options.RepoRoot)) === 'pnpm') {
    files.add(wsYaml);
  }
  return [...files];
}

// ─────────────────────────────────────────────────────────────────────────────
// Host @memberjunction/* override pinning (#4602)
// ─────────────────────────────────────────────────────────────────────────────

/** Options for {@link DetectHostMjVersion} and {@link EnsureHostMjOverrides}. */
export type HostMjOverridesOptions = Pick<
  PackageManagerOptions,
  'RepoRoot' | 'ServerPackagePath' | 'ClientPackagePath' | 'AdditionalTargets' | 'PackageManager'
>;

/** Result of {@link EnsureHostMjOverrides}. */
export interface HostMjOverridesResult {
  /** Whether any override file was modified */
  Changed: boolean;
  /** The host's detected exact MJ version, or null when the host does not pin an exact version */
  HostVersion: string | null;
  /** Override file path written or inspected, when a pinned host version was detected */
  TargetFile?: string;
  /** Package manager whose override map was targeted */
  PackageManager?: PackageManagerType;
  /** Package names pinned in the override map */
  PinnedPackages: string[];
  /** Non-fatal warnings (preserved non-exact overrides, skipped npm EOVERRIDE conflicts, or unparseable YAML) */
  Warnings: string[];
}

/** Anchor MJ packages checked to identify the host's pinned MJ version. */
const HOST_MJ_ANCHOR_PACKAGES = ['@memberjunction/core', '@memberjunction/global', '@memberjunction/server'] as const;

/** Singleton MJ packages always pinned when not declared at a different version. */
const HOST_MJ_CORE_SINGLETONS = ['@memberjunction/core', '@memberjunction/global'] as const;

/** Matches an exact package name inside the `@memberjunction/` scope (no wildcards or ranges). */
const MJ_SCOPED_PACKAGE_NAME_RE = /^@memberjunction\/[a-z0-9._-]+$/;

/** Matches a bare exact semver version without range prefixes or protocols. */
const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Minimum semver major treated as part of the MJ monorepo release line when updating existing overrides. */
const MIN_MJ_RELEASE_LINE_MAJOR = 2;

/** First pnpm major that reads overrides exclusively from `pnpm-workspace.yaml`. */
const PNPM_WORKSPACE_ONLY_OVERRIDES_MAJOR = 11;

interface ParsedHostPackageJson {
  Path: string;
  Name?: string;
  Dependencies?: Record<string, string>;
  DevDependencies?: Record<string, string>;
  OptionalDependencies?: Record<string, string>;
  PeerDependencies?: Record<string, string>;
}

/** Returns true when `spec` is an exact bare semver version (e.g. `6.3.0-edge.6`, `6.2.8`). */
function IsExactSemverVersion(spec: string): boolean {
  const trimmed = spec.trim();
  return EXACT_SEMVER_RE.test(trimmed) && semver.valid(trimmed) === trimmed;
}

/** Returns true when `value` is an exact bare semver string on the MJ monorepo release line (major >= 2). */
function IsExactMjReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && IsExactSemverVersion(value) && semver.major(value.trim()) >= MIN_MJ_RELEASE_LINE_MAJOR;
}

/** Collects deduplicated host package.json paths across root, targets, and workspaces. */
function CollectHostPackageJsonPaths(options: HostMjOverridesOptions): string[] {
  const paths = new Set<string>();
  const rootPkg = resolve(options.RepoRoot, 'package.json');
  if (existsSync(rootPkg)) {
    paths.add(rootPkg);
  }
  for (const target of buildTargetList(options)) {
    const pkgPath = resolve(options.RepoRoot, target.Path, 'package.json');
    if (existsSync(pkgPath)) {
      paths.add(pkgPath);
    }
  }
  for (const pkgPath of findWorkspacePackageJsonFiles(options.RepoRoot)) {
    paths.add(pkgPath);
  }
  return [...paths];
}

/** Reads and parses each host package.json, skipping unreadable or malformed files. */
function ReadHostPackageJsons(paths: readonly string[]): ParsedHostPackageJson[] {
  const parsed: ParsedHostPackageJson[] = [];
  for (const pkgPath of paths) {
    try {
      const raw = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
        name?: unknown;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      parsed.push({
        Path: pkgPath,
        Name: typeof raw.name === 'string' ? raw.name : undefined,
        Dependencies: raw.dependencies,
        DevDependencies: raw.devDependencies,
        OptionalDependencies: raw.optionalDependencies,
        PeerDependencies: raw.peerDependencies,
      });
    } catch {
      // Unreadable or malformed package.json files are ignored during host detection.
    }
  }
  return parsed;
}

/** True when the repository itself defines `@memberjunction/core` or `@memberjunction/global` as a workspace package. */
function IsMjSourceMonorepo(hostPackages: readonly ParsedHostPackageJson[]): boolean {
  return hostPackages.some(
    (pkg) => pkg.Name === '@memberjunction/core' || pkg.Name === '@memberjunction/global',
  );
}

/**
 * Detects the host repository's exact pinned MemberJunction version from its workspace
 * `package.json` files (`@memberjunction/core`, `@memberjunction/global`, `@memberjunction/server`).
 *
 * Returns `null` when:
 * - the repo is inside an `mj dev workspace` or is the MJ source monorepo itself
 * - any anchor dependency uses `workspace:*`, `catalog:`, or a non-exact semver range
 * - host workspaces disagree on the pinned version, or no anchor package is declared
 */
export function DetectHostMjVersion(options: HostMjOverridesOptions): string | null {
  if (IsInsideDevWorkspace(options.RepoRoot)) {
    return null;
  }
  const hostPackages = ReadHostPackageJsons(CollectHostPackageJsonPaths(options));
  return DetectHostMjVersionFromPackages(hostPackages);
}

/** Core version detection over already-parsed host package.json files. */
function DetectHostMjVersionFromPackages(hostPackages: readonly ParsedHostPackageJson[]): string | null {
  if (IsMjSourceMonorepo(hostPackages)) {
    return null;
  }

  const checkSection = (getter: (pkg: ParsedHostPackageJson) => Record<string, string> | undefined): { Found: boolean; Version: string | null } => {
    const exactVersions = new Set<string>();
    let foundAny = false;
    for (const pkg of hostPackages) {
      const deps = getter(pkg);
      if (!deps) continue;
      for (const anchor of HOST_MJ_ANCHOR_PACKAGES) {
        const spec = deps[anchor];
        if (typeof spec !== 'string') continue;
        foundAny = true;
        if (!IsExactSemverVersion(spec)) {
          return { Found: true, Version: null };
        }
        exactVersions.add(spec.trim());
      }
    }
    if (!foundAny) return { Found: false, Version: null };
    return { Found: true, Version: exactVersions.size === 1 ? [...exactVersions][0] : null };
  };

  const fromDeps = checkSection((pkg) => pkg.Dependencies);
  if (fromDeps.Found) {
    return fromDeps.Version;
  }
  const fromDevDeps = checkSection((pkg) => pkg.DevDependencies);
  return fromDevDeps.Version;
}

/** Extracts `@memberjunction/<pkg>` names locked at `hostVersion` from the host's lockfile. */
function CollectLockfileMjPackages(repoRoot: string, hostVersion: string, pm: PackageManagerType): Set<string> {
  const result = new Set<string>();
  if (pm === 'pnpm') {
    const lockPath = resolve(repoRoot, 'pnpm-lock.yaml');
    if (!existsSync(lockPath)) return result;
    try {
      const content = readFileSync(lockPath, 'utf-8');
      const entryRe = /^\s{2}['"]?\/?(@memberjunction\/[a-z0-9._-]+)@([^'":(\s]+)/gm;
      let match: RegExpExecArray | null;
      while ((match = entryRe.exec(content)) !== null) {
        if (match[2] === hostVersion) {
          result.add(match[1]);
        }
      }
    } catch {
      // Ignore unreadable lockfiles.
    }
    return result;
  }

  if (pm === 'npm') {
    const lockPath = resolve(repoRoot, 'package-lock.json');
    if (!existsSync(lockPath)) return result;
    try {
      const parsed = JSON.parse(readFileSync(lockPath, 'utf-8')) as {
        packages?: Record<string, { version?: unknown }>;
      };
      if (parsed.packages && typeof parsed.packages === 'object') {
        for (const [key, entry] of Object.entries(parsed.packages)) {
          if (entry?.version !== hostVersion) continue;
          const marker = 'node_modules/';
          const idx = key.lastIndexOf(marker);
          if (idx === -1) continue;
          const pkgName = key.slice(idx + marker.length);
          if (MJ_SCOPED_PACKAGE_NAME_RE.test(pkgName)) {
            result.add(pkgName);
          }
        }
      }
    } catch {
      // Ignore unreadable lockfiles.
    }
  }

  return result;
}

/** Collects `@memberjunction/*` packages to pin at `hostVersion` and those declared at a different version. */
function CollectHostMjPackages(
  repoRoot: string,
  rootPkgPath: string,
  hostPackages: readonly ParsedHostPackageJson[],
  hostVersion: string,
  pm: PackageManagerType,
): { ToPin: string[]; DifferentVersion: Set<string>; Warnings: string[] } {
  const toPin = new Set<string>();
  const differentVersion = new Set<string>();
  const rootConflictSpecs = new Map<string, string>();
  const warnings: string[] = [];

  for (const pkg of hostPackages) {
    const isRoot = pkg.Path === rootPkgPath;
    const sections = isRoot
      ? [pkg.Dependencies, pkg.DevDependencies, pkg.OptionalDependencies, pkg.PeerDependencies]
      : [pkg.Dependencies, pkg.DevDependencies, pkg.OptionalDependencies];

    for (const section of sections) {
      if (!section) continue;
      for (const [name, spec] of Object.entries(section)) {
        if (!MJ_SCOPED_PACKAGE_NAME_RE.test(name) || typeof spec !== 'string') continue;
        const trimmed = spec.trim();
        if (trimmed === hostVersion) {
          toPin.add(name);
        } else {
          differentVersion.add(name);
          if (isRoot && pm === 'npm') {
            rootConflictSpecs.set(name, trimmed);
          }
        }
      }
    }
  }

  for (const pkgName of CollectLockfileMjPackages(repoRoot, hostVersion, pm)) {
    if (!differentVersion.has(pkgName)) {
      toPin.add(pkgName);
    }
  }

  for (const corePkg of HOST_MJ_CORE_SINGLETONS) {
    if (!differentVersion.has(corePkg)) {
      toPin.add(corePkg);
    }
  }

  // On npm, overriding a direct dependency of root package.json with a different spec fails with EOVERRIDE.
  if (pm === 'npm') {
    for (const [pkgName, rootSpec] of rootConflictSpecs) {
      toPin.delete(pkgName);
      differentVersion.add(pkgName);
      warnings.push(
        `Skipped npm override for '${pkgName}' because root package.json declares '${rootSpec}' (pinning to '${hostVersion}' would fail npm install with EOVERRIDE).`,
      );
    }
  }

  return { ToPin: [...toPin].sort(), DifferentVersion: differentVersion, Warnings: warnings };
}

/** True when `value` is a plain JSON object (non-null, non-array). */
function IsPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when an existing `@memberjunction/<pkg>` override entry tracks the MJ release line and should update with `hostVersion`. */
function ShouldUpdateExistingMjOverride(
  key: string,
  value: unknown,
  differentVersion: ReadonlySet<string>,
): boolean {
  if (!MJ_SCOPED_PACKAGE_NAME_RE.test(key)) return false;
  if (differentVersion.has(key)) return false;
  return IsExactMjReleaseVersion(value);
}

/** Parses the major version from a `packageManager` field like `pnpm@11.24.0`. */
function ParsePnpmPackageManagerMajor(packageManager: unknown): number | null {
  if (typeof packageManager !== 'string') return null;
  const match = /^pnpm@(\d+)(?:\.|$|\+)/.exec(packageManager.trim());
  return match ? Number(match[1]) : null;
}

/** Detects the pnpm major version from root `packageManager`, falling back to `pnpm --version`. */
function DetectPnpmMajorVersion(repoRoot: string, rootPkg: Record<string, unknown>): number | null {
  const fromField = ParsePnpmPackageManagerMajor(rootPkg.packageManager);
  if (fromField !== null) {
    return fromField;
  }
  try {
    const bin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
    const output = execFileSync(bin, ['--version'], {
      cwd: repoRoot,
      encoding: 'utf-8',
      timeout: 5000,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        npm_config_manage_package_manager_versions: 'false',
        pnpm_config_manage_package_manager_versions: 'false',
      },
    });
    const lines = String(output)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    for (let i = lines.length - 1; i >= 0; i--) {
      const match = /^(\d+)\.\d+\.\d+(?:[-+].*)?$/.exec(lines[i]);
      if (match) {
        return Number(match[1]);
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Formats an existing override value for warning messages. */
function FormatPreservedOverrideValue(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : JSON.stringify(value);
}

/** Merges host MJ pins into a JSON override object, preserving unrelated and host-authored non-exact entries. */
function MergeOverrideRecord(
  existing: Record<string, unknown> | undefined,
  packagesToPin: readonly string[],
  hostVersion: string,
  differentVersion: ReadonlySet<string>,
): { Merged: Record<string, unknown>; Changed: boolean; Pinned: string[]; Warnings: string[] } {
  const merged: Record<string, unknown> = existing ? { ...existing } : {};
  const pinned = new Set<string>();
  const warnings: string[] = [];
  let changed = false;

  for (const [key, value] of Object.entries(merged)) {
    if (ShouldUpdateExistingMjOverride(key, value, differentVersion)) {
      pinned.add(key);
      if (value !== hostVersion) {
        merged[key] = hostVersion;
        changed = true;
      }
    }
  }

  for (const pkgName of packagesToPin) {
    if (Object.prototype.hasOwnProperty.call(merged, pkgName)) {
      const existingValue = merged[pkgName];
      if (existingValue === hostVersion) {
        pinned.add(pkgName);
      } else if (IsExactMjReleaseVersion(existingValue)) {
        pinned.add(pkgName);
        merged[pkgName] = hostVersion;
        changed = true;
      } else {
        warnings.push(
          `Preserved existing non-exact override for '${pkgName}' (${FormatPreservedOverrideValue(existingValue)}) instead of pinning to ${hostVersion}.`,
        );
      }
    } else {
      pinned.add(pkgName);
      merged[pkgName] = hostVersion;
      changed = true;
    }
  }

  return { Merged: merged, Changed: changed, Pinned: [...pinned].sort(), Warnings: warnings };
}

/**
 * Ensures the host repository's package-manager override map pins every host `@memberjunction/*`
 * package to the host's exact pinned MJ version, preventing Open Apps with wider semver ranges
 * from resolving a second physical copy of `@memberjunction/core`, `@memberjunction/global`, or
 * other MJ packages (#4602).
 *
 * Writes explicit `@memberjunction/<pkg>` entries (pnpm 9–11 do not match wildcard `@scope/*`
 * selectors in overrides, and wildcards would break independently-versioned packages such as
 * `@memberjunction/skyway-*`). Preserves all unrelated user-defined overrides and non-exact host
 * overrides on `@memberjunction/*` packages, and skips hosts using `workspace:*`, `catalog:`,
 * semver ranges, `mj dev workspace`, or the MJ source monorepo.
 */
export function EnsureHostMjOverrides(options: HostMjOverridesOptions): HostMjOverridesResult {
  return EnsureHostMjOverridesInternal(options);
}

function EnsureHostMjOverridesInternal(
  options: HostMjOverridesOptions,
  snapshots?: Map<string, string | null>,
): HostMjOverridesResult {
  if (IsInsideDevWorkspace(options.RepoRoot)) {
    return { Changed: false, HostVersion: null, PinnedPackages: [], Warnings: [] };
  }

  const rootPkgPath = resolve(options.RepoRoot, 'package.json');
  let rootPkg: Record<string, unknown>;
  try {
    rootPkg = ParsePackageJson<Record<string, unknown>>(rootPkgPath);
  } catch {
    return { Changed: false, HostVersion: null, PinnedPackages: [], Warnings: [] };
  }

  const hostPackages = ReadHostPackageJsons(CollectHostPackageJsonPaths(options));
  const hostVersion = DetectHostMjVersionFromPackages(hostPackages);
  if (!hostVersion) {
    return { Changed: false, HostVersion: null, PinnedPackages: [], Warnings: [] };
  }

  const pm = options.PackageManager ?? DetectPackageManager(options.RepoRoot);
  const { ToPin: packagesToPin, DifferentVersion: differentVersion, Warnings: collectWarnings } = CollectHostMjPackages(
    options.RepoRoot,
    rootPkgPath,
    hostPackages,
    hostVersion,
    pm,
  );
  if (packagesToPin.length === 0) {
    return { Changed: false, HostVersion: hostVersion, PackageManager: pm, PinnedPackages: [], Warnings: collectWarnings };
  }

  if (pm === 'pnpm') {
    const pnpmBlock = IsPlainRecord(rootPkg.pnpm) ? rootPkg.pnpm : undefined;
    const hasPkgJsonOverrides = IsPlainRecord(pnpmBlock?.overrides);
    const wsYamlPath = resolve(options.RepoRoot, 'pnpm-workspace.yaml');
    let wsYamlContent: string | null = null;
    try {
      wsYamlContent = readFileSync(wsYamlPath, 'utf-8');
    } catch {
      wsYamlContent = null;
    }
    const pnpmMajor = DetectPnpmMajorVersion(options.RepoRoot, rootPkg);
    const isPnpmWorkspaceOnly = pnpmMajor !== null && pnpmMajor >= PNPM_WORKSPACE_ONLY_OVERRIDES_MAJOR;
    const useWorkspaceYaml =
      isPnpmWorkspaceOnly ||
      (!hasPkgJsonOverrides && wsYamlContent !== null && HasTopLevelYamlOverridesKey(wsYamlContent));

    if (useWorkspaceYaml) {
      const merged = MergePnpmWorkspaceYamlOverrides(
        wsYamlContent ?? '',
        packagesToPin,
        hostVersion,
        differentVersion,
        ShouldUpdateExistingMjOverride,
        IsExactMjReleaseVersion,
      );
      if (merged.Changed) {
        if (snapshots) SnapshotPackageJson(snapshots, wsYamlPath, true);
        writeFileSync(wsYamlPath, merged.Content, 'utf-8');
      }
      return {
        Changed: merged.Changed,
        HostVersion: hostVersion,
        TargetFile: wsYamlPath,
        PackageManager: pm,
        PinnedPackages: merged.Pinned,
        Warnings: [...collectWarnings, ...merged.Warnings],
      };
    }

    const existingOverrides = hasPkgJsonOverrides ? (pnpmBlock!.overrides as Record<string, unknown>) : undefined;
    const { Merged, Changed, Pinned, Warnings } = MergeOverrideRecord(existingOverrides, packagesToPin, hostVersion, differentVersion);
    if (Changed) {
      if (snapshots) SnapshotPackageJson(snapshots, rootPkgPath);
      const nextPnpm: Record<string, unknown> = pnpmBlock ? { ...pnpmBlock } : {};
      nextPnpm.overrides = Merged;
      rootPkg.pnpm = nextPnpm;
      writeFileSync(rootPkgPath, JSON.stringify(rootPkg, null, 2) + '\n', 'utf-8');
    }
    return {
      Changed,
      HostVersion: hostVersion,
      TargetFile: rootPkgPath,
      PackageManager: pm,
      PinnedPackages: Pinned,
      Warnings: [...collectWarnings, ...Warnings],
    };
  }

  const fieldName = pm === 'yarn' ? 'resolutions' : 'overrides';
  const existing = IsPlainRecord(rootPkg[fieldName]) ? (rootPkg[fieldName] as Record<string, unknown>) : undefined;
  const { Merged, Changed, Pinned, Warnings } = MergeOverrideRecord(existing, packagesToPin, hostVersion, differentVersion);
  if (Changed) {
    if (snapshots) SnapshotPackageJson(snapshots, rootPkgPath);
    rootPkg[fieldName] = Merged;
    writeFileSync(rootPkgPath, JSON.stringify(rootPkg, null, 2) + '\n', 'utf-8');
  }
  return {
    Changed,
    HostVersion: hostVersion,
    TargetFile: rootPkgPath,
    PackageManager: pm,
    PinnedPackages: Pinned,
    Warnings: [...collectWarnings, ...Warnings],
  };
}

/**
 * Finds all package.json files in a monorepo workspace, excluding node_modules and dist.
 */
function findWorkspacePackageJsonFiles(repoRoot: string): string[] {
  const results: string[] = [];
  const rootPkg = resolve(repoRoot, 'package.json');
  if (existsSync(rootPkg)) {
    results.push(rootPkg);
  }

  // Read workspace globs from root package.json (and pnpm-workspace.yaml when present)
  const globs = new Set<string>();
  try {
    const rootContent: { workspaces?: string[] | { packages?: string[] } } =
      JSON.parse(readFileSync(rootPkg, 'utf-8'));
    const pkgGlobs = Array.isArray(rootContent.workspaces)
      ? rootContent.workspaces
      : rootContent.workspaces?.packages ?? [];
    for (const glob of pkgGlobs) globs.add(glob);
  } catch {
    // If we can't read root package.json, fall back to pnpm-workspace.yaml
  }

  const wsYaml = resolve(repoRoot, 'pnpm-workspace.yaml');
  if (existsSync(wsYaml)) {
    try {
      const content = readFileSync(wsYaml, 'utf-8');
      const lines = content.split(/\r?\n/);
      let inPackages = false;
      for (const line of lines) {
        if (/^packages:[ \t]*(?:#.*)?$/.test(line)) {
          inPackages = true;
          continue;
        }
        if (inPackages) {
          if (line.trim() === '' || /^\s*#/.test(line)) continue;
          if (!/^\s/.test(line)) break;
          const item = /^\s+-\s+(['"]?)(.+?)\1(?:\s+#.*)?$/.exec(line);
          if (item && !item[2].startsWith('!')) {
            globs.add(item[2]);
          }
        }
      }
    } catch {
      // Ignore unreadable pnpm-workspace.yaml
    }
  }

  if (typeof readdirSync !== 'function') {
    return results;
  }

  const seen = new Set<string>(results);
  for (const glob of globs) {
    // Support simple globs like "packages/*" and "apps/*"
    const baseDir = resolve(repoRoot, glob.replace(/\/?\*.*$/, ''));
    if (!existsSync(baseDir)) continue;

    try {
      const entries: string[] = readdirSync(baseDir);
      for (const entry of entries) {
        const pkgPath = resolve(baseDir, entry, 'package.json');
        if (!seen.has(pkgPath) && existsSync(pkgPath)) {
          seen.add(pkgPath);
          results.push(pkgPath);
        }
      }
    } catch {
      // Ignore unreadable workspace directories
    }
  }

  return results;
}
