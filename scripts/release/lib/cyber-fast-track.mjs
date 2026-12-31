/**
 * Step 2 (in sequence right after preflight): LTS-First Cyber Fast-Track Ordering & Policy Enforcement.
 *
 * Fixes H9:
 *   - Runs BEFORE `cut-and-draft-pr` so out-of-order dispatches fail closed before any branch
 *     or PR is ever created!
 *   - When `requestedWaveOrder > 1` (e.g. `lts/6.1`, `lts/5`, or `next`), FAILS CLOSED (`ok: false`)
 *     unless `verifiedPriorWaves === true` OR live npm confirms Wave #1 (`latest`) is already
 *     patched past `currentNewest`!
 *
 * Pure Node.js stdlib.
 */

import { loadCanonicalReleaseLinesWithMeta } from './release-lines-loader.mjs';

export const EXPLICIT_LINE_BRANCH_MAP = Object.freeze({
    '5.51': 'lts/5',
    '6.1': 'lts/6.1',
    '6.2': 'lts/6.2',
});

export function resolveLtsBranchForLineKey(lineKey) {
    if (Object.prototype.hasOwnProperty.call(EXPLICIT_LINE_BRANCH_MAP, lineKey)) {
        return EXPLICIT_LINE_BRANCH_MAP[lineKey];
    }
    return `lts/${lineKey}`;
}

function parseLineKeyTuple(lineKey) {
    const parts = lineKey.split('.').map(Number);
    return [parts[0] || 0, parts[1] || 0];
}

function compareLineKeysDesc(a, b) {
    const [amaj, amin] = parseLineKeyTuple(a);
    const [bmaj, bmin] = parseLineKeyTuple(b);
    if (amaj !== bmaj) return bmaj - amaj;
    return bmin - amin;
}

