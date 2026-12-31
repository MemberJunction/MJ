/**
 * Step 6: 5-Dimensional Publish Reconciliation & Partial-Publish Recovery.
 *
 * Hardening Guarantees:
 *   - Live mode runs a 2-read fresh HTTP npm quorum probe (`probeRegistryQuorum`) capturing
 *     tarball `dist.integrity`, `dist.shasum`, `gitHead`, and `dist-tags`, keeping the
 *     request abort timer active through body consumption (`finally { clearTimeout }`).
 *   - Complete 2-read quorum covers BOTH artifact existence AND dist-tag values; missing
 *     entries in either read produce `READ_ERROR`, disagreeing existence or dist-tags hold in
 *     `RECONCILING`, and newer versions on the target dist-tag classify as `SUPERSEDED` (never
 *     regressing dist-tags backward!).
 *   - Artifact integrity & provenance check: compares quorum `integrity` agreement,
 *     optional `expectedIntegrity`, and `gitHead` ancestry against `checkpoint.releaseSha`.
 *   - Live execution probe: queries GitHub Actions (`gh run view` / `gh run list`) for
 *     `publish.yml`; `rePublishPermitted` is granted ONLY on terminal execution states (NEVER
 *     while `ACTIVE` or `UNKNOWN`!).
 *   - Live partial-publish recovery dispatch: when `--resume` + `--dispatch-publish`
 *     (or an injected `dispatchRecoveryPublishFn`) runs on a terminal partial publish, dispatches
 *     `publish.yml` bound to the immutable checkpoint (zero re-versioning!) and re-probes.
 *   - Remote git truth: refreshes authoritative remote refs (`origin/next` + tags) before
 *     checking tag ancestry and verifies `tagSha` against `origin/next` (no local fallback in live mode).
 *
 * Pure Node.js stdlib.
 */

import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { loadCanonicalReleaseLines } from './release-lines-loader.mjs';
import { computeReleaseTreeHash } from '../../../.github/scripts/verify-pre-publish-checkpoint.mjs';

export const DIMENSIONS = Object.freeze({
    execution: ['ACTIVE', 'COMPLETED', 'FAILED_PRE_UPLOAD', 'FAILED_MID_UPLOAD', 'UNKNOWN'],
    artifacts: ['0/N_CONFIRMED', 'PARTIAL', 'COMPLETE', 'INTEGRITY_MISMATCH', 'READ_ERROR'],
    channels: ['CONVERGED', 'PARTIAL_TAG_LAG', 'SUPERSEDED', 'LATEST_CORRUPTED', 'UNPUBLISHED'],
    git: ['TAG_MATCHES_SHA', 'TAG_MISSING', 'TAG_SHA_CONFLICT', 'GH_RELEASE_MISSING'],
    postRelease: ['COMPLETE', 'BACKMERGE_PR_OPEN', 'LEDGER_LAGGING', 'NOTES_MISSING', 'PENDING'],
});

const TERMINAL_EXECUTION_STATES = new Set(['COMPLETED', 'FAILED_PRE_UPLOAD', 'FAILED_MID_UPLOAD']);
const DEFAULT_REGISTRY_URL = 'https://registry.npmjs.org';
const PROBE_CONCURRENCY = 20;
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_MAX_RETRIES = 3;
const PROBE_RETRY_BASE_MS = 400;
const SEMVER_RX = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const VALID_NPM_PACKAGE_NAME_RX = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const NPM_NAME_MAX_LEN = 214;
const NPM_NAME_ALPHABET = '@/-._0123456789abcdefghijklmnopqrstuvwxyz';
const SEMVER_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-+';
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * Strictly validate and reconstruct an npm package identifier from the static npm
 * package-name alphabet before building any outbound registry URL (prevents path/query
 * injection or arbitrary file-content egress via tampered checkpoints).
 */
export function canonicalizeNpmPackageName(rawName) {
    if (typeof rawName !== 'string' || rawName.length === 0 || rawName.length > NPM_NAME_MAX_LEN) {
        throw new Error(`Invalid npm package name in checkpoint: ${JSON.stringify(rawName)}`);
    }
    if (!VALID_NPM_PACKAGE_NAME_RX.test(rawName)) {
        throw new Error(`Non-canonical npm package name in checkpoint: ${JSON.stringify(rawName)}`);
    }
    let clean = '';
    for (let i = 0; i < rawName.length; i++) {
        const idx = NPM_NAME_ALPHABET.indexOf(rawName[i]);
        if (idx < 0) {
            throw new Error(`Unexpected character in npm package name: ${JSON.stringify(rawName)}`);
        }
        clean += NPM_NAME_ALPHABET[idx];
    }
    return clean;
}

function canonicalizeSemver(rawVersion) {
    if (typeof rawVersion !== 'string' || !SEMVER_RX.test(rawVersion) || rawVersion.length > 128) {
        throw new Error(`Invalid semver version in checkpoint: ${JSON.stringify(rawVersion)}`);
    }
    let clean = '';
    for (let i = 0; i < rawVersion.length; i++) {
        const idx = SEMVER_ALPHABET.indexOf(rawVersion[i]);
        if (idx < 0) {
            throw new Error(`Unexpected character in semver version: ${JSON.stringify(rawVersion)}`);
        }
        clean += SEMVER_ALPHABET[idx];
    }
    return clean;
}

function validateRegistryOrigin(registryUrl) {
    const parsedBase = new URL(registryUrl);
    if (parsedBase.protocol !== 'https:' && !(parsedBase.protocol === 'http:' && (parsedBase.hostname === '127.0.0.1' || parsedBase.hostname === 'localhost'))) {
        throw new Error(`Refusing insecure registry URL: ${registryUrl}`);
    }
    return parsedBase;
}

function buildRegistryPackageUrl(registryUrl, pkgName) {
    const parsedBase = validateRegistryOrigin(registryUrl);
    const canonicalName = canonicalizeNpmPackageName(pkgName);
    const basePath = parsedBase.pathname.endsWith('/') ? parsedBase.pathname : `${parsedBase.pathname}/`;
    return new URL(encodeURIComponent(canonicalName), `${parsedBase.origin}${basePath}`).toString();
}

export function buildRegistryAttestationUrl(registryUrl, pkgName, version) {
    const parsedBase = validateRegistryOrigin(registryUrl);
    const canonicalName = canonicalizeNpmPackageName(pkgName);
    const canonicalVer = canonicalizeSemver(version);
    const basePath = parsedBase.pathname.endsWith('/') ? parsedBase.pathname : `${parsedBase.pathname}/`;
    return new URL(`-/npm/v1/attestations/${encodeURIComponent(canonicalName)}@${encodeURIComponent(canonicalVer)}`, `${parsedBase.origin}${basePath}`).toString();
}

/**
 * Extract verified git commit SHA from an npm SLSA provenance attestation bundle (used when
 * pnpm-published 6.x packages omit `gitHead` on the npm packument).
 * Also verifies the DSSE subject sha512 digest matches `expectedIntegrity` when available.
 */
