#!/usr/bin/env node
/**
 * Strict verifier for `pre-publish-checkpoint.json` invoked by `.github/workflows/publish.yml`.
 *
 * Enforces:
 *   - Malformed JSON or tampered `checkpointHash` ALWAYS fails closed (exit 1) — never silently
 *     falls back to ordinary versioning.
 *   - When recovery binding inputs (`--expected-checkpoint-hash`, `--expected-release-sha`,
 *     `--expected-target-version`) are supplied, refuses missing file OR any mismatch (exit 1).
 *   - For any untagged outstanding checkpoint (or recovery dispatch), asserts exact version match
 *     against `packages/MJServer/package.json` and full repository tree integrity (allowing only
 *     `pre-publish-checkpoint.json` and `packages/GraphQLDataProvider/src/version.generated.ts`).
 *   - Supports both standard merge-commit ancestry AND squash/rebase-merged prep PRs via
 *     cryptographic `releaseTreeSha` verification.
 *
 * Pure Node.js stdlib.
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { computeCanonicalHash } from '../../scripts/release/lib/receipts.mjs';

export const ALLOWED_POST_CHECKPOINT_PATHS = new Set([
    'pre-publish-checkpoint.json',
    'packages/GraphQLDataProvider/src/version.generated.ts',
]);

function gitOk(repoRoot, args) {
    try {
        execFileSync('git', args, { cwd: repoRoot, stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

function gitOut(repoRoot, args) {
    return execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
    }).trim();
}

/**
 * Compute a deterministic SHA-256 hash of every tracked file blob in `ref`, excluding
 * post-checkpoint metadata files (`pre-publish-checkpoint.json` and
 * `packages/GraphQLDataProvider/src/version.generated.ts`). Identical source trees produce
 * the exact same hash across merge commits, squash merges, and rebase merges.
 */
export function computeReleaseTreeHash(repoRoot, ref = 'HEAD') {
    const raw = execFileSync('git', ['ls-tree', '-r', '-z', ref], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
    });
    const entries = raw
        .split('\0')
        .filter(Boolean)
        .filter((line) => {
            const tabIdx = line.indexOf('\t');
            if (tabIdx < 0) return true;
            const filePath = line.slice(tabIdx + 1);
            return !ALLOWED_POST_CHECKPOINT_PATHS.has(filePath);
        })
        .sort();
    return crypto.createHash('sha256').update(entries.join('\n')).digest('hex');
}

