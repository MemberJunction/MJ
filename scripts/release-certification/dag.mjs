import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_MANIFEST_PATH = fileURLToPath(new URL('./dag-manifest.json', import.meta.url));

/** Load and parse a release-certification DAG manifest JSON file. */
export function LoadDagManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
    const resolved = manifestPath || DEFAULT_MANIFEST_PATH;
    const raw = fs.readFileSync(resolved, 'utf8');
    const manifest = JSON.parse(raw);
    if (!manifest || !Array.isArray(manifest.nodes)) {
        throw new Error(`Invalid DAG manifest at ${resolved}: missing 'nodes' array`);
    }
    if (!manifest.profiles || typeof manifest.profiles !== 'object') {
        throw new Error(`Invalid DAG manifest at ${resolved}: missing 'profiles' object`);
    }
    return manifest;
}

/**
 * Resolve target node IDs for a named profile strictly — throws on unknown profile names
 * rather than silently falling back to an empty selection or walking the entire manifest.
 */
export function ResolveProfileTargetIds(manifest, profileName) {
    const profiles = manifest?.profiles ?? {};
    if (!Object.prototype.hasOwnProperty.call(profiles, profileName)) {
        const available = Object.keys(profiles).sort().join(', ');
        throw new Error(`Unknown certification profile '${String(profileName)}'. Available profiles: ${available}`);
    }
    const targetIds = profiles[profileName];
    if (!Array.isArray(targetIds) || targetIds.length === 0) {
        throw new Error(`Certification profile '${profileName}' has no target nodes`);
    }
    return targetIds;
}

/**
 * Validate DAG acyclicity, missing references, and return a deterministic topological order
 * sorted by `(layer, id)` so layers always execute in reproducible order.
 *
 * When `targetIds` is non-empty, automatically includes all transitive upstream dependencies.
 */
export function ResolveExecutionPlan(manifest, targetIds = []) {
    const byId = new Map();
    for (const node of manifest.nodes) {
        if (!node.id || byId.has(node.id)) {
            throw new Error(`Duplicate or missing DAG node id: '${String(node.id)}'`);
        }
        byId.set(node.id, node);
    }

    for (const node of manifest.nodes) {
        for (const dep of node.dependsOn ?? []) {
            if (!byId.has(dep)) {
                throw new Error(`DAG node '${node.id}' declares unknown dependency '${dep}'`);
            }
        }
    }

    const activeSet = collectTransitiveClosure(byId, targetIds);
    return topologicalSort(byId, activeSet);
}

function collectTransitiveClosure(byId, targetIds) {
    if (!targetIds || targetIds.length === 0) {
        return new Set(byId.keys());
    }
    const visited = new Set();
    const visit = (id) => {
        if (!byId.has(id)) {
            throw new Error(`Unknown app id in target selection: '${id}'`);
        }
        if (visited.has(id)) {
            return;
        }
        visited.add(id);
        for (const dep of byId.get(id).dependsOn ?? []) {
            visit(dep);
        }
    };
    for (const id of targetIds) {
        visit(id);
    }
    return visited;
}

function topologicalSort(byId, activeSet) {
    const state = new Map(); // 0=unvisited, 1=visiting, 2=done
    const stack = [];
    const result = [];

    const sortedActiveIds = [...activeSet].sort((a, b) => {
        const na = byId.get(a);
        const nb = byId.get(b);
        return (na.layer ?? 0) - (nb.layer ?? 0) || a.localeCompare(b);
    });

    const dfs = (id) => {
        const st = state.get(id) ?? 0;
        if (st === 1) {
            const cycleStart = stack.indexOf(id);
            const cycle = [...stack.slice(cycleStart), id].join(' -> ');
            throw new Error(`Cycle detected in OpenApp DAG: ${cycle}`);
        }
        if (st === 2) {
            return;
        }
        state.set(id, 1);
        stack.push(id);
        const node = byId.get(id);
        const deps = [...(node.dependsOn ?? [])].filter((d) => activeSet.has(d)).sort();
        for (const dep of deps) {
            dfs(dep);
        }
        stack.pop();
        state.set(id, 2);
        result.push(node);
    };

    for (const id of sortedActiveIds) {
        dfs(id);
    }
    return result;
}

/**
 * Read a downstream repository's `mj-app.json` and reconcile its declared `dependencies`
 * against the DAG manifest node's `dependsOn` list.
 */
