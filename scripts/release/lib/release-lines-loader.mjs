/**
 * Canonical `release-lines.json` Loader.
 *
 * `release-lines.json` is maintained strictly on `next` (see `publish.yml`); copies sitting
 * on `lts/*` or `main` branches are stale snapshots from branch cut time. When running against
 * an `lts/*` or detached checkout:
 *   - Prefer `git show origin/next:release-lines.json` and record its commit SHA.
 *   - In live mode (`strictOriginNext: true`), FAIL CLOSED if `origin/next:release-lines.json`
 *     cannot be read so an operator can never accidentally plan or bypass embargo from a stale
 *     LTS ledger snapshot (R3-L3).
 *
 * Pure Node.js stdlib.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function tryGit(repoRoot, args) {
    try {
        return execFileSync('git', args, {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch {
        return null;
    }
}

export function loadCanonicalReleaseLinesWithMeta(repoRoot, { strictOriginNext = false } = {}) {
    const currentBranch = (tryGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? '').trim();

    // A-M4: In strictOriginNext (live) mode, ALWAYS read authoritative origin/next:release-lines.json
    // even when checked out on local `next` (never fall back silently to a stale local working tree!).
    if (strictOriginNext || (currentBranch && currentBranch !== 'next')) {
        const originRaw = tryGit(repoRoot, ['show', 'origin/next:release-lines.json']);
        if (originRaw !== null) {
            const sha = (tryGit(repoRoot, ['rev-parse', 'origin/next']) ?? '').trim() || null;
            return { doc: JSON.parse(originRaw), source: 'origin/next', sourceCommitSha: sha };
        }
        if (strictOriginNext) {
            throw new Error(
                `cannot read canonical origin/next:release-lines.json from branch "${currentBranch || 'HEAD'}" in live mode — run 'git fetch origin next' before proceeding (refusing stale local snapshot)`
            );
        }
        const localNextRaw = tryGit(repoRoot, ['show', 'next:release-lines.json']);
        if (localNextRaw !== null) {
            const sha = (tryGit(repoRoot, ['rev-parse', 'next']) ?? '').trim() || null;
            return { doc: JSON.parse(localNextRaw), source: 'local/next', sourceCommitSha: sha };
        }
    }

    const localPath = join(repoRoot, 'release-lines.json');
    if (existsSync(localPath)) {
        const sha = (tryGit(repoRoot, ['rev-parse', 'HEAD']) ?? '').trim() || null;
        return { doc: JSON.parse(readFileSync(localPath, 'utf8')), source: 'working-tree', sourceCommitSha: sha };
    }
    return { doc: null, source: 'missing', sourceCommitSha: null };
}

export function loadCanonicalReleaseLines(repoRoot, opts = {}) {
    return loadCanonicalReleaseLinesWithMeta(repoRoot, opts).doc;
}
