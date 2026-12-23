/**
 * @fileoverview Automatic `mj-app.json` dependency DAG discovery for cloned OpenApp / BizApp repos.
 * Reads `mj-app.json` where `dependencies` is an object map (`Record<string, { version?, repository? }>`),
 * tolerating omitted `dependencies` for Level 1 apps (such as `mj-bizapps-common` and `mj-bizapps-sonar`),
 * and computes exact topological levels (Level 0 = `core-mj`, Level 1 = zero-BizApp-dep apps, Level 2..N = downstream).
 */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_ESTATE_DAG, ESTATE_CERT_SCHEMA_VERSION, GroupEstateLayersIntoLevels } from './planner.js';
import type { EstateDagConfig, EstateLayerConfig } from './types.js';

/** Raw subset of an OpenApp repository's committed `mj-app.json` manifest. */
export interface OpenAppDependencyEntry {
  version?: string; // case-violation-ok-legacy-back-compat: mirrors mj-app.json key on disk
  repository?: string; // case-violation-ok-legacy-back-compat: mirrors mj-app.json key on disk
}

/** Raw subset of `mj-app.json` parsed by {@link DiscoverOpenAppDagFromRepos}. */
export interface DiscoveredOpenAppManifest {
  /** Unique OpenApp slug declared in `mj-app.json` (`name`). */
  AppSlug: string;
  /** Repository URL or slug (optional). */
  Repo?: string;
  /** Upstream OpenApp slugs parsed from `Object.keys(manifest.dependencies ?? {})`. */
  Dependencies: string[];
  /** Absolute directory path of the cloned repository. */
  RepoDir?: string;
}

/** Options controlling {@link DiscoverOpenAppDagFromRepos}. */
export interface DiscoverOpenAppDagOptions {
  /** Parent directory containing cloned BizApp repositories (each child with `mj-app.json` is discovered). */
  ReposDir?: string;
  /** Explicit cloned BizApp repository directories (overrides scanning `ReposDir`). */
  RepoPaths?: readonly string[];
  /** Optional override for the Level 0 `core-mj` layer configuration. */
  CoreMjLayer?: EstateLayerConfig;
  /** Optional per-app overrides merged into discovered {@link EstateLayerConfig} entries. */
  LayerOverrides?: Readonly<Record<string, Partial<EstateLayerConfig>>>;
  /** Optional default per-step timeout forwarded onto the emitted DAG config. */
  DefaultStepTimeoutMs?: number;
  /** Optional default kill/teardown grace period forwarded onto the emitted DAG config. */
  DefaultKillGraceMs?: number;
}

const APP_MANIFEST_FILENAME = 'mj-app.json';
const CORE_MJ_SLUG = 'core-mj';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses raw `mj-app.json` JSON text into a {@link DiscoveredOpenAppManifest}.
 * Strictly expects `dependencies` (when present) to be an object map — never an array —
 * matching MemberJunction's live `mj-app.json` contract.
 */