export function ReadAppManifestDependencies(repoDir, node, allManifestNodes = []) {
    const manifestPath = path.join(repoDir, 'mj-app.json');
    if (!fs.existsSync(manifestPath)) {
        return { manifestValid: false, appName: null, declaredDependencies: [], missingFromDag: [], externalDependencies: [] };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const manifestValid = Boolean(parsed && typeof parsed.name === 'string' && parsed.manifestVersion);
        if (!manifestValid) {
            return { manifestValid: false, appName: null, declaredDependencies: [], missingFromDag: [], externalDependencies: [] };
        }
        const rawDeps = parsed.dependencies && typeof parsed.dependencies === 'object'
            ? Object.keys(parsed.dependencies)
            : [];
        const nameToId = new Map();
        for (const mNode of allManifestNodes) {
            nameToId.set(mNode.id, mNode.id);
            if (mNode.manifestName) {
                nameToId.set(mNode.manifestName, mNode.id);
            }
        }
        const knownDeclaredIds = [];
        const externalDependencies = [];
        for (const depKey of rawDeps) {
            const mapped = nameToId.get(depKey);
            if (mapped) {
                knownDeclaredIds.push(mapped);
            } else {
                externalDependencies.push(depKey);
            }
        }
        const dagDeps = new Set(node.dependsOn ?? []);
        const missingFromDag = knownDeclaredIds.filter((depId) => !dagDeps.has(depId));
        return {
            manifestValid: true,
            appName: parsed.name,
            declaredDependencies: rawDeps,
            missingFromDag,
            externalDependencies,
        };
    } catch {
        return { manifestValid: false, appName: null, declaredDependencies: [], missingFromDag: [], externalDependencies: [] };
    }
}

/** List all `.sql` migration files recursively inside a directory as normalized relative paths. */
export function ListSqlFiles(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) {
        return [];
    }
    const files = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && entry.name.endsWith('.sql')) {
                files.push(path.relative(dirPath, full).split(path.sep).join('/'));
            }
        }
    };
    walk(dirPath);
    return files.sort();
}

/** Count `.sql` migration files recursively inside a directory (0 if absent). */
export function CountSqlFiles(dirPath) {
    return ListSqlFiles(dirPath).length;
}

/**
 * Normalize a SQL or PostgreSQL migration filename to a comparable stem.
 * Handles standard `.pg.sql`, split-part suffixes (`_part1.pg.sql`, `.part1.pg.sql`, `_1.pg.sql`),
 * and leading Flyway version timestamps (`V202607011200__...`).
 */
export function NormalizeMigrationStem(relativeFilePath) {
    const base = path.basename(relativeFilePath).toLowerCase();
    const withoutExt = base.replace(/\.pg\.sql$/, '').replace(/\.sql$/, '');
    // Strip split-migration part suffixes such as `_part1`, `.part2`, `_schema`, `_data`, `_codegen`
    const withoutPart = withoutExt.replace(/(?:[._]part\d+|_(?:ddl|dml|schema|data|codegen|grants|views|procs|rls)|\.\d+)$/i, '');
    return withoutPart;
}

/**
 * Inspect SQL Server vs PostgreSQL migration parity for a repository directory.
 * Matches every SQL migration stem against PostgreSQL `.pg.sql` stems (not merely total file counts)
 * so an extra split file can never mask a missing PostgreSQL migration.
 */
export function InspectRepoMigrationParity(repoDir, node) {
    const sqlDir = node.migrationsDir ? path.join(repoDir, node.migrationsDir) : null;
    const pgDir = node.pgMigrationsDir ? path.join(repoDir, node.pgMigrationsDir) : null;
    const sqlFiles = ListSqlFiles(sqlDir);
    const pgFiles = ListSqlFiles(pgDir);

    const pgStems = new Set();
    for (const pgFile of pgFiles) {
        pgStems.add(NormalizeMigrationStem(pgFile));
    }

    const missingPgMigrations = [];
    for (const sqlFile of sqlFiles) {
        const stem = NormalizeMigrationStem(sqlFile);
        if (!pgStems.has(stem)) {
            missingPgMigrations.push(sqlFile);
        }
    }

    const missingPgParity = Boolean(
        node.requiresPg &&
        sqlFiles.length > 0 &&
        (missingPgMigrations.length > 0 || pgFiles.length < sqlFiles.length)
    );
    return {
        sqlMigrations: sqlFiles.length,
        pgMigrations: pgFiles.length,
        missingPgMigrations,
        pgParityGap: missingPgParity,
    };
}