export function extractSlsaProvenanceCommit(attestationBundle, expectedIntegrity = null) {
    const list = Array.isArray(attestationBundle?.attestations) ? attestationBundle.attestations : [];
    for (const att of list) {
        const predType = typeof att?.predicateType === 'string' ? att.predicateType : '';
        if (!predType.startsWith('https://slsa.dev/provenance/')) continue;
        const payloadB64 = att?.bundle?.dsseEnvelope?.payload;
        if (typeof payloadB64 !== 'string' || payloadB64.length === 0) continue;
        let statement;
        try {
            statement = JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf8'));
        } catch {
            continue;
        }
        // Verify tarball sha512 matches the packument's dist.integrity SRI when present
        let subjectIntegrityMatched = null;
        if (typeof expectedIntegrity === 'string' && expectedIntegrity.startsWith('sha512-')) {
            const expectedB64 = expectedIntegrity.slice('sha512-'.length);
            const subjects = Array.isArray(statement?.subject) ? statement.subject : [];
            const matched = subjects.some((s) => {
                const hex = s?.digest?.sha512;
                if (typeof hex !== 'string' || !/^[0-9a-f]{128}$/i.test(hex)) return false;
                return Buffer.from(hex, 'hex').toString('base64') === expectedB64;
            });
            subjectIntegrityMatched = matched;
            if (!matched) {
                return { gitCommit: null, subjectIntegrityMatched: false, predicateType: predType };
            }
        }
        const wf = statement?.predicate?.buildDefinition?.externalParameters?.workflow ?? null;
        const ghParams = statement?.predicate?.buildDefinition?.internalParameters?.github ?? null;
        const invocationId = statement?.predicate?.runDetails?.metadata?.invocationId ?? null;
        const workflowMeta = wf
            ? {
                  repository: typeof wf.repository === 'string' ? wf.repository : null,
                  path: typeof wf.path === 'string' ? wf.path : null,
                  ref: typeof wf.ref === 'string' ? wf.ref : null,
                  eventName: typeof ghParams?.event_name === 'string' ? ghParams.event_name : null,
                  invocationId: typeof invocationId === 'string' ? invocationId : null,
              }
            : null;
        // SLSA v1: predicate.buildDefinition.resolvedDependencies[*].digest.gitCommit
        const resolvedDeps = statement?.predicate?.buildDefinition?.resolvedDependencies;
        if (Array.isArray(resolvedDeps)) {
            for (const dep of resolvedDeps) {
                const commit = dep?.digest?.gitCommit ?? dep?.digest?.sha1 ?? null;
                if (typeof commit === 'string' && /^[0-9a-f]{40}$/i.test(commit)) {
                    return { gitCommit: commit.toLowerCase(), subjectIntegrityMatched, predicateType: predType, workflow: workflowMeta };
                }
            }
        }
        // SLSA v0.2 fallback: predicate.materials[*].digest.gitCommit / sha1
        const materials = statement?.predicate?.materials;
        if (Array.isArray(materials)) {
            for (const mat of materials) {
                const commit = mat?.digest?.gitCommit ?? mat?.digest?.sha1 ?? null;
                if (typeof commit === 'string' && /^[0-9a-f]{40}$/i.test(commit)) {
                    return { gitCommit: commit.toLowerCase(), subjectIntegrityMatched, predicateType: predType, workflow: workflowMeta };
                }
            }
        }
    }
    return { gitCommit: null, subjectIntegrityMatched: null, predicateType: null, workflow: null };
}

async function fetchJsonWithRetry(url, { fetchFn, sleepFn, maxAttempts = PROBE_MAX_RETRIES, timeoutMs = PROBE_TIMEOUT_MS }) {
    let lastStatus = 0;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetchFn(url, {
                headers: { accept: 'application/json', 'cache-control': 'no-cache' },
                signal: controller.signal,
            });
            if (res.status === 404) {
                return { ok: false, notFound: true, status: 404, data: null };
            }
            if (res.ok) {
                const data = await res.json();
                return { ok: true, notFound: false, status: res.status, data };
            }
            lastStatus = res.status;
            if (!RETRYABLE_HTTP_STATUSES.has(res.status)) {
                return { ok: false, notFound: false, status: res.status, data: null };
            }
        } catch (err) {
            lastError = err;
        } finally {
            clearTimeout(timer);
        }
        if (attempt < maxAttempts) {
            await sleepFn(PROBE_RETRY_BASE_MS * attempt);
        }
    }
    return { ok: false, notFound: false, status: lastStatus, error: lastError?.message ?? null, data: null };
}

function compareSemverLoose(a, b) {
    const ma = SEMVER_RX.exec(String(a ?? ''));
    const mb = SEMVER_RX.exec(String(b ?? ''));
    if (!ma || !mb) return 0;
    for (let idx = 1; idx <= 3; idx++) {
        const na = Number(ma[idx]);
        const nb = Number(mb[idx]);
        if (na !== nb) return na < nb ? -1 : 1;
    }
    const pa = ma[4] ?? null;
    const pb = mb[4] ?? null;
    if (pa === pb) return 0;
    if (pa === null) return 1;
    if (pb === null) return -1;
    const partsA = pa.split('.');
    const partsB = pb.split('.');
    const len = Math.max(partsA.length, partsB.length);
    for (let i = 0; i < len; i++) {
        const sa = partsA[i];
        const sb = partsB[i];
        if (sa === undefined) return -1;
        if (sb === undefined) return 1;
        const na = /^\d+$/.test(sa) ? Number(sa) : null;
        const nb = /^\d+$/.test(sb) ? Number(sb) : null;
        if (na !== null && nb !== null) {
            if (na !== nb) return na < nb ? -1 : 1;
        } else if (na !== null) {
            return -1;
        } else if (nb !== null) {
            return 1;
        } else if (sa !== sb) {
            return sa < sb ? -1 : 1;
        }
    }
    return 0;
}