export function ParseOpenAppManifestJson(
  rawJson: string,
  sourcePath: string,
  repoDir?: string,
): DiscoveredOpenAppManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse OpenApp manifest '${sourcePath}': ${detail}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid OpenApp manifest '${sourcePath}': expected a JSON object`);
  }
  if (typeof parsed.name !== 'string' || parsed.name.trim().length === 0) {
    throw new Error(`Invalid OpenApp manifest '${sourcePath}': 'name' must be a non-empty string`);
  }
  const depsRaw = parsed.dependencies;
  let dependencies: string[] = [];
  if (depsRaw !== undefined && depsRaw !== null) {
    if (!isPlainObject(depsRaw)) {
      throw new Error(
        `Invalid OpenApp manifest '${sourcePath}': 'dependencies' must be an object map (not an array or primitive)`,
      );
    }
    dependencies = Object.keys(depsRaw)
      .map((dep) => dep.trim())
      .filter((dep) => dep.length > 0 && dep !== CORE_MJ_SLUG)
      .sort();
  }
  const repo = typeof parsed.repository === 'string' && parsed.repository.trim().length > 0
    ? parsed.repository.trim()
    : undefined;

  return {
    AppSlug: parsed.name.trim(),
    Repo: repo,
    Dependencies: dependencies,
    RepoDir: repoDir,
  };
}

/**
 * Builds a level-annotated {@link EstateDagConfig} from parsed OpenApp manifests,
 * anchoring `core-mj` at Level 0 and assigning every zero-BizApp-dep app to Level 1.
 * Rejects duplicate app slugs, unknown dependencies, and cycles.
 */
export function BuildOpenAppDagFromManifests(
  manifests: readonly DiscoveredOpenAppManifest[],
  options: Omit<DiscoverOpenAppDagOptions, 'ReposDir' | 'RepoPaths'> = {},
): EstateDagConfig {
  const coreOverride = options.LayerOverrides?.[CORE_MJ_SLUG];
  const baseCore = options.CoreMjLayer ?? DEFAULT_ESTATE_DAG.Layers[0];
  const coreLayer: EstateLayerConfig = {
    ...baseCore,
    ...coreOverride,
    AppSlug: CORE_MJ_SLUG,
    Layer: 0,
    DependsOn: [],
  };

  const seen = new Set<string>([CORE_MJ_SLUG]);
  const preliminary: EstateLayerConfig[] = [coreLayer];

  for (const manifest of manifests) {
    if (seen.has(manifest.AppSlug)) {
      throw new Error(`Duplicate OpenApp slug '${manifest.AppSlug}' encountered during DAG discovery`);
    }
    seen.add(manifest.AppSlug);
    const override = options.LayerOverrides?.[manifest.AppSlug];
    const deps = manifest.Dependencies.length > 0
      ? [...new Set(manifest.Dependencies.filter((d) => d !== CORE_MJ_SLUG))].sort()
      : [CORE_MJ_SLUG];
    const worldManifestCandidate = manifest.RepoDir
      ? path.join(manifest.RepoDir, 'world-manifest.json')
      : undefined;
    const defaultWorldManifestPath =
      worldManifestCandidate && existsSync(worldManifestCandidate) ? worldManifestCandidate : undefined;

    preliminary.push({
      AppSlug: manifest.AppSlug,
      Layer: 1,
      DependsOn: deps,
      ...(manifest.Repo ? { Repo: manifest.Repo } : {}),
      ...(defaultWorldManifestPath ? { WorldManifestPath: defaultWorldManifestPath } : {}),
      ...override,
      // Keep AppSlug consistent with manifest key even if override supplies partial metadata
      ...(override ? { AppSlug: manifest.AppSlug } : {}),
    });
  }

  // Validate dependencies & compute true topological levels via Kahn wave BFS
  const levels = GroupEstateLayersIntoLevels(preliminary);
  const leveledLayers: EstateLayerConfig[] = [];
  for (let levelIndex = 0; levelIndex < levels.length; levelIndex += 1) {
    for (const layer of levels[levelIndex]) {
      leveledLayers.push({
        ...layer,
        Layer: levelIndex,
        DependsOn: [...layer.DependsOn],
      });
    }
  }

  return {
    SchemaVersion: ESTATE_CERT_SCHEMA_VERSION,
    Layers: leveledLayers,
    ...(options.DefaultStepTimeoutMs !== undefined ? { DefaultStepTimeoutMs: options.DefaultStepTimeoutMs } : {}),
    ...(options.DefaultKillGraceMs !== undefined ? { DefaultKillGraceMs: options.DefaultKillGraceMs } : {}),
  };
}

async function resolveRepoDirectories(options: DiscoverOpenAppDagOptions): Promise<{ Dir: string; Explicit: boolean }[]> {
  if (options.RepoPaths) {
    return options.RepoPaths.map((dir) => ({ Dir: path.resolve(dir), Explicit: true }));
  }
  if (!options.ReposDir) {
    throw new Error('DiscoverOpenAppDagFromRepos requires either ReposDir or RepoPaths');
  }
  const root = path.resolve(options.ReposDir);
  const entries = await readdir(root, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({ Dir: path.join(root, entry.name), Explicit: false }));
}

/**
 * Discovers cloned OpenApp / BizApp repositories on disk, parses each repo's `mj-app.json`
 * (`Object.keys(manifest.dependencies ?? {})`), and returns a validated, topologically leveled
 * {@link EstateDagConfig} with `core-mj` at Level 0.
 */
export async function DiscoverOpenAppDagFromRepos(
  options: DiscoverOpenAppDagOptions,
): Promise<EstateDagConfig> {
  const candidates = await resolveRepoDirectories(options);
  const manifests: DiscoveredOpenAppManifest[] = [];

  for (const candidate of candidates) {
    const manifestPath = path.join(candidate.Dir, APP_MANIFEST_FILENAME);
    if (!existsSync(manifestPath)) {
      if (candidate.Explicit) {
        throw new Error(`Explicit repo directory '${candidate.Dir}' is missing '${APP_MANIFEST_FILENAME}'`);
      }
      continue;
    }
    const rawJson = await readFile(manifestPath, 'utf8');
    const parsed = ParseOpenAppManifestJson(rawJson, manifestPath, candidate.Dir);
    if (parsed.AppSlug === CORE_MJ_SLUG) {
      continue;
    }
    manifests.push(parsed);
  }

  return BuildOpenAppDagFromManifests(manifests, options);
}
