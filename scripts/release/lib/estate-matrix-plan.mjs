#!/usr/bin/env node
/**
 * Step 6: Parallel Registry-Consumer Estate Certification Matrix Planner.
 *
 * Replaces sequential multi-wave downstream release cascades with ONE parallel GitHub Actions
 * registry-consumer certification matrix. Reads `release-lines.json` and an optional caller-supplied
 * estate manifest JSON, classifying every downstream repository cleanly into:
 *   - `pass-through-consumer`   : peer range already accepts target MJ version + 0 pending changesets
 *                                 -> certify in parallel against published npm packages, 0 republish!
 *   - `selective-republish`     : has pending changesets or compatibility fixes -> certify in parallel,
 *                                 then topologically publish ONLY this dirty subset!
 *   - `pinned-other-line`       : explicitly targets a different MJ line -> reported transparently,
 *                                 never silently omitted!
 *   - `template-non-publishable`: `publishEligible: false` -> template consumer smoke only!
 *
 * Pure Node.js stdlib — executable standalone (for GHA matrix output) or imported by release-train.mjs.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const RX_VER = /^(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z0-9.]+))?$/;

export function parseSemver(v) {
    const m = RX_VER.exec(String(v ?? '').trim());
    if (!m) return null;
    const pre = m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [];
    return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre };
}

export function compareSemver(a, b) {
    for (const k of ['major', 'minor', 'patch']) {
        if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
    }
    if (a.pre.length === 0 && b.pre.length === 0) return 0;
    if (a.pre.length === 0) return 1;
    if (b.pre.length === 0) return -1;
    const len = Math.max(a.pre.length, b.pre.length);
    for (let i = 0; i < len; i++) {
        if (i >= a.pre.length) return -1;
        if (i >= b.pre.length) return 1;
        const pa = a.pre[i];
        const pb = b.pre[i];
        if (pa === pb) continue;
        if (typeof pa === 'number' && typeof pb === 'number') return pa < pb ? -1 : 1;
        if (typeof pa === 'number') return -1;
        if (typeof pb === 'number') return 1;
        return String(pa) < String(pb) ? -1 : 1;
    }
    return 0;
}

export function satisfiesPeerRange(version, range) {
    const target = parseSemver(version);
    if (!target || typeof range !== 'string' || range.trim() === '') return false;
    const trimmed = range.trim();
    if (trimmed === '*' || trimmed === 'x' || trimmed === 'X') return target.pre.length === 0;

    const orClauses = trimmed.split('||').map((s) => s.trim()).filter(Boolean);
    for (const clause of orClauses) {
        const tokens = clause.split(/\s+/).filter(Boolean);
        let allMatch = true;
        // Per npm/node-semver spec: a prerelease target only satisfies a comparator set if at
        // least one comparator in that set carries a prerelease on the same [major, minor, patch] tuple.
        let prereleaseTupleAllowed = target.pre.length === 0;

        for (const tok of tokens) {
            if (tok.startsWith('^')) {
                const base = parseSemver(tok.slice(1));
                if (!base) { allMatch = false; break; }
                if (
                    base.pre.length > 0 &&
                    base.major === target.major &&
                    base.minor === target.minor &&
                    base.patch === target.patch
                ) {
                    prereleaseTupleAllowed = true;
                }
                const upper = base.major > 0
                    ? { major: base.major + 1, minor: 0, patch: 0, pre: [] }
                    : base.minor > 0
                        ? { major: 0, minor: base.minor + 1, patch: 0, pre: [] }
                        : { major: 0, minor: 0, patch: base.patch + 1, pre: [] };
                if (compareSemver(target, base) < 0 || compareSemver(target, upper) >= 0) {
                    allMatch = false; break;
                }
            } else if (tok.startsWith('~')) {
                const base = parseSemver(tok.slice(1));
                if (!base) { allMatch = false; break; }
                if (
                    base.pre.length > 0 &&
                    base.major === target.major &&
                    base.minor === target.minor &&
                    base.patch === target.patch
                ) {
                    prereleaseTupleAllowed = true;
                }
                const upper = { major: base.major, minor: base.minor + 1, patch: 0, pre: [] };
                if (compareSemver(target, base) < 0 || compareSemver(target, upper) >= 0) {
                    allMatch = false; break;
                }
            } else {
                const m = /^(>=|<=|>|<|=)?(.+)$/.exec(tok);
                if (!m) { allMatch = false; break; }
                const op = m[1] || '=';
                const bound = parseSemver(m[2]);
                if (!bound) { allMatch = false; break; }
                if (
                    bound.pre.length > 0 &&
                    bound.major === target.major &&
                    bound.minor === target.minor &&
                    bound.patch === target.patch
                ) {
                    prereleaseTupleAllowed = true;
                }
                const cmp = compareSemver(target, bound);
                const ok =
                    op === '>=' ? cmp >= 0 :
                    op === '<=' ? cmp <= 0 :
                    op === '>' ? cmp > 0 :
                    op === '<' ? cmp < 0 :
                    cmp === 0;
                if (!ok) { allMatch = false; break; }
            }
        }
        if (allMatch && prereleaseTupleAllowed) return true;
    }
    return false;
}

export function buildDefaultPublicEstateManifest(targetMajorMinor) {
    const [maj, min] = targetMajorMinor.split('.').map(Number);
    return {
        schemaVersion: 1,
        source: 'default-public-catalog',
        repositories: [
            {
                name: 'open-app-template',
                repository: 'MemberJunction/open-app-template',
                layer: 1,
                packageManager: 'pnpm',
                publishEligible: false,
                targetLine: targetMajorMinor,
                mjPeerRange: `>=${maj}.${min}.0-edge.0 <${maj}.${min + 1}.0`,
                pendingChangesets: 0,
                dependsOn: [],
                verificationProfile: 'template-consumer-smoke',
            },
        ],
    };
}

export function sortSelectivePublishOrder(repos) {
    const byName = new Map(repos.map((r) => [r.name, r]));
    const inDegree = new Map();
    const edges = new Map();
    for (const r of repos) {
        inDegree.set(r.name, 0);
        edges.set(r.name, []);
    }
    for (const r of repos) {
        for (const dep of r.dependsOn ?? []) {
            if (!byName.has(dep)) continue;
            edges.get(dep).push(r.name);
            inDegree.set(r.name, (inDegree.get(r.name) ?? 0) + 1);
        }
    }

    const waves = [];
    let ready = [...inDegree.entries()]
        .filter(([, deg]) => deg === 0)
        .map(([name]) => name)
        .sort();
    let visited = 0;

    while (ready.length > 0) {
        waves.push(ready.map((name) => byName.get(name)));
        const nextReady = [];
        for (const name of ready) {
            visited++;
            for (const dependent of edges.get(name) ?? []) {
                const nextDeg = inDegree.get(dependent) - 1;
                inDegree.set(dependent, nextDeg);
                if (nextDeg === 0) nextReady.push(dependent);
            }
        }
        ready = nextReady.sort();
    }

    if (visited !== repos.length) {
        throw new Error('circular dependency detected in selective-republish estate manifest');
    }
    return waves;
}

export function buildEstateMatrixPlan({
    repoRoot,
    targetVersion,
    distTag,
    mode = 'weekly-edge',
    estateManifestPath = null,
    estateManifestObj = null,
}) {
    const releaseLinesPath = join(repoRoot, 'release-lines.json');
    const releaseLines = existsSync(releaseLinesPath) ? JSON.parse(readFileSync(releaseLinesPath, 'utf8')) : null;

    const parsedTarget = parseSemver(targetVersion);
    if (!parsedTarget) {
        throw new Error(`invalid targetVersion "${targetVersion}" for estate matrix planning`);
    }
    const targetMajorMinor = `${parsedTarget.major}.${parsedTarget.minor}`;

    let manifest;
    if (estateManifestObj) {
        manifest = estateManifestObj;
    } else if (estateManifestPath) {
        if (!existsSync(estateManifestPath)) {
            throw new Error(`estate manifest not found: ${estateManifestPath}`);
        }
        manifest = JSON.parse(readFileSync(estateManifestPath, 'utf8'));
    } else {
        manifest = buildDefaultPublicEstateManifest(targetMajorMinor);
    }

    const repos = Array.isArray(manifest.repositories) ? manifest.repositories : [];
    const passThroughConsumers = [];
    const selectiveRepublish = [];
    const pinnedOtherLine = [];
    const templateConsumers = [];
    const matrixInclude = [];

    for (const repo of repos) {
        const peerRange = repo.mjPeerRange ?? '*';
        const peerCompatible = satisfiesPeerRange(targetVersion, peerRange);
        const pendingChangesets = Number(repo.pendingChangesets ?? 0);
        const requiresCompatFix = Boolean(repo.requiresCompatFix);
        const publishEligible = repo.publishEligible !== false;
        const explicitLine =
            typeof repo.targetLine === 'string' && repo.targetLine.trim() !== '' ? repo.targetLine.trim() : null;
        const repoLine = explicitLine ?? targetMajorMinor;
        // A-M9 & A-M6: Explicit `targetLine` takes strict precedence (pinned 6.1 stays pinned-other-line);
        // unpinned consumers default to the target release line (`sameLine = true`) so peer-incompatible
        // ones classify as `selective-republish` rather than being silently dropped as pinned-other-line!
        const sameLine = explicitLine ? explicitLine === targetMajorMinor : true;

        let classification;
        let requiresRepublish = false;
        let reason;

        if (!publishEligible) {
            classification = 'template-non-publishable';
            reason = 'template repository (publishEligible=false); run clean consumer smoke';
            templateConsumers.push({ ...repo, classification, peerCompatible, reason });
        } else if (!sameLine) {
            classification = 'pinned-other-line';
            reason = `pinned to MJ line ${repoLine} (peerRange "${peerRange}" does not match ${targetVersion}); reported explicitly without silent omission`;
            pinnedOtherLine.push({ ...repo, classification, peerCompatible, reason });
        } else if (pendingChangesets > 0 || requiresCompatFix || !peerCompatible) {
            classification = 'selective-republish';
            requiresRepublish = true;
            const flags = [];
            if (pendingChangesets > 0) flags.push(`${pendingChangesets} pending changeset(s)`);
            if (requiresCompatFix) flags.push('compatibility fix flagged');
            if (!peerCompatible) flags.push(`peer range "${peerRange}" needs update`);
            reason = `dirty downstream repo (${flags.join(', ')}) — certify in parallel, then selectively republish`;
            selectiveRepublish.push({ ...repo, classification, peerCompatible, reason });
        } else {
            classification = 'pass-through-consumer';
            reason = `peer range "${peerRange}" already accepts ${targetVersion} with 0 pending changesets — certify in parallel with 0 republish`;
            passThroughConsumers.push({ ...repo, classification, peerCompatible, reason });
        }

        if (classification !== 'pinned-other-line') {
            matrixInclude.push({
                name: repo.name,
                repository: repo.repository,
                layer: repo.layer ?? 1,
                package_manager: repo.packageManager ?? 'pnpm',
                classification,
                requires_republish: requiresRepublish,
                mj_version: targetVersion,
                dist_tag: distTag,
                verification_profile: repo.verificationProfile ?? 'standard-consumer',
            });
        }
    }

    const selectivePublishWaves = sortSelectivePublishOrder(selectiveRepublish);
    // R3-M2: Planning NEVER grants verification clearance — certification workflows emit
    // DRY_RUN_ONLY / CORE_READY / BLOCKED only after consumer checks execute.
    const clearanceScope = 'NOT_CERTIFIED';

    return {
        status: 'passed',
        ok: true,
        targetVersion,
        distTag,
        mode,
        targetMajorMinor,
        knownReleaseLines: releaseLines ? Object.keys(releaseLines.lines ?? {}) : [],
        manifestSource: manifest.source ?? estateManifestPath ?? 'inline',
        clearanceScope,
        counts: {
            totalRepos: repos.length,
            parallelMatrixJobs: matrixInclude.length,
            passThroughConsumers: passThroughConsumers.length,
            selectiveRepublish: selectiveRepublish.length,
            pinnedOtherLine: pinnedOtherLine.length,
            templateConsumers: templateConsumers.length,
            selectivePublishWaves: selectivePublishWaves.length,
        },
        matrix: {
            include: matrixInclude,
        },
        passThroughConsumers: passThroughConsumers.map((r) => ({ name: r.name, repository: r.repository, reason: r.reason })),
        selectiveRepublish: selectiveRepublish.map((r) => ({
            name: r.name,
            repository: r.repository,
            layer: r.layer ?? 1,
            pendingChangesets: r.pendingChangesets ?? 0,
            reason: r.reason,
        })),
        selectivePublishWaves: selectivePublishWaves.map((wave, idx) => ({
            wave: idx + 1,
            repos: wave.map((r) => r.name),
        })),
        pinnedOtherLine: pinnedOtherLine.map((r) => ({
            name: r.name,
            repository: r.repository,
            targetLine: r.targetLine,
            reason: r.reason,
        })),
        templateConsumers: templateConsumers.map((r) => ({ name: r.name, repository: r.repository, reason: r.reason })),
        summary:
            `Built ONE parallel certification matrix (${matrixInclude.length} job(s), ${passThroughConsumers.length} pass-through, ` +
            `${selectiveRepublish.length} selective-republish in ${selectivePublishWaves.length} wave(s), ` +
            `${pinnedOtherLine.length} pinned-other-line)`,
    };
}

const isEntrypoint = (() => {
    if (!process.argv[1]) return false;
    try {
        return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return import.meta.url === pathToFileURL(process.argv[1]).href;
    }
})();
if (isEntrypoint) {
    try {
        const argv = process.argv.slice(2);
        const opts = {
            repoRoot: process.cwd(),
            targetVersion: null,
            distTag: 'edge',
            mode: 'weekly-edge',
            estateManifestPath: null,
            estateManifestJson: null,
        };
        for (let i = 0; i < argv.length; i++) {
            const a = argv[i];
            if (a === '--repo-root') opts.repoRoot = argv[++i];
            else if (a === '--version') opts.targetVersion = argv[++i];
            else if (a === '--dist-tag') opts.distTag = argv[++i];
            else if (a === '--mode') opts.mode = argv[++i];
            else if (a === '--estate-manifest') opts.estateManifestPath = argv[++i];
            else if (a === '--estate-manifest-json') opts.estateManifestJson = argv[++i];
            else throw new Error(`unknown argument "${a}"`);
        }
        if (!opts.targetVersion) throw new Error('--version is required');
        let parsedManifestObj = null;
        if (opts.estateManifestJson) {
            try {
                parsedManifestObj = JSON.parse(opts.estateManifestJson);
            } catch {
                // R3-L5: Fixed error message so malformed secret JSON never leaks characters into public logs!
                throw new Error('invalid JSON passed to --estate-manifest-json (ensure ESTATE_MANIFEST_JSON is valid single-line JSON)');
            }
        }
        const plan = buildEstateMatrixPlan({
            repoRoot: opts.repoRoot,
            targetVersion: opts.targetVersion,
            distTag: opts.distTag,
            mode: opts.mode,
            estateManifestPath: opts.estateManifestPath,
            estateManifestObj: parsedManifestObj,
        });
        console.log(JSON.stringify(plan, null, 2));
    } catch (err) {
        console.error(`::error::estate-matrix-plan: ${err.message}`);
        process.exit(1);
    }
}
