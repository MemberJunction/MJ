import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_MANIFEST_PATH = fileURLToPath(new URL('./dag-manifest.json', import.meta.url));

/** Load and parse a release-certification DAG manifest JSON file. */
export function LoadDagManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);
    if (!manifest || !Array.isArray(manifest.nodes)) {
        throw new Error(`Invalid DAG manifest at ${manifestPath}: missing 'nodes' array`);
    }
    return manifest;
}

/**
 * Validate DAG acyclicity, missing references, and return a deterministic topological order
 * sorted by `(layer, id)` so the AI Build Engineer always walks layers in reproducible order.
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
    const ordered = topologicalSort(byId, activeSet);
    return ordered;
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

/** Count `.sql` migration files recursively inside a directory (0 if absent). */
export function CountSqlFiles(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) {
        return 0;
    }
    let count = 0;
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && entry.name.endsWith('.sql')) {
                count++;
            }
        }
    };
    walk(dirPath);
    return count;
}

/**
 * Inspect SQL Server vs PostgreSQL migration parity for a repository directory.
 */
export function InspectRepoMigrationParity(repoDir, node) {
    const sqlDir = node.migrationsDir ? path.join(repoDir, node.migrationsDir) : null;
    const pgDir = node.pgMigrationsDir ? path.join(repoDir, node.pgMigrationsDir) : null;
    const sqlCount = CountSqlFiles(sqlDir);
    const pgCount = CountSqlFiles(pgDir);
    // R2-07: PostgreSQL split migrations produce >= 1 .pg.sql per SQL migration; pgCount < sqlCount proves missing PG parity.
    const missingPgParity = Boolean(node.requiresPg && sqlCount > 0 && pgCount < sqlCount);
    return {
        sqlMigrations: sqlCount,
        pgMigrations: pgCount,
        pgParityGap: missingPgParity,
    };
}
