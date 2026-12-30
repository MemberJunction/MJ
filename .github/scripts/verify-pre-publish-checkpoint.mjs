#!/usr/bin/env node
/**
 * Strict verifier for `pre-publish-checkpoint.json` invoked by `.github/workflows/publish.yml`.
 *
 * Enforces (A-H4, A-H5, A-H6):
 *   - Malformed JSON or tampered `checkpointHash` ALWAYS fails closed (exit 1) — never silently
 *     falls back to ordinary versioning!
 *   - When recovery binding inputs (`--expected-checkpoint-hash`, `--expected-release-sha`,
 *     `--expected-target-version`) are supplied, refuses missing file OR any mismatch (exit 1).
 *   - For any untagged outstanding checkpoint (or recovery dispatch), asserts exact version match
 *     against `packages/MJServer/package.json`, ancestry of `releaseSha` in `HEAD`, and zero
 *     diff across ALL repository release inputs (`:!pre-publish-checkpoint.json`).
 *
 * Pure Node.js stdlib.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { computeCanonicalHash } from '../../scripts/release/lib/receipts.mjs';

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
    }).trim();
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
    if (!gitOk(repoRoot, ['merge-base', '--is-ancestor', doc.releaseSha, headSha])) {
        throw new Error(
            `Checkpoint releaseSha ${doc.releaseSha} is not an ancestor of HEAD (${headSha}) — refusing to publish.`
        );
    }
    if (!gitOk(repoRoot, ['diff', '--quiet', doc.releaseSha, headSha, '--', '.', ':!pre-publish-checkpoint.json'])) {
        throw new Error(
            `Repository inputs drifted between checkpoint releaseSha ${doc.releaseSha} and HEAD (${headSha}) — refusing to publish mutated tree under v${doc.targetVersion}.`
        );
    }

    return {
        checkpointVerified: true,
        targetVersion: doc.targetVersion,
        releaseSha: doc.releaseSha,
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