export function verifyPrePublishCheckpoint({
    repoRoot = process.cwd(),
    expectedCheckpointHash = '',
    expectedReleaseSha = '',
    expectedTargetVersion = '',
} = {}) {
    const recoveryRequested = Boolean(expectedCheckpointHash || expectedReleaseSha || expectedTargetVersion);
    const ckptPath = join(repoRoot, 'pre-publish-checkpoint.json');
    const serverPkgPath = join(repoRoot, 'packages', 'MJServer', 'package.json');

    if (!existsSync(ckptPath)) {
        if (recoveryRequested) {
            throw new Error(
                'Recovery dispatch requested checkpoint binding, but pre-publish-checkpoint.json is missing — refusing ordinary versioning fallback.'
            );
        }
        return { checkpointVerified: false, reason: 'no_checkpoint_file' };
    }

    let doc;
    try {
        doc = JSON.parse(readFileSync(ckptPath, 'utf8'));
    } catch (err) {
        throw new Error(`pre-publish-checkpoint.json is malformed JSON (${err.message}) — refusing to silently fall back to ordinary versioning.`);
    }

    if (!doc || typeof doc !== 'object' || typeof doc.targetVersion !== 'string' || !doc.targetVersion || typeof doc.releaseSha !== 'string' || !doc.releaseSha || typeof doc.checkpointHash !== 'string' || !doc.checkpointHash) {
        throw new Error('pre-publish-checkpoint.json is missing required fields (targetVersion, releaseSha, checkpointHash) — failing closed.');
    }

    const computedHash = computeCanonicalHash(doc, 'checkpointHash');
    if (computedHash !== doc.checkpointHash) {
        throw new Error(
            `pre-publish-checkpoint.json failed SHA-256 integrity verification (expected ${computedHash}, found ${doc.checkpointHash}) — refusing to trust checkpoint.`
        );
    }

    const tagExists = gitOk(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/tags/v${doc.targetVersion}`]);
    if (tagExists && !recoveryRequested) {
        return { checkpointVerified: false, reason: 'already_tagged_historical_checkpoint', targetVersion: doc.targetVersion };
    }

    // Outstanding untagged checkpoint OR explicit recovery dispatch — validate EVERY invariant strictly!
    if (expectedCheckpointHash && doc.checkpointHash !== expectedCheckpointHash) {
        throw new Error(`Checkpoint hash mismatch: expected ${expectedCheckpointHash}, found ${doc.checkpointHash}.`);
    }
    if (expectedReleaseSha && doc.releaseSha !== expectedReleaseSha) {
        throw new Error(`Checkpoint releaseSha mismatch: expected ${expectedReleaseSha}, found ${doc.releaseSha}.`);
    }
    if (expectedTargetVersion && doc.targetVersion !== expectedTargetVersion) {
        throw new Error(`Checkpoint targetVersion mismatch: expected ${expectedTargetVersion}, found ${doc.targetVersion}.`);
    }

    if (!existsSync(serverPkgPath)) {
        throw new Error(`packages/MJServer/package.json not found in ${repoRoot}`);
    }
    const currentPkgVer = JSON.parse(readFileSync(serverPkgPath, 'utf8')).version;
    if (doc.targetVersion !== currentPkgVer) {
        throw new Error(
            `Outstanding checkpoint targets v${doc.targetVersion}, but packages/MJServer/package.json is v${currentPkgVer} — refusing to fall back to re-versioning.`
        );
    }

    const headSha = gitOut(repoRoot, ['rev-parse', 'HEAD']);
    const isAncestor = gitOk(repoRoot, ['merge-base', '--is-ancestor', doc.releaseSha, headSha]);
    let verificationMode = 'ancestry-diff';

    if (isAncestor) {
        const diffArgs = [
            'diff',
            '--quiet',
            doc.releaseSha,
            headSha,
            '--',
            '.',
            ':!pre-publish-checkpoint.json',
            ':!packages/GraphQLDataProvider/src/version.generated.ts',
        ];
        if (!gitOk(repoRoot, diffArgs)) {
            throw new Error(
                `Repository inputs drifted between checkpoint releaseSha ${doc.releaseSha} and HEAD (${headSha}) — refusing to publish mutated tree under v${doc.targetVersion}.`
            );
        }
    } else if (typeof doc.releaseTreeSha === 'string' && doc.releaseTreeSha.length === 64) {
        // Support squash- or rebase-merged prep PRs when the tracked repository tree matches
        // the frozen checkpoint tree cryptographically (excluding post-checkpoint metadata files).
        const headTreeSha = computeReleaseTreeHash(repoRoot, headSha);
        if (headTreeSha !== doc.releaseTreeSha) {
            throw new Error(
                `Repository tree hash mismatch for non-ancestor HEAD (${headSha}): expected releaseTreeSha ${doc.releaseTreeSha}, found ${headTreeSha} — refusing to publish mutated tree under v${doc.targetVersion}.`
            );
        }
        verificationMode = 'tree-hash-squash-or-rebase';
    } else {
        throw new Error(
            `Checkpoint releaseSha ${doc.releaseSha} is not an ancestor of HEAD (${headSha}) and checkpoint has no releaseTreeSha — refusing to publish.`
        );
    }

    return {
        checkpointVerified: true,
        verificationMode,
        targetVersion: doc.targetVersion,
        releaseSha: doc.releaseSha,
        releaseTreeSha: doc.releaseTreeSha ?? null,
        checkpointHash: doc.checkpointHash,
    };
}

function isDirectEntrypoint(metaUrl) {
    if (!process.argv[1]) return false;
    try {
        return metaUrl === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return metaUrl === pathToFileURL(resolve(process.argv[1])).href;
    }
}

if (isDirectEntrypoint(import.meta.url)) {
    const argv = process.argv.slice(2);
    const opts = { repoRoot: process.cwd(), expectedCheckpointHash: '', expectedReleaseSha: '', expectedTargetVersion: '' };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--repo-root') opts.repoRoot = argv[++i] ?? '';
        else if (argv[i] === '--expected-checkpoint-hash') opts.expectedCheckpointHash = argv[++i] ?? '';
        else if (argv[i] === '--expected-release-sha') opts.expectedReleaseSha = argv[++i] ?? '';
        else if (argv[i] === '--expected-target-version') opts.expectedTargetVersion = argv[++i] ?? '';
    }
    try {
        const res = verifyPrePublishCheckpoint(opts);
        console.log(JSON.stringify(res));
        process.exit(0);
    } catch (err) {
        console.error(`::error::${err.message}`);
        process.exit(1);
    }
}