export function parsePublishLog(logText) {
    const publishedSpecs = new Set();
    const failedPackages = [];
    let hadEneedauth = false;

    if (typeof logText !== 'string' || logText.length === 0) {
        return { publishedSpecs, hadEneedauth, failedPackages };
    }

    const lines = logText.split(/\r?\n/);
    for (const line of lines) {
        if (/ENEEDAUTH|E401|E403/.test(line)) {
            hadEneedauth = true;
        }
        const specMatch = /(@[a-z0-9._-]+\/[a-z0-9._-]+@[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?)/.exec(line);
        if (specMatch) {
            const spec = specMatch[1];
            if (/New tag:|already published|\+\s+@|published successfully/i.test(line)) {
                publishedSpecs.add(spec);
            } else if (/error|failed|ERR!/i.test(line)) {
                failedPackages.push(spec);
            }
        }
    }
    return { publishedSpecs, hadEneedauth, failedPackages };
}

function isAncestorOfRef(repoRoot, ancestorSha, targetRef) {
    if (!repoRoot || !ancestorSha || !targetRef) return false;
    try {
        execFileSync('git', ['merge-base', '--is-ancestor', ancestorSha, targetRef], {
            cwd: repoRoot,
            stdio: 'ignore',
        });
        return true;
    } catch {
        return false;
    }
}

/**
 * Verify that `candidateSha` has an identical publishable tree to `checkpointReleaseSha`
 * (allowing only `pre-publish-checkpoint.json` and the post-release generated version file
 * `packages/GraphQLDataProvider/src/version.generated.ts`), or matches `releaseTreeSha`
 * cryptographically after a squash/rebase merge. Any source change fails closed.
 */
export function isTreeEquivalentDescendant(repoRoot, checkpointReleaseSha, candidateSha, releaseTreeSha = null) {
    if (!repoRoot || !candidateSha) return false;
    if (checkpointReleaseSha && candidateSha === checkpointReleaseSha) return true;
    if (checkpointReleaseSha && isAncestorOfRef(repoRoot, checkpointReleaseSha, candidateSha)) {
        try {
            execFileSync(
                'git',
                [
                    'diff',
                    '--quiet',
                    checkpointReleaseSha,
                    candidateSha,
                    '--',
                    '.',
                    ':!pre-publish-checkpoint.json',
                    ':!packages/GraphQLDataProvider/src/version.generated.ts',
                ],
                { cwd: repoRoot, stdio: 'ignore' }
            );
            return true;
        } catch {
            return false;
        }
    }
    if (typeof releaseTreeSha === 'string' && releaseTreeSha.length === 64) {
        try {
            return computeReleaseTreeHash(repoRoot, candidateSha) === releaseTreeSha;
        } catch {
            return false;
        }
    }
    return false;
}

/**
 * Default live 2-read fresh-cache npm registry quorum probe.
 * Captures version existence, dist-tags, tarball `integrity`/`shasum`, and `gitHead` provenance,
 * keeping abort timers active until JSON body consumption completes (`finally`).
 */
export async function probeRegistryQuorum(
    checkpoint,
    {
        repoRoot = null,
        registryUrl = DEFAULT_REGISTRY_URL,
        fetchFn = globalThis.fetch,
        delayBetweenReadsMs = 5000,
        concurrency = PROBE_CONCURRENCY,
        sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
    } = {}
) {
    const packages = checkpoint.packages ?? [];

    async function singlePass(passIdx) {
        const readMap = {};
        let cursor = 0;
        const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, packages.length)) }, async () => {
            while (cursor < packages.length) {
                const pkg = packages[cursor++];
                const url = buildRegistryPackageUrl(registryUrl, pkg.name);
                try {
                    const packRes = await fetchJsonWithRetry(url, { fetchFn, sleepFn });
                    if (packRes.notFound) {
                        readMap[pkg.name] = { exists: false, distTags: {} };
                    } else if (packRes.ok) {
                        const doc = packRes.data;
                        const versionDoc =
                            doc?.versions && Object.prototype.hasOwnProperty.call(doc.versions, pkg.targetVersion)
                                ? doc.versions[pkg.targetVersion]
                                : null;
                        const hasVersion = Boolean(versionDoc);
                        const integrity = versionDoc?.dist?.integrity ?? null;
                        const shasum = versionDoc?.dist?.shasum ?? null;
                        let gitHead = typeof versionDoc?.gitHead === 'string' ? versionDoc.gitHead : null;
                        let provenanceSource = gitHead ? 'gitHead' : null;
                        let slsaSubjectIntegrityMatched = null;
                        let slsaWorkflow = null;

                        // pnpm-published 6.x packages omit `gitHead` on npm packuments; fall back to
                        // verifying the npm SLSA provenance attestation bundle and reading its gitCommit.
                        if (hasVersion && !gitHead && versionDoc?.dist?.attestations?.url) {
                            const attUrl = buildRegistryAttestationUrl(registryUrl, pkg.name, pkg.targetVersion);
                            const attRes = await fetchJsonWithRetry(attUrl, { fetchFn, sleepFn });
                            if (attRes.ok) {
                                const slsa = extractSlsaProvenanceCommit(attRes.data, integrity);
                                slsaSubjectIntegrityMatched = slsa.subjectIntegrityMatched;
                                slsaWorkflow = slsa.workflow;
                                if (slsa.gitCommit && slsa.subjectIntegrityMatched !== false) {
                                    gitHead = slsa.gitCommit;
                                    provenanceSource = 'slsa-attestation';
                                }
                            } else if (!attRes.notFound) {
                                readMap[pkg.name] = { exists: false, readError: true, httpStatus: attRes.status };
                                continue;
                            }
                        }

                        let gitHeadMatchesCheckpoint = null;
                        const isLtsCheckpoint = typeof checkpoint.line === 'string' && checkpoint.line.startsWith('lts/');
                        if (hasVersion && slsaSubjectIntegrityMatched === false) {
                            gitHeadMatchesCheckpoint = false;
                        } else if (hasVersion && gitHead && checkpoint.releaseSha) {
                            const commitMatches =
                                gitHead === checkpoint.releaseSha ||
                                (Boolean(repoRoot) &&
                                    isTreeEquivalentDescendant(
                                        repoRoot,
                                        checkpoint.releaseSha,
                                        gitHead,
                                        checkpoint.releaseTreeSha ?? null
                                    ));
                            if (commitMatches) {
                                gitHeadMatchesCheckpoint = true;
                            } else if (
                                isLtsCheckpoint &&
                                provenanceSource === 'slsa-attestation' &&
                                slsaSubjectIntegrityMatched === true &&
                                slsaWorkflow?.repository === 'https://github.com/MemberJunction/MJ' &&
                                slsaWorkflow?.path === '.github/workflows/publish.yml' &&
                                slsaWorkflow?.ref === 'refs/heads/next' &&
                                slsaWorkflow?.eventName === 'workflow_dispatch'
                            ) {
                                // LTS publishes (`publish-lts`) are dispatched via `workflow_dispatch --ref next`,
                                // so GitHub Actions OIDC SLSA provenance records the `next` workflow-definition SHA
                                // in `resolvedDependencies[0].digest.gitCommit` rather than the checked-out `lts/*` SHA.
                                // Verify exact repo, trusted workflow path, workflow_dispatch on next, and tarball sha512.
                                gitHeadMatchesCheckpoint = true;
                                provenanceSource = 'slsa-lts-workflow-attestation';
                            } else {
                                gitHeadMatchesCheckpoint = false;
                            }
                        }
                        readMap[pkg.name] = {
                            exists: hasVersion,
                            distTags: doc?.['dist-tags'] && typeof doc['dist-tags'] === 'object' ? doc['dist-tags'] : {},
                            integrity,
                            shasum,
                            gitHead,
                            provenanceSource,
                            gitHeadMatchesCheckpoint,
                            hasAttestations: Boolean(versionDoc?.dist?.attestations?.url),
                        };
                    } else {
                        readMap[pkg.name] = { exists: false, readError: true, httpStatus: packRes.status };
                    }
                } catch {
                    readMap[pkg.name] = { exists: false, readError: true };
                }
            }
        });
        await Promise.all(lanes);
        if (passIdx === 0 && delayBetweenReadsMs > 0 && packages.length > 0) {
            await sleepFn(delayBetweenReadsMs);
        }
        return readMap;
    }

    const read1 = await singlePass(0);
    const read2 = await singlePass(1);
    return [read1, read2];
}

/**
 * Query GitHub Actions for active/terminal `publish.yml` execution state so reconciliation
 * NEVER authorizes a second publisher while an existing run is in progress!
 */
const PUBLISH_WORKFLOW_NAME = 'Build and publish new package versions';
const PUBLISH_WORKFLOW_PATH = '.github/workflows/publish.yml';