export function buildCyberFastTrackPlan({
    repoRoot,
    mode,
    requestedLine,
    newPackagesCount = 0,
    verifiedPriorWaves = false,
    observedNpmLatest = null,
    strictOriginNext = false,
}) {
    if (mode !== 'lts-cyber-fast-track') {
        return {
            status: 'passed',
            ok: true,
            applicable: false,
            mode,
            requestedLine,
            orderedWaves: [],
            summary: `Mode "${mode}" is standard cadence — LTS-First cyber fast-track ordering not applicable`,
        };
    }

    const { doc, source: ledgerSource, sourceCommitSha: ledgerCommitSha } =
        loadCanonicalReleaseLinesWithMeta(repoRoot, { strictOriginNext });
    if (!doc) {
        return {
            status: 'failed',
            ok: false,
            applicable: true,
            mode,
            requestedLine,
            orderedWaves: [],
            errors: [`release-lines.json not found in ${repoRoot} (checked origin/next and working tree)`],
            summary: 'Cyber fast-track failed: release-lines.json missing',
        };
    }
    const lines = doc.lines ?? {};

    const certifiedKeys = [];
    const maintenanceKeys = [];

    for (const [key, meta] of Object.entries(lines)) {
        if (!meta || typeof meta !== 'object') continue;
        if (meta.status === 'eol') continue;
        if (meta.status === 'certified') {
            certifiedKeys.push(key);
        } else if (meta.status === 'maintenance' || meta.status === 'candidate') {
            maintenanceKeys.push(key);
        }
    }

    certifiedKeys.sort(compareLineKeysDesc);
    maintenanceKeys.sort(compareLineKeysDesc);

    const errors = [];
    if (certifiedKeys.length === 0) {
        errors.push('No certified production line found in release-lines.json (status === "certified")');
    }
    if (newPackagesCount > 0) {
        errors.push(
            `Cyber fast-track forbids introducing ${newPackagesCount} brand-new npm package(s) — emergency patches must run 100% over OIDC with 0 interactive 2FA prompts`
        );
    }

    const orderedWaves = [];
    let order = 1;

    for (const key of certifiedKeys) {
        const branch = resolveLtsBranchForLineKey(key);
        const meta = lines[key];
        orderedWaves.push({
            order: order++,
            phase: 'PRODUCTION_LATEST_FIRST',
            lineKey: key,
            branch,
            status: meta.status,
            currentNewest: meta.newest ?? null,
            distTag: 'latest',
            secondaryDistTag: `lts-${branch.slice('lts/'.length)}`,
            concurrencyGroup: `publish-${branch}`,
            embargoRequirement: 'Develop, verify, and merge from private GitHub Security Advisory fork until npm `latest` is live',
            referenceHostPolicy: `per-line-lts-reference-host (${branch})`,
            cutStrategy: `direct cherry-pick onto ${branch} from private Security Advisory fork`,
            canRunInParallelWithNext: false,
        });
    }

    for (const key of maintenanceKeys) {
        const branch = resolveLtsBranchForLineKey(key);
        const meta = lines[key];
        orderedWaves.push({
            order: order++,
            phase: 'MAINTENANCE_LTS_LINES',
            lineKey: key,
            branch,
            status: meta.status,
            currentNewest: meta.newest ?? null,
            distTag: `lts-${branch.slice('lts/'.length)}`,
            secondaryDistTag: null,
            concurrencyGroup: `publish-${branch}`,
            embargoRequirement: 'Dispatch ONLY after production `latest` verifies live on npm',
            referenceHostPolicy: `per-line-lts-reference-host (${branch})`,
            cutStrategy: `backport cherry-pick onto ${branch}`,
            canRunInParallelWithNext: true,
        });
    }

    orderedWaves.push({
        order: order++,
        phase: 'EDGE_PATCH_LAST',
        lineKey: 'edge',
        branch: 'next',
        status: 'edge',
        currentNewest: doc.edge?.newest ?? null,
        distTag: 'edge',
        secondaryDistTag: null,
        concurrencyGroup: 'publish-edge-stream',
        embargoRequirement: 'Publish AFTER LTS lines so diffs are never disclosed before production `latest` is patched',
        referenceHostPolicy: 'edge-reference-host',
        cutStrategy: 'cut from `origin/main` + cherry-pick patch commit (NEVER merge unrelated `next` migrations/metadata)',
        canRunInParallelWithNext: false,
    });

    const requestedEntry = orderedWaves.find((w) => w.branch === requestedLine);
    const warnings = [];
    if (!requestedEntry) {
        errors.push(`Requested line "${requestedLine}" is not an active line in release-lines.json`);
    } else if (requestedEntry.order > 1) {
        const first = orderedWaves[0];
        const latestAlreadyAdvanced =
            Boolean(observedNpmLatest) &&
            Boolean(first?.currentNewest) &&
            observedNpmLatest !== first.currentNewest;

        // Fail closed if Wave #2+ is requested without proof Wave #1 (`latest`) already shipped.
        if (!verifiedPriorWaves && !latestAlreadyAdvanced) {
            errors.push(
                `LTS-First ordering violation: requested "${requestedLine}" (wave #${requestedEntry.order}), ` +
                    `but wave #1 production line "${first.branch}" (${first.distTag}, currently ${first.currentNewest ?? 'unknown'}) ` +
                    `has not been verified live. Ship "${first.branch}" first, or pass --verified-prior-waves once npm latest is live.`
            );
        }
    }

    const ok = errors.length === 0;
    const sequenceStr = orderedWaves.map((w) => w.branch).join(' -> ');
    return {
        status: ok ? 'passed' : 'failed',
        ok,
        applicable: true,
        mode,
        requestedLine,
        requestedWaveOrder: requestedEntry?.order ?? null,
        enforcedSequence: orderedWaves.map((w) => w.branch),
        orderedWaves,
        policy: {
            embargoPrivateAdvisoryRequired: true,
            newPackagesAllowed: false,
            skipAiModelResearch: true,
            nonWaivableGates: [
                'full-8-shard-unit-tests',
                'dual-db-deterministic-integration',
                'live-multi-principal-security-verification',
            ],
        },
        ledgerSource,
        ledgerCommitSha,
        warnings,
        errors,
        summary: ok
            ? `Enforced LTS-First cyber fast-track order: ${sequenceStr} (requested="${requestedLine}", wave #${requestedEntry.order}/${orderedWaves.length})`
            : `Cyber fast-track ordering gate refused: ${errors.join('; ')}`,
    };
}