export function probeWorkflowExecutionState(
    repoRoot,
    {
        line,
        releaseSha = null,
        targetVersion = null,
        publishRunId = null,
        minRunCreatedAtMs = null,
        ignoreRunIds = [],
        expectedRecoveryDispatchId = null,
    } = {}
) {
    const activeStatuses = new Set(['in_progress', 'queued', 'waiting', 'pending', 'requested']);
    const isLtsLine = typeof line === 'string' && line.startsWith('lts/');

    // Require EXACT publish.yml identity (never match unrelated workflows like "Build and publish docker images"!)
    function isExactPublishWorkflow(run) {
        const wfPath = String(run.workflowPath ?? run.path ?? '');
        const wfName = String(run.workflowName ?? run.name ?? '');
        if (wfPath) {
            return wfPath === PUBLISH_WORKFLOW_PATH || wfPath.endsWith('/publish.yml');
        }
        return wfName === PUBLISH_WORKFLOW_NAME;
    }

    const OTHER_LINE_RX = /\blts\/\d+(?:\.\d+)?\b/;
    const VERSION_TOKEN_RX = /\bv\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?\b/;
    const NON_RELEASE_TITLE_RX = /^Publish (?:seed|candidate)\b/i;

    function isPositivelyCorrelatedRecoveryRun(run) {
        const title = String(run.displayTitle ?? '');
        if (NON_RELEASE_TITLE_RX.test(title)) return false;
        // When awaiting a specific recovery dispatch, REQUIRE the exact unique `[recovery:<id>]` token!
        if (expectedRecoveryDispatchId) {
            if (!title.includes(`[recovery:${expectedRecoveryDispatchId}]`)) return false;
        }
        const titleLineMatch = OTHER_LINE_RX.exec(title);
        const titleVerMatch = VERSION_TOKEN_RX.exec(title);
        const expectedVer = targetVersion ? `v${targetVersion}` : null;
        if (expectedVer && (!titleVerMatch || titleVerMatch[0] !== expectedVer)) return false;
        if (isLtsLine) {
            return (run.headBranch === 'next' || run.headBranch === line) && Boolean(titleLineMatch && titleLineMatch[0] === line);
        }
        return !titleLineMatch && (run.headBranch === 'main' || (releaseSha && run.headSha === releaseSha)) && title.startsWith('Publish edge');
    }

    function runMatchesRelease(run, { strictTitle = true } = {}) {
        const title = String(run.displayTitle ?? '');
        // Seed and candidate-cut runs are NEVER LTS or Edge release runs!
        if (NON_RELEASE_TITLE_RX.test(title)) return false;
        const titleLineMatch = OTHER_LINE_RX.exec(title);
        const titleVerMatch = VERSION_TOKEN_RX.exec(title);

        if (targetVersion && titleVerMatch && titleVerMatch[0] !== `v${targetVersion}`) {
            return false;
        }

        if (isLtsLine) {
            if (run.headBranch !== 'next' && run.headBranch !== line) return false;
            if (titleLineMatch && titleLineMatch[0] !== line) return false;
            const hasExactLine = titleLineMatch ? titleLineMatch[0] === line : false;
            const hasExactVer = targetVersion && titleVerMatch ? titleVerMatch[0] === `v${targetVersion}` : false;
            if (hasExactLine && (!targetVersion || !titleVerMatch || hasExactVer)) return true;
            // Conservative: active generic-title publish.yml run on `next` holds as ACTIVE (not strictlyCorrelated!)
            if (activeStatuses.has(run.status) && !titleLineMatch && !titleVerMatch && title === PUBLISH_WORKFLOW_NAME) return true;
            return !strictTitle && title === PUBLISH_WORKFLOW_NAME;
        }

        if (titleLineMatch) return false;
        if (releaseSha && run.headSha === releaseSha) return true;
        if (run.headBranch !== 'main') return false;
        if (targetVersion && titleVerMatch) return titleVerMatch[0] === `v${targetVersion}`;
        return !strictTitle || !title || title.startsWith('Publish edge') || title === PUBLISH_WORKFLOW_NAME;
    }

    try {
        // Fail CLOSED if active-run listing fails — NEVER swallow the error and authorize recovery from an old run ID!
        const listRaw = execFileSync(
            'gh',
            ['run', 'list', '--workflow', 'publish.yml', '--limit', '15', '--json', 'databaseId,status,conclusion,headBranch,headSha,displayTitle,workflowName,createdAt'],
            { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const parsedAllRuns = JSON.parse(listRaw);
        if (!Array.isArray(parsedAllRuns)) {
            return { executionState: 'UNKNOWN', runId: null, error: 'gh run list did not return an array' };
        }
        const ignoredSet = new Set((ignoreRunIds ?? []).map((id) => String(id)));
        // When awaiting correlation of a newly dispatched recovery run, exclude pre-dispatch runs
        // and ignored old failed run IDs so a subsequent --resume NEVER rediscovers the previous failed run!
        const allRuns = parsedAllRuns.filter((r) => {
            if (ignoredSet.has(String(r.databaseId))) return false;
            if (minRunCreatedAtMs != null) {
                const createdMs = Date.parse(r.createdAt || '');
                if (!Number.isFinite(createdMs) || createdMs < minRunCreatedAtMs) return false;
            }
            return true;
        });
        // When awaiting a unique recovery_dispatch_id, ALWAYS check competing active publishers
        // BEFORE accepting any terminal result (including an older failed exact-token run)!
        if (expectedRecoveryDispatchId) {
            const activeExact = allRuns.find(
                (r) => isExactPublishWorkflow(r) && isPositivelyCorrelatedRecoveryRun(r) && activeStatuses.has(r.status)
            );
            if (activeExact) {
                return {
                    executionState: 'ACTIVE',
                    runId: activeExact.databaseId,
                    strictlyCorrelated: true,
                    status: activeExact.status,
                    conclusion: activeExact.conclusion ?? null,
                };
            }
            // Check competing active publishers across ALL runs (even if older than minRunCreatedAtMs!)
            const activeCompeting = parsedAllRuns.find(
                (r) => isExactPublishWorkflow(r) && runMatchesRelease(r, { strictTitle: false }) && activeStatuses.has(r.status)
            );
            if (activeCompeting) {
                return {
                    executionState: 'ACTIVE',
                    runId: activeCompeting.databaseId,
                    strictlyCorrelated: isPositivelyCorrelatedRecoveryRun(activeCompeting),
                    status: activeCompeting.status,
                    conclusion: activeCompeting.conclusion ?? null,
                };
            }
            const exactRecoveryRun = allRuns.find(
                (r) => isExactPublishWorkflow(r) && isPositivelyCorrelatedRecoveryRun(r)
            );
            if (exactRecoveryRun) {
                if (exactRecoveryRun.status === 'completed') {
                    return {
                        executionState: exactRecoveryRun.conclusion === 'success' ? 'COMPLETED' : 'FAILED_MID_UPLOAD',
                        runId: exactRecoveryRun.databaseId,
                        strictlyCorrelated: true,
                        status: exactRecoveryRun.status,
                        conclusion: exactRecoveryRun.conclusion ?? null,
                    };
                }
                return {
                    executionState: 'UNKNOWN',
                    runId: exactRecoveryRun.databaseId,
                    strictlyCorrelated: true,
                    status: exactRecoveryRun.status,
                    conclusion: exactRecoveryRun.conclusion ?? null,
                };
            }
            return {
                executionState: 'UNKNOWN',
                runId: null,
                strictlyCorrelated: false,
                mismatchReason: `awaiting recovery run carrying [recovery:${expectedRecoveryDispatchId}]`,
            };
        }

        const activeMatching = allRuns.find(
            (r) => isExactPublishWorkflow(r) && runMatchesRelease(r, { strictTitle: false }) && activeStatuses.has(r.status)
        );
        if (activeMatching) {
            const strictlyCorrelated = isPositivelyCorrelatedRecoveryRun(activeMatching);
            return {
                executionState: 'ACTIVE',
                runId: activeMatching.databaseId,
                strictlyCorrelated,
                status: activeMatching.status,
                conclusion: activeMatching.conclusion ?? null,
            };
        }

        if (publishRunId) {
            // Verify explicit run belongs to the publish.yml run list OR check exact workflow name/path via gh run view
            const inPublishList = allRuns.find((r) => String(r.databaseId) === String(publishRunId));
            let run = inPublishList ?? null;
            if (!run) {
                const raw = execFileSync(
                    'gh',
                    ['run', 'view', String(publishRunId), '--json', 'databaseId,status,conclusion,headBranch,headSha,displayTitle,workflowName,createdAt'],
                    { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
                );
                run = JSON.parse(raw);
            }
            // Apply the EXACT same ignore-list & minRunCreatedAtMs correlation filters to explicit lookups!
            const explicitIgnored = ignoredSet.has(String(run?.databaseId ?? publishRunId));
            const explicitTooOld =
                minRunCreatedAtMs != null &&
                (!Number.isFinite(Date.parse(run?.createdAt || '')) || Date.parse(run?.createdAt || '') < minRunCreatedAtMs);
            if (explicitIgnored || explicitTooOld) {
                return {
                    executionState: 'UNKNOWN',
                    runId: null,
                    status: run?.status ?? null,
                    mismatchReason: `run ${publishRunId} is excluded by pending recovery correlation filter (ignored or predates dispatch)`,
                };
            }
            // Explicit title contradictions in runMatchesRelease are ALWAYS authoritative (never overridden by headSha!)
            if (!isExactPublishWorkflow(run) || !runMatchesRelease(run, { strictTitle: false })) {
                return {
                    executionState: 'UNKNOWN',
                    runId: null,
                    status: run?.status ?? null,
                    mismatchReason: `run ${publishRunId} does not match exact workflow "${PUBLISH_WORKFLOW_NAME}" for line "${line}"`,
                };
            }
            const strictlyCorrelated = isPositivelyCorrelatedRecoveryRun(run);
            if (activeStatuses.has(run.status)) {
                return { executionState: 'ACTIVE', runId: run.databaseId, strictlyCorrelated, status: run.status, conclusion: run.conclusion ?? null };
            }
            if (run.status === 'completed') {
                return {
                    executionState: run.conclusion === 'success' ? 'COMPLETED' : 'FAILED_MID_UPLOAD',
                    runId: run.databaseId,
                    strictlyCorrelated,
                    status: run.status,
                    conclusion: run.conclusion ?? null,
                };
            }
            return { executionState: 'UNKNOWN', runId: run.databaseId, status: run.status, conclusion: run.conclusion ?? null };
        }

        // Prefer deterministic title match (run-name includes line/version), falling back to generic title on matching branch
        const strictMatching = allRuns.filter((r) => isExactPublishWorkflow(r) && runMatchesRelease(r, { strictTitle: true }));
        const looseMatching =
            strictMatching.length > 0
                ? strictMatching
                : allRuns.filter((r) => isExactPublishWorkflow(r) && runMatchesRelease(r, { strictTitle: false }));
        const latest = looseMatching[0];
        if (!latest) return { executionState: 'UNKNOWN', runId: null, strictlyCorrelated: false };
        const strictlyCorrelated = isPositivelyCorrelatedRecoveryRun(latest);
        if (latest.status === 'completed') {
            return {
                executionState: latest.conclusion === 'success' ? 'COMPLETED' : 'FAILED_MID_UPLOAD',
                runId: latest.databaseId,
                strictlyCorrelated,
                status: latest.status,
                conclusion: latest.conclusion ?? null,
            };
        }
        return { executionState: 'UNKNOWN', runId: latest.databaseId, status: latest.status, conclusion: latest.conclusion ?? null };
    } catch {
        return { executionState: 'UNKNOWN', runId: null };
    }
}

export function evaluateFiveDimensionalState({
    checkpoint,
    executionState = 'UNKNOWN',
    registryReads = [],
    publishLogText = '',
    gitState = { tagExists: false, tagSha: null, ghReleaseExists: false },
    postReleaseState = { backMergeLanded: false, ledgerRecorded: false, notesPrExists: false },
    isLtsLine = false,
    allowUnknownPrePublishProjection = false,
    requireIntegrityEvidence = false,
}) {
    const packages = checkpoint.packages ?? [];
    const totalCount = packages.length;
    const logFacts = parsePublishLog(publishLogText);

    const verifiedPublished = [];
    const remainingUnpublished = [];
    const uncertainCdnLag = [];
    const integrityMismatches = [];
    const readErrors = [];
    let cdnLagDetected = false;

    // C1, Require a genuine >=2-read quorum AND every read map to observe every package!
    if (!Array.isArray(registryReads) || registryReads.length < 2) {
        readErrors.push(...packages.map((p) => p.name));
    } else {
        for (const pkg of packages) {
            const spec = `${pkg.name}@${pkg.targetVersion}`;
            const perRead = registryReads.map((readMap) => readMap?.[pkg.name] ?? null);

            // Missing observation in ANY quorum read is a READ_ERROR
            if (perRead.some((r) => !r || r.readError)) {
                readErrors.push(pkg.name);
                continue;
            }

            // Check explicit integrityMismatch, expectedIntegrity mismatch, quorum integrity
            // disagreement, AND (when requireIntegrityEvidence=true) require BOTH tarball integrity AND
            // release-specific build provenance (matching gitHead, attestations, or expectedIntegrity)!
            let pkgIntegrityBad = perRead.some((r) => Boolean(r.integrityMismatch));
            if (!pkgIntegrityBad && perRead.every((r) => Boolean(r.exists))) {
                const integrities = perRead.map((r) => r.integrity).filter((v) => typeof v === 'string' && v.length > 0);
                if (integrities.length >= 2 && new Set(integrities).size > 1) {
                    pkgIntegrityBad = true;
                }
                if (pkg.expectedIntegrity && integrities.some((dig) => dig !== pkg.expectedIntegrity)) {
                    pkgIntegrityBad = true;
                }
                const gitHeadBad = perRead.some(
                    (r) =>
                        r.gitHeadMatchesCheckpoint === false ||
                        (r.gitHeadMatchesCheckpoint == null &&
                            typeof r.gitHead === 'string' &&
                            checkpoint.releaseSha &&
                            r.gitHead !== checkpoint.releaseSha)
                );
                if (gitHeadBad) {
                    pkgIntegrityBad = true;
                }
                if (requireIntegrityEvidence) {
                    // Do NOT accept an unverified `hasAttestations` URL as provenance proof!
                    // Require tarball integrity AND either verified tree-equivalent `gitHead` OR matching `expectedIntegrity`.
                    const allHaveIntegrity = integrities.length === perRead.length;
                    const allHaveProvenance = perRead.every(
                        (r) =>
                            r.gitHeadMatchesCheckpoint === true ||
                            (Boolean(pkg.expectedIntegrity) && r.integrity === pkg.expectedIntegrity)
                    );
                    if (!allHaveIntegrity || !allHaveProvenance) {
                        pkgIntegrityBad = true;
                    }
                }
            }
            if (pkgIntegrityBad) {
                integrityMismatches.push(pkg.name);
                continue;
            }

            const existsAcrossReads = perRead.map((r) => Boolean(r.exists));
            const inPublishLog = logFacts.publishedSpecs.has(spec);
            const allYes = existsAcrossReads.every(Boolean);
            const allNo = existsAcrossReads.every((v) => !v);

            // Quorum MUST agree on BOTH targetDistTag AND protected `latest` channel across ALL reads!
            const targetTagValues = perRead.map((r) => r.distTags?.[pkg.targetDistTag] ?? null);
            const latestTagValues = perRead.map((r) => r.distTags?.latest ?? null);
            const channelsDisagree = new Set(targetTagValues).size > 1 || new Set(latestTagValues).size > 1;

            if (channelsDisagree) {
                cdnLagDetected = true;
                uncertainCdnLag.push(pkg.name);
            } else if (allYes) {
                verifiedPublished.push(pkg.name);
            } else if (allNo && !inPublishLog) {
                remainingUnpublished.push(pkg.name);
            } else {
                cdnLagDetected = true;
                uncertainCdnLag.push(pkg.name);
            }
        }
    }

    let artifactsState;
    if (integrityMismatches.length > 0) {
        artifactsState = 'INTEGRITY_MISMATCH';
    } else if (readErrors.length > 0) {
        artifactsState = 'READ_ERROR';
    } else if (cdnLagDetected) {
        artifactsState = verifiedPublished.length > 0 || uncertainCdnLag.length > 0 ? 'PARTIAL' : '0/N_CONFIRMED';
    } else if (totalCount > 0 && verifiedPublished.length === totalCount) {
        artifactsState = 'COMPLETE';
    } else if (verifiedPublished.length === 0) {
        artifactsState = '0/N_CONFIRMED';
    } else {
        artifactsState = 'PARTIAL';
    }

    // Dimension 3: Channels (inspect ALL reads for latest hijacking AND evaluate
    // supersession across ALL packages including UNPUBLISHED targets so recovery NEVER publishes behind a newer dist-tag!)
    let latestCorrupted = false;
    const distTagLagging = [];
    const distTagSuperseded = [];
    const supersededWhileUnpublished = [];
    if (Array.isArray(registryReads) && registryReads.length >= 2) {
        for (const pkg of packages) {
            const perRead = registryReads.map((rm) => rm?.[pkg.name]).filter(Boolean);
            if (perRead.length === 0) continue;
            for (const r of perRead) {
                const tags = r.distTags ?? {};
                if (checkpoint.distTag !== 'latest' && tags.latest && tags.latest === pkg.targetVersion) {
                    latestCorrupted = true;
                }
            }
            const lastEntry = perRead[perRead.length - 1];
            const currentAtTargetTag = lastEntry?.distTags?.[pkg.targetDistTag] ?? null;
            const isSuperseded =
                Boolean(currentAtTargetTag) && compareSemverLoose(currentAtTargetTag, pkg.targetVersion) > 0;
            if (isSuperseded) {
                distTagSuperseded.push(pkg.name);
                if (!lastEntry.exists) {
                    supersededWhileUnpublished.push(`${pkg.name} (dist-tag ${pkg.targetDistTag}=${currentAtTargetTag} > ${pkg.targetVersion})`);
                }
            } else if (lastEntry.exists && currentAtTargetTag !== pkg.targetVersion) {
                distTagLagging.push(pkg.name);
            }
        }
    }

    let channelsState;
    if (latestCorrupted) {
        channelsState = 'LATEST_CORRUPTED';
    } else if (artifactsState === 'READ_ERROR') {
        channelsState = 'UNPUBLISHED';
    } else if (supersededWhileUnpublished.length > 0) {
        channelsState = 'SUPERSEDED';
    } else if (artifactsState === '0/N_CONFIRMED') {
        channelsState = 'UNPUBLISHED';
    } else if (distTagLagging.length > 0 || artifactsState === 'PARTIAL' || cdnLagDetected) {
        channelsState = 'PARTIAL_TAG_LAG';
    } else if (distTagSuperseded.length > 0) {
        channelsState = 'SUPERSEDED';
    } else {
        channelsState = 'CONVERGED';
    }

    // Dimension 4: Git tag + GH Release
    let gitDimState;
    if (gitState.tagExists) {
        const tagMatchesRelease =
            typeof gitState.tagContainsReleaseSha === 'boolean'
                ? gitState.tagContainsReleaseSha
                : !(gitState.tagSha && checkpoint.releaseSha && gitState.tagSha !== checkpoint.releaseSha);
        if (!tagMatchesRelease) {
            gitDimState = 'TAG_SHA_CONFLICT';
        } else if (gitState.ghReleaseExists === false) {
            gitDimState = 'GH_RELEASE_MISSING';
        } else {
            gitDimState = 'TAG_MATCHES_SHA';
        }
    } else {
        gitDimState = 'TAG_MISSING';
    }

    // Dimension 5: Post-Release bookkeeping (release notes are advisory for Step 6!)
    const blockingPostRelease = [];
    if (!isLtsLine && !postReleaseState.backMergeLanded) blockingPostRelease.push('back-merge');
    if (!postReleaseState.ledgerRecorded) blockingPostRelease.push('release-lines.json');
    const pendingPostRelease = [...blockingPostRelease];
    if (!postReleaseState.notesPrExists) pendingPostRelease.push('release-notes');

    let postReleaseDimState;
    if (blockingPostRelease.length === 0) {
        postReleaseDimState = postReleaseState.notesPrExists ? 'COMPLETE' : 'NOTES_MISSING';
    } else if (!isLtsLine && !postReleaseState.backMergeLanded) {
        postReleaseDimState = 'BACKMERGE_PR_OPEN';
    } else {
        postReleaseDimState = 'LEDGER_LAGGING';
    }

    const hardStops = [];
    if (artifactsState === 'INTEGRITY_MISMATCH') {
        hardStops.push(`Integrity or build-provenance mismatch detected on: ${integrityMismatches.join(', ')}`);
    }
    if (artifactsState === 'READ_ERROR') {
        hardStops.push(`Registry read errors or incomplete quorum reads on ${readErrors.length} package(s) — refuse to guess state`);
    }
    if (channelsState === 'LATEST_CORRUPTED') {
        hardStops.push(`npm 'latest' dist-tag was unexpectedly moved to ${checkpoint.targetVersion} — EMERGENCY HALT & restore via ci/dist-tag-all.mjs`);
    }
    if (gitDimState === 'TAG_SHA_CONFLICT') {
        hardStops.push(`Git tag ${checkpoint.tagName} does not contain immutable checkpoint SHA ${checkpoint.releaseSha}`);
    }
    // Never authorize roll-forward publication of an older targetVersion behind a newer dist-tag!
    if (supersededWhileUnpublished.length > 0) {
        hardStops.push(
            `Refusing to publish ${checkpoint.targetVersion} behind newer dist-tag on ${supersededWhileUnpublished.length} package(s): ${supersededWhileUnpublished.slice(0, 3).join(', ')}`
        );
    }

    let recommendedAction;
    let nextRunState;
    const reVersionPermitted = false;
    let rePublishPermitted = false;
    const executionIsTerminal = TERMINAL_EXECUTION_STATES.has(executionState);

    if (hardStops.length > 0) {
        recommendedAction = 'HARD_STOP_ESCALATE';
        nextRunState = 'FAILED';
    } else if (executionState === 'ACTIVE') {
        recommendedAction = 'OBSERVE_ONLY_WAIT_FOR_RUNNING_JOB';
        nextRunState = 'RECONCILING';
    } else if (cdnLagDetected) {
        recommendedAction = 'HOLD_IN_RECONCILING';
        nextRunState = 'RECONCILING';
    } else if (artifactsState === '0/N_CONFIRMED') {
        if (executionIsTerminal || allowUnknownPrePublishProjection) {
            recommendedAction = 'START_FRESH_PUBLISH_FROM_CHECKPOINT';
            nextRunState = 'PUBLISHING';
            rePublishPermitted = true;
        } else {
            // Cannot prove no publisher is running when executionState === 'UNKNOWN' in live mode!
            recommendedAction = 'HOLD_IN_RECONCILING';
            nextRunState = 'RECONCILING';
        }
    } else if (artifactsState === 'PARTIAL') {
        if (executionIsTerminal) {
            recommendedAction = 'ROLL_FORWARD_REMAINING_PACKAGES';
            nextRunState = 'RECONCILING';
            rePublishPermitted = true;
        } else {
            // Refuse to authorize a second publisher while executionState is UNKNOWN!
            recommendedAction = 'HOLD_IN_RECONCILING';
            nextRunState = 'RECONCILING';
        }
    } else if (artifactsState === 'COMPLETE') {
        // When channelsState === 'SUPERSEDED', suppress backward dist-tag movement (do NOT
        // run CATCH_UP_DIST_TAGS_ONLY), while STILL enforcing git tag, GH release, back-merge & ledger checks!
        if (channelsState === 'PARTIAL_TAG_LAG') {
            recommendedAction = 'CATCH_UP_DIST_TAGS_ONLY';
            nextRunState = 'PUBLISHED';
        } else if (gitDimState === 'TAG_MISSING' || gitDimState === 'GH_RELEASE_MISSING') {
            recommendedAction = 'FINISH_GIT_TAG_AND_GH_RELEASE_ONLY';
            nextRunState = 'PUBLISHED';
        } else if (blockingPostRelease.length > 0) {
            recommendedAction = 'FINISH_POST_RELEASE_BOOKKEEPING';
            nextRunState = 'PUBLISHED';
        } else {
            recommendedAction = 'COMPLETE_NO_ACTION';
            nextRunState = 'VERIFIED';
        }
    } else {
        recommendedAction = 'HOLD_IN_RECONCILING';
        nextRunState = 'RECONCILING';
    }

    return {
        ok: hardStops.length === 0,
        dimensions: {
            execution: executionState,
            artifacts: artifactsState,
            channels: channelsState,
            git: gitDimState,
            postRelease: postReleaseDimState,
        },
        counts: {
            total: totalCount,
            verifiedPublished: verifiedPublished.length,
            remainingUnpublished: remainingUnpublished.length,
            uncertainCdnLag: uncertainCdnLag.length,
            integrityMismatches: integrityMismatches.length,
            readErrors: readErrors.length,
            distTagLagging: distTagLagging.length,
            distTagSuperseded: distTagSuperseded.length,
        },
        cdnLagDetected,
        hadEneedauth: logFacts.hadEneedauth,
        reVersionPermitted,
        rePublishPermitted,
        recommendedAction,
        nextRunState,
        hardStops,
        skipPackages: verifiedPublished,
        remainingPackages: remainingUnpublished,
        uncertainPackages: uncertainCdnLag,
        distTagSuperseded,
        pendingPostRelease,
        immutableReleaseSha: checkpoint.releaseSha,
        targetVersion: checkpoint.targetVersion,
        distTag: checkpoint.distTag,
    };
}

function checkGhReleaseExists(repoRoot, tagName) {
    try {
        execFileSync('gh', ['release', 'view', tagName], { cwd: repoRoot, stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

function checkNotesExistOnNextOrDisk(repoRoot, targetVersion, { strictRemote = false } = {}) {
    const relPath = `releases/v${targetVersion}.md`;
    const refs = strictRemote ? ['origin/next'] : ['origin/next', 'next'];
    for (const ref of refs) {
        try {
            execFileSync('git', ['cat-file', '-e', `${ref}:${relPath}`], { cwd: repoRoot, stdio: 'ignore' });
            return true;
        } catch {
            // Try next candidate
        }
    }
    return strictRemote ? false : existsSync(join(repoRoot, relPath));
}

function dispatchAuthorizedPublishWorkflow(repoRoot, checkpoint) {
    const isLts = typeof checkpoint.line === 'string' && checkpoint.line.startsWith('lts/');
    // Bind recovery dispatch explicitly to expected_checkpoint_hash, expected_release_sha,
    // expected_target_version, AND a unique per-dispatch `recovery_dispatch_id` embedded in publish.yml's
    // `run-name` so correlation is 100% deterministic with zero same-second or substring races!
    const recoveryDispatchId = `rec-${crypto.randomBytes(6).toString('hex')}`;
    const recoveryToken = `[recovery:${recoveryDispatchId}]`;
    const bindingFlags = [
        '-f', `expected_checkpoint_hash=${checkpoint.checkpointHash}`,
        '-f', `expected_release_sha=${checkpoint.releaseSha}`,
        '-f', `expected_target_version=${checkpoint.targetVersion}`,
        '-f', `recovery_dispatch_id=${recoveryDispatchId}`,
    ];
    const ghArgs = isLts
        ? [
            'workflow', 'run', 'publish.yml', '--ref', 'next',
            '-f', `line_branch=${checkpoint.line}`,
            '-f', `confirm_branch=${checkpoint.line}`,
            '-f', `db_impact=${checkpoint.dbImpact ?? 'none'}`,
            ...bindingFlags,
        ]
        : [
            'workflow', 'run', 'publish.yml', '--ref', 'main',
            '-f', 'confirm_branch=main',
            ...bindingFlags,
        ];
    const dispatchedAtMs = Math.floor(Date.now() / 1000) * 1000;
    execFileSync('gh', ghArgs, { cwd: repoRoot, stdio: 'inherit' });
    // Correlate strictly by the unique `[recovery:<id>]` token (never substring version/timestamp matching!)
    let dispatchedRunId = null;
    try {
        const raw = execFileSync(
            'gh',
            ['run', 'list', '--workflow', 'publish.yml', '--limit', '10', '--json', 'databaseId,createdAt,status,displayTitle'],
            { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const runs = JSON.parse(raw);
        if (Array.isArray(runs)) {
            const matched = runs.find(
                (r) => typeof r.displayTitle === 'string' && r.displayTitle.includes(recoveryToken)
            );
            if (matched?.databaseId) dispatchedRunId = matched.databaseId;
        }
    } catch {
        // Next probe holds in pendingCorrelation until [recovery:<id>] is positively identified
    }
    return {
        dispatched: true,
        workflow: 'publish.yml',
        recoveryDispatchId,
        dispatchedRunId,
        dispatchedAtMs,
        command: `gh ${ghArgs.join(' ')}`,
        expectedCheckpointHash: checkpoint.checkpointHash,
        immutableReleaseSha: checkpoint.releaseSha,
        expectedTargetVersion: checkpoint.targetVersion,
        reVersioned: false,
    };
}

export async function runPublishReconcile({
    repoRoot,
    checkpoint,
    dryRun,
    resuming = false,
    priorReceipt = null,
    simulatePartialPublish = null,
    publishLogPath = null,
    publishRunId = null,
    dispatchPublish = false,
    registryProbeFn = null,
    executionProbeFn = null,
    dispatchRecoveryPublishFn = null,
    beforeDispatchCheck = null,
    skipRemoteFetch = false,
    pendingRecoveryCorrelation = null,
}) {
    if (!checkpoint) {
        throw new Error('pre-publish-checkpoint.json is required before publish-reconcile');
    }

    const isLtsLine = typeof checkpoint.line === 'string' && checkpoint.line.startsWith('lts/');
    const publishLogText = publishLogPath && existsSync(publishLogPath) ? readFileSync(publishLogPath, 'utf8') : '';

    // Dry-run partial-publish simulation & deterministic --resume roll-forward proof
    if (dryRun && (simulatePartialPublish || priorReceipt?.status === 'reconciling')) {
        const packages = checkpoint.packages;
        const total = packages.length;

        if (resuming && priorReceipt?.status === 'reconciling') {
            const alreadyVerified = new Set(priorReceipt.reconciliation?.skipPackages ?? []);
            const resumedRemaining = packages.filter((p) => !alreadyVerified.has(p.name));

            const fullRead = {};
            for (const p of packages) {
                fullRead[p.name] = {
                    exists: true,
                    distTags: { [p.targetDistTag]: p.targetVersion },
                    integrity: 'sha512-simulated-quorum-ok',
                };
            }
            const converged = evaluateFiveDimensionalState({
                checkpoint,
                executionState: 'COMPLETED',
                registryReads: [fullRead, fullRead],
                gitState: { tagExists: true, tagSha: checkpoint.releaseSha, tagContainsReleaseSha: true, ghReleaseExists: true },
                postReleaseState: { backMergeLanded: true, ledgerRecorded: true, notesPrExists: true },
                isLtsLine,
            });

            return {
                status: 'passed',
                ok: true,
                dryRun: true,
                resumedFromPartial: true,
                rollForwardSummary: {
                    skippedAlreadyPublishedCount: alreadyVerified.size,
                    resumedAndPublishedCount: resumedRemaining.length,
                    totalPackages: total,
                    reVersioned: false,
                    immutableReleaseShaPreserved: checkpoint.releaseSha,
                    skippedSample: [...alreadyVerified].slice(0, 5),
                    resumedSample: resumedRemaining.slice(0, 5).map((p) => p.name),
                },
                reconciliation: converged,
                summary:
                    `[dry-run --resume] Roll-forward recovered partial publish: skipped ${alreadyVerified.size}/${total} ` +
                    `already-verified packages, published remaining ${resumedRemaining.length}/${total} without re-bumping -> COMPLETE (${total}/${total})`,
            };
        }

        const [simK, simN] = simulatePartialPublish.split('/').map(Number);
        const publishedCount = total === simN ? simK : Math.min(total, Math.round((simK / simN) * total));
        const partialRead = {};
        for (let i = 0; i < total; i++) {
            const p = packages[i];
            const isPublished = i < publishedCount;
            partialRead[p.name] = {
                exists: isPublished,
                distTags: isPublished ? { [p.targetDistTag]: p.targetVersion } : {},
                ...(isPublished ? { integrity: 'sha512-simulated-quorum-ok' } : {}),
            };
        }
        const reconciled = evaluateFiveDimensionalState({
            checkpoint,
            executionState: 'FAILED_MID_UPLOAD',
            registryReads: [partialRead, partialRead],
            publishLogText: `npm error code ENEEDAUTH\n+ ${packages[0]?.name ?? '@memberjunction/core'}@${checkpoint.targetVersion}\n`,
            gitState: { tagExists: false, tagSha: null, ghReleaseExists: false },
            postReleaseState: { backMergeLanded: false, ledgerRecorded: false, notesPrExists: false },
            isLtsLine,
        });

        return {
            status: 'reconciling',
            ok: true,
            dryRun: true,
            simulatedPartialSpec: simulatePartialPublish,
            reconciliation: reconciled,
            summary:
                `[dry-run] Simulated mid-publish stall at ${reconciled.counts.verifiedPublished}/${reconciled.counts.total} packages ` +
                `(${reconciled.counts.remainingUnpublished} remaining). Saved RECONCILING receipt — re-run with --resume to roll forward without re-bumping.`,
        };
    }

    // Standard dry-run rehearsal (pre-publish dry-run projection)
    if (dryRun && !registryProbeFn) {
        const emptyRead = {};
        for (const p of checkpoint.packages) {
            emptyRead[p.name] = { exists: false, distTags: {} };
        }
        const prePublishEval = evaluateFiveDimensionalState({
            checkpoint,
            executionState: 'UNKNOWN',
            registryReads: [emptyRead, emptyRead],
            publishLogText,
            gitState: { tagExists: false, tagSha: null, ghReleaseExists: false },
            postReleaseState: { backMergeLanded: false, ledgerRecorded: false, notesPrExists: false },
            isLtsLine,
            allowUnknownPrePublishProjection: true,
        });

        return {
            status: 'passed',
            ok: prePublishEval.ok,
            dryRun: true,
            reconciliation: prePublishEval,
            summary:
                `[dry-run] 5D reconciliation confirmed ${prePublishEval.dimensions.artifacts} ` +
                `(action=${prePublishEval.recommendedAction}, 0/${prePublishEval.counts.total} live, ready for OIDC publish.yml)`,
        };
    }

    // Refresh authoritative remote git refs (tags + origin/next + target branch)
    // and FAIL CLOSED if the remote refresh fails in live mode (never reconcile against stale local refs!).
    if (!dryRun && !skipRemoteFetch) {
        const pubBranch = isLtsLine ? checkpoint.line : 'main';
        const refspecs = ['next:refs/remotes/origin/next'];
        if (pubBranch && pubBranch !== 'next') {
            refspecs.push(`${pubBranch}:refs/remotes/origin/${pubBranch}`);
        }
        try {
            execFileSync('git', ['fetch', '--tags', '--force', 'origin', ...refspecs], {
                cwd: repoRoot,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } catch (err) {
            throw new Error(
                `live publish-reconcile could not refresh authoritative remote refs (origin/next, tags, origin/${pubBranch}): ${err.message}`
            );
        }
    }

    // Honor pending recovery correlation persisted on runState (survives transient fetch failures!)
    // OR on priorReceipt.executionProbe until a replacement run is positively correlated!
    const activePending =
        (pendingRecoveryCorrelation?.pendingCorrelation ? pendingRecoveryCorrelation : null) ??
        (priorReceipt?.executionProbe?.pendingCorrelation ? priorReceipt.executionProbe : null);
    let priorPendingCorr = Boolean(activePending);
    let pendingMinCreatedAtMs = priorPendingCorr ? (activePending.dispatchedAtMs ?? null) : null;
    let pendingIgnoreRunIds = priorPendingCorr ? [...(activePending.ignoreRunIds ?? [])] : [];
    let pendingRecoveryDispatchId = priorPendingCorr ? (activePending.recoveryDispatchId ?? null) : null;
    let trackedPublishRunId = publishRunId ?? (priorPendingCorr ? null : priorReceipt?.activePublishRunId ?? null);

    const probeOnce = async () => {
        const execInfoRaw = executionProbeFn
            ? await executionProbeFn(checkpoint, {
                publishRunId: trackedPublishRunId,
                minRunCreatedAtMs: pendingMinCreatedAtMs,
                ignoreRunIds: pendingIgnoreRunIds,
                expectedRecoveryDispatchId: pendingRecoveryDispatchId,
            })
            : probeWorkflowExecutionState(repoRoot, {
                line: checkpoint.line,
                releaseSha: checkpoint.releaseSha,
                targetVersion: checkpoint.targetVersion,
                publishRunId: trackedPublishRunId,
                minRunCreatedAtMs: pendingMinCreatedAtMs,
                ignoreRunIds: pendingIgnoreRunIds,
                expectedRecoveryDispatchId: pendingRecoveryDispatchId,
            });
        const execInfo = typeof execInfoRaw === 'string' ? { executionState: execInfoRaw } : { ...(execInfoRaw ?? { executionState: 'UNKNOWN' }) };
        // While pendingCorrelation is unresolved, NEVER pass an uncorrelated terminal state into
        // evaluateFiveDimensionalState (force ACTIVE or UNKNOWN so rePublishPermitted stays FALSE!).
        if (priorPendingCorr && (!execInfo.runId || execInfo.strictlyCorrelated !== true)) {
            execInfo.pendingCorrelation = true;
            execInfo.dispatchedAtMs = pendingMinCreatedAtMs;
            execInfo.ignoreRunIds = pendingIgnoreRunIds;
            execInfo.recoveryDispatchId = pendingRecoveryDispatchId;
            if (execInfo.executionState !== 'ACTIVE') {
                execInfo.executionState = 'UNKNOWN';
            }
        }
        const executionState = execInfo.executionState ?? 'UNKNOWN';

        const registryReads = registryProbeFn
            ? await registryProbeFn(checkpoint)
            : await probeRegistryQuorum(checkpoint, { repoRoot });

        let tagExists = false;
        let tagSha = null;
        try {
            tagSha = execFileSync('git', ['rev-parse', '--verify', `refs/tags/${checkpoint.tagName}^{commit}`], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            }).trim();
            tagExists = true;
        } catch {
            tagExists = false;
        }

        const tagContainsReleaseSha =
            tagExists && tagSha && checkpoint.releaseSha
                ? isTreeEquivalentDescendant(repoRoot, checkpoint.releaseSha, tagSha, checkpoint.releaseTreeSha ?? null)
                : false;

        const ghReleaseExists = tagExists ? checkGhReleaseExists(repoRoot, checkpoint.tagName) : false;

        const rl = loadCanonicalReleaseLines(repoRoot, { strictOriginNext: !dryRun });
        const ledgerRecorded = Boolean(
            rl?.edge?.releases?.[checkpoint.targetVersion] ||
            Object.values(rl?.lines ?? {}).some((l) => Boolean(l?.releases?.[checkpoint.targetVersion]))
        );

        // Verify the actual tagged release commit (`tagSha`) landed on authoritative `origin/next`
        // (no local `next` fallback in live mode!).
        const backMergeLanded = isLtsLine
            ? true
            : Boolean(tagExists && tagSha && isAncestorOfRef(repoRoot, tagSha, 'origin/next'));

        const evaluated = evaluateFiveDimensionalState({
            checkpoint,
            executionState,
            registryReads,
            publishLogText,
            gitState: { tagExists, tagSha, tagContainsReleaseSha, ghReleaseExists },
            postReleaseState: {
                backMergeLanded,
                ledgerRecorded,
                notesPrExists: checkNotesExistOnNextOrDisk(repoRoot, checkpoint.targetVersion, { strictRemote: !dryRun }),
            },
            isLtsLine,
            requireIntegrityEvidence: !registryProbeFn,
        });
        return { evaluated, execInfo };
    };

    let { evaluated: reconciled, execInfo } = await probeOnce();
    let recoveryDispatch = null;

    // Connect live recovery to an authorized checkpoint-bound publish invocation when terminal & permitted!
    // NEVER dispatch recovery while pendingCorrelation is still unresolved!
    if (
        !dryRun &&
        resuming &&
        !execInfo?.pendingCorrelation &&
        reconciled.rePublishPermitted &&
        (reconciled.recommendedAction === 'ROLL_FORWARD_REMAINING_PACKAGES' ||
            reconciled.recommendedAction === 'START_FRESH_PUBLISH_FROM_CHECKPOINT') &&
        (dispatchPublish || Boolean(dispatchRecoveryPublishFn))
    ) {
        const oldFailedId = execInfo?.runId ?? trackedPublishRunId ?? null;
        // Invoke beforeDispatchCheck synchronously immediately before initiating dispatch
        // (zero await/microtask yield between validation and dispatch start!).
        if (typeof beforeDispatchCheck === 'function') {
            beforeDispatchCheck(checkpoint, reconciled);
        }
        const dispatchPromise = dispatchRecoveryPublishFn
            ? dispatchRecoveryPublishFn(checkpoint, reconciled)
            : dispatchAuthorizedPublishWorkflow(repoRoot, checkpoint);
        recoveryDispatch = await dispatchPromise;

        // ALWAYS replace correlation context with the NEW dispatch B's token, timestamp,
        // and updated ignore list BEFORE re-probing so consecutive recoveries NEVER match A's stale token!
        const nextIgnoreIds = [...new Set([...pendingIgnoreRunIds, ...(oldFailedId ? [oldFailedId] : [])])];
        pendingIgnoreRunIds = nextIgnoreIds;
        pendingMinCreatedAtMs = recoveryDispatch?.dispatchedAtMs ?? (Math.floor(Date.now() / 1000) * 1000);
        pendingRecoveryDispatchId = recoveryDispatch?.recoveryDispatchId ?? null;
        priorPendingCorr = Boolean(pendingRecoveryDispatchId || !executionProbeFn);

        if (recoveryDispatch?.dispatchedRunId) {
            trackedPublishRunId = recoveryDispatch.dispatchedRunId;
            const after = await probeOnce();
            reconciled = after.evaluated;
            execInfo = after.execInfo;
        } else if (executionProbeFn) {
            trackedPublishRunId = null;
            const after = await probeOnce();
            reconciled = after.evaluated;
            execInfo = after.execInfo;
        } else {
            trackedPublishRunId = null;
            execInfo = {
                executionState: 'UNKNOWN',
                runId: null,
                strictlyCorrelated: false,
                pendingCorrelation: true,
                recoveryDispatchId: pendingRecoveryDispatchId,
                dispatchedAtMs: pendingMinCreatedAtMs,
                ignoreRunIds: pendingIgnoreRunIds,
                note: `Recovery workflow dispatched (${pendingRecoveryDispatchId ?? 'untagged'}); awaiting positive [recovery:<id>] correlation before permitting any further dispatch`,
            };
            reconciled = {
                ...reconciled,
                dimensions: { ...reconciled.dimensions, execution: 'UNKNOWN' },
                rePublishPermitted: false,
                recommendedAction: 'HOLD_IN_RECONCILING',
                nextRunState: 'RECONCILING',
            };
        }
    }

    const status = !reconciled.ok
        ? 'failed'
        : reconciled.recommendedAction === 'COMPLETE_NO_ACTION'
            ? 'passed'
            : 'reconciling';

    const observationOnly =
        status === 'reconciling' &&
        reconciled.rePublishPermitted &&
        !recoveryDispatch;

    return {
        status,
        ok: reconciled.ok,
        dryRun,
        observationOnly,
        // Prefer the latest positively identified run ID (e.g. active replacement run 42 over old run 41)!
        activePublishRunId: execInfo?.runId ?? trackedPublishRunId ?? null,
        executionProbe: execInfo,
        recoveryDispatch,
        reconciliation: reconciled,
        summary: reconciled.ok
            ? `5D reconciliation: artifacts=${reconciled.dimensions.artifacts} (${reconciled.counts.verifiedPublished}/${reconciled.counts.total}), exec=${reconciled.dimensions.execution}, action=${reconciled.recommendedAction}${observationOnly ? ' (pass --dispatch-publish to trigger checkpoint-bound recovery)' : ''}`
            : `5D reconciliation HARD STOP: ${reconciled.hardStops.join('; ')}`,
    };
}
