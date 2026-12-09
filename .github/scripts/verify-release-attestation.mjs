#!/usr/bin/env node
/**
 * verify-release-attestation.mjs
 *
 * Pre-publish release gate verifier for MemberJunction (`publish.yml`).
 *
 * Enforces the Immutable Release Commit Invariant:
 *   1. Every required GitHub Check Run MUST exist on the EXACT target commit SHA
 *      with status="completed" and conclusion="success" (skipped/neutral/cancelled/missing FAIL).
 *   2. When a `release-gate-attestation.json` artifact is supplied, its SHA, tree_hash,
 *      SHA-256 canonical payload digest, matrix_results, and unwaived skip_count are verified.
 *   3. Emergency hotfix waivers are NEVER silent: a waived gate requires a valid waiver issue
 *      reference, an explicit approver, and (for core safety gates) dual approval, and emits
 *      an immutable audit record for `certifications/waivers/<version>.md`.
 *
 * Zero external dependencies (Node stdlib only) so CI runs this in <1 second without pnpm install.
 *
 * Usage:
 *   node .github/scripts/verify-release-attestation.mjs \
 *     --sha <commit-sha> \
 *     --repo <owner/repo> \
 *     --required-check "Release Gate / Release Gate Verdict & Attestation" \
 *     [--attestation-file path/to/release-gate-attestation.json] \
 *     [--tree-hash <git-tree-sha>] \
 *     [--waiver-issue "#1234"] \
 *     [--waived-gates "live-model,regression-ux"] \
 *     [--waiver-approver "cadam11"] \
 *     [--dual-approval] \
 *     [--write-waiver-record certifications/waivers/6.3.0.md] \
 *     [--version 6.3.0]
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ATTESTATION_SCHEMA_VERSION = '1.0.0';

/**
 * Core safety gates that cannot be waived by a single approver — they require
 * dual approval in the `npm-waiver-override` GitHub Environment.
 */
export const CORE_SAFETY_GATES = new Set([
    'unit-tests',
    'static-guards',
    'integration-sqlserver',
    'integration-postgres',
    'it220-pentest',
    'pg-migrations',
]);

/**
 * Non-core gates that may be waived on an emergency hotfix with single approval
 * + waiver issue + immutable audit record.
 */
export const SINGLE_APPROVAL_WAIVABLE_GATES = new Set([
    'live-model',
    'regression-ux',
    'playwright-e2e',
    'bizapps-canary',
    'eds-integration',
]);

export const ALL_WAIVABLE_GATES = new Set([
    ...CORE_SAFETY_GATES,
    ...SINGLE_APPROVAL_WAIVABLE_GATES,
]);

/**
 * Deterministic canonical JSON serialization (sorted object keys recursively)
 * so digest computation is byte-identical regardless of property insertion order.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function CanonicalJson(value) {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => CanonicalJson(item)).join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    const pairs = keys.map((key) => `${JSON.stringify(key)}:${CanonicalJson(value[key])}`);
    return `{${pairs.join(',')}}`;
}

/**
 * Compute SHA-256 hex digest over the attestation payload (excluding `digest` itself).
 *
 * @param {Record<string, unknown>} attestation
 * @returns {string}
 */
export function ComputeAttestationDigest(attestation) {
    const copy = { ...attestation };
    delete copy.digest;
    return createHash('sha256').update(CanonicalJson(copy), 'utf8').digest('hex');
}

/**
 * Build a complete, digest-stamped release gate attestation object.
 *
 * @param {{
 *   sha: string,
 *   tree_hash: string,
 *   ref?: string,
 *   workflow_run_id?: string,
 *   workflow_run_url?: string,
 *   generated_at?: string,
 *   matrix_results: Record<string, string>,
 *   skip_count?: number,
 *   waived_checks?: string[],
 *   strict_skip_gate?: boolean,
 * }} input
 */
export function CreateAttestation(input) {
    const waivedSet = new Set(input.waived_checks ?? []);
    const failing = Object.entries(input.matrix_results)
        .filter(([gate, status]) => status !== 'success' && !waivedSet.has(gate))
        .map(([gate]) => gate);
    const skipCount = Number(input.skip_count ?? 0);
    const verdict = failing.length === 0 && skipCount === 0 ? 'pass' : 'fail';

    const payload = {
        schema_version: ATTESTATION_SCHEMA_VERSION,
        sha: input.sha,
        tree_hash: input.tree_hash,
        ref: input.ref ?? '',
        workflow_run_id: String(input.workflow_run_id ?? ''),
        workflow_run_url: input.workflow_run_url ?? '',
        generated_at: input.generated_at ?? new Date().toISOString(),
        strict_skip_gate: Boolean(input.strict_skip_gate),
        skip_count: skipCount,
        waived_checks: [...waivedSet].sort(),
        matrix_results: input.matrix_results,
        verdict,
    };

    return {
        ...payload,
        digest: ComputeAttestationDigest(payload),
    };
}

/**
 * Validate a parsed `release-gate-attestation.json` payload against expected SHA,
 * tree hash, integrity digest, zero unwaived skips, and matrix statuses.
 *
 * @param {Record<string, unknown>} attestation
 * @param {{ expectedSha: string, expectedTreeHash?: string, allowedWaivedGates?: string[] }} opts
 * @returns {{ passed: boolean, errors: string[] }}
 */
export function VerifyAttestationPayload(attestation, opts) {
    const errors = [];
    if (!attestation || typeof attestation !== 'object') {
        return { passed: false, errors: ['Attestation payload is missing or not a JSON object.'] };
    }

    if (attestation.schema_version !== ATTESTATION_SCHEMA_VERSION) {
        errors.push(`Unsupported attestation schema_version: expected ${ATTESTATION_SCHEMA_VERSION}, got ${String(attestation.schema_version)}.`);
    }

    if (attestation.sha !== opts.expectedSha) {
        errors.push(`Attestation SHA mismatch: expected ${opts.expectedSha}, got ${String(attestation.sha)}.`);
    }

    if (opts.expectedTreeHash && attestation.tree_hash !== opts.expectedTreeHash) {
        errors.push(`Attestation tree_hash mismatch: expected ${opts.expectedTreeHash}, got ${String(attestation.tree_hash)}.`);
    }

    const expectedDigest = ComputeAttestationDigest(attestation);
    if (!attestation.digest || attestation.digest !== expectedDigest) {
        errors.push(`Attestation digest verification failed (possible tampering or corruption).`);
    }

    if (typeof attestation.skip_count !== 'number' || attestation.skip_count < 0) {
        errors.push(`Attestation skip_count must be a non-negative number.`);
    } else if (attestation.skip_count > 0) {
        errors.push(`Attestation reports ${attestation.skip_count} unwaived skipped check(s); release gate requires 0.`);
    }

    const allowedWaivers = new Set(opts.allowedWaivedGates ?? []);
    const recordedWaivers = Array.isArray(attestation.waived_checks) ? attestation.waived_checks : [];
    for (const gate of recordedWaivers) {
        if (!allowedWaivers.has(gate)) {
            errors.push(`Attestation waives gate "${gate}" without a matching authorized emergency waiver.`);
        }
    }

    const matrix = attestation.matrix_results;
    if (!matrix || typeof matrix !== 'object' || Object.keys(matrix).length === 0) {
        errors.push('Attestation matrix_results is empty.');
    } else {
        for (const [gate, status] of Object.entries(matrix)) {
            if (status !== 'success' && !allowedWaivers.has(gate)) {
                errors.push(`Required gate "${gate}" did not succeed (status="${String(status)}").`);
            }
        }
    }

    if (attestation.verdict !== 'pass' && allowedWaivers.size === 0) {
        errors.push(`Attestation verdict is "${String(attestation.verdict)}" (expected "pass").`);
    }

    return { passed: errors.length === 0, errors };
}

/**
 * Evaluate GitHub Check Runs for a specific commit SHA against required check names.
 * When multiple check runs share the same name (re-runs), the most recent completed run wins.
 *
 * @param {Array<{ name: string, status: string, conclusion: string | null, id?: number, completed_at?: string | null, html_url?: string }>} checkRuns
 * @param {string[]} requiredChecks
 * @param {{ waivedChecks?: string[] }} [opts]
 * @returns {{ passed: boolean, missing: string[], failed: Array<{ name: string, status: string, conclusion: string | null, url?: string }>, passedChecks: string[], waived: string[] }}
 */
export function EvaluateCheckRuns(checkRuns, requiredChecks, opts = {}) {
    const waivedSet = new Set(opts.waivedChecks ?? []);
    const latestByName = new Map();

    for (const run of checkRuns) {
        const existing = latestByName.get(run.name);
        if (!existing) {
            latestByName.set(run.name, run);
            continue;
        }
        const existingId = Number(existing.id ?? 0);
        const currentId = Number(run.id ?? 0);
        if (currentId >= existingId) {
            latestByName.set(run.name, run);
        }
    }

    const missing = [];
    const failed = [];
    const passedChecks = [];
    const waived = [];

    for (const name of requiredChecks) {
        if (waivedSet.has(name)) {
            waived.push(name);
            continue;
        }
        const run = latestByName.get(name);
        if (!run) {
            missing.push(name);
            continue;
        }
        if (run.status === 'completed' && run.conclusion === 'success') {
            passedChecks.push(name);
        } else {
            failed.push({
                name,
                status: run.status,
                conclusion: run.conclusion,
                url: run.html_url,
            });
        }
    }

    return {
        passed: missing.length === 0 && failed.length === 0,
        missing,
        failed,
        passedChecks,
        waived,
    };
}

/**
 * Validate an emergency hotfix waiver request.
 *
 * @param {{
 *   waiverIssue?: string,
 *   waivedGates?: string[],
 *   approver?: string,
 *   dualApproval?: boolean,
 * }} input
 * @returns {{ active: boolean, valid: boolean, errors: string[], waivedGates: string[], requiresDualApproval: boolean }}
 */
export function EvaluateEmergencyWaiver(input) {
    const waivedGates = (input.waivedGates ?? []).map((g) => g.trim()).filter(Boolean);
    const hasWaiverIssue = Boolean(input.waiverIssue && input.waiverIssue.trim());

    if (waivedGates.length === 0 && !hasWaiverIssue) {
        return { active: false, valid: true, errors: [], waivedGates: [], requiresDualApproval: false };
    }

    const errors = [];
    if (!hasWaiverIssue) {
        errors.push('waived_gates was provided without a waiver_issue reference (e.g. #1234 or full GitHub issue URL).');
    } else if (!/^(#\d+|https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+)$/.test(input.waiverIssue.trim())) {
        errors.push(`waiver_issue "${input.waiverIssue}" must be "#<number>" or a GitHub issue URL.`);
    }

    if (waivedGates.length === 0) {
        errors.push('waiver_issue was provided without any waived_gates.');
    }

    if (!input.approver || !input.approver.trim()) {
        errors.push('Emergency waiver requires a non-empty approver login.');
    }

    for (const gate of waivedGates) {
        if (!ALL_WAIVABLE_GATES.has(gate)) {
            errors.push(`Unknown waivable gate "${gate}". Allowed: ${[...ALL_WAIVABLE_GATES].sort().join(', ')}.`);
        }
    }

    const coreWaived = waivedGates.filter((g) => CORE_SAFETY_GATES.has(g));
    const requiresDualApproval = coreWaived.length > 0;
    if (requiresDualApproval && !input.dualApproval) {
        errors.push(`Waiving core safety gate(s) [${coreWaived.join(', ')}] requires --dual-approval from Release + Security owners in npm-waiver-override.`);
    }

    return {
        active: true,
        valid: errors.length === 0,
        errors,
        waivedGates,
        requiresDualApproval,
    };
}

/**
 * Render an immutable Markdown waiver audit record for `certifications/waivers/<version>.md`.
 *
 * @param {{
 *   version: string,
 *   sha: string,
 *   approver: string,
 *   waiverIssue: string,
 *   waivedGates: string[],
 *   dualApproval: boolean,
 *   timestamp?: string,
 * }} record
 * @returns {string}
 */
export function RenderWaiverRecord(record) {
    const ts = record.timestamp ?? new Date().toISOString();
    const auditJson = JSON.stringify({
        version: record.version,
        commit_sha: record.sha,
        approver: record.approver,
        waiver_issue: record.waiverIssue,
        waived_gates: record.waivedGates,
        dual_approval: record.dualApproval,
        timestamp: ts,
        expires_next_patch: true,
    }, null, 2);

    return [
        `# Emergency Release Gate Waiver — ${record.version}`,
        '',
        '> **IMMUTABLE AUDIT RECORD** — This waiver applies ONLY to the commit SHA below and expires automatically on the next release/patch (`expires_next_patch: true`).',
        '',
        `- **Version:** \`${record.version}\``,
        `- **Commit SHA:** \`${record.sha}\``,
        `- **Approver:** @${record.approver}`,
        `- **Waiver Issue:** ${record.waiverIssue}`,
        `- **Waived Gates:** ${record.waivedGates.map((g) => `\`${g}\``).join(', ')}`,
        `- **Dual Approval:** ${record.dualApproval ? 'Yes' : 'No (non-core gate)'}`,
        `- **Timestamp (UTC):** ${ts}`,
        '',
        '```json',
        auditJson,
        '```',
        '',
    ].join('\n');
}

/**
 * Fetch all GitHub Check Runs for a commit SHA with pagination.
 *
 * @param {{ repo: string, sha: string, token: string, fetchImpl?: typeof fetch }} params
 */
export async function FetchCheckRuns({ repo, sha, token, fetchImpl = fetch }) {
    const allRuns = [];
    let page = 1;
    const MAX_PAGES = 10; // Cap pagination at 1,000 check runs per commit (100/page)

    while (page <= MAX_PAGES) {
        const url = `https://api.github.com/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`;
        const res = await fetchImpl(url, {
            headers: {
                accept: 'application/vnd.github+json',
                authorization: `Bearer ${token}`,
                'x-github-api-version': '2022-11-28',
            },
        });
        if (!res.ok) {
            const body = await res.text();
            throw new Error(`GitHub Check Runs API returned HTTP ${res.status} for ${repo}@${sha}: ${body}`);
        }
        const data = await res.json();
        const runs = Array.isArray(data.check_runs) ? data.check_runs : [];
        allRuns.push(...runs);
        if (runs.length < 100 || allRuns.length >= Number(data.total_count ?? 0)) {
            break;
        }
        page += 1;
    }

    return allRuns;
}

/**
 * Parse CLI arguments cleanly.
 *
 * @param {string[]} argv
 */
export function ParseCliArgs(argv) {
    const opts = {
        sha: '',
        repo: process.env.GITHUB_REPOSITORY ?? '',
        treeHash: '',
        attestationFile: '',
        requiredChecks: [],
        waiverIssue: '',
        waivedGates: [],
        waiverApprover: '',
        dualApproval: false,
        writeWaiverRecord: '',
        version: 'unreleased',
        skipApiChecks: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => {
            if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
            return argv[++i];
        };

        if (arg === '--sha') opts.sha = next();
        else if (arg.startsWith('--sha=')) opts.sha = arg.slice('--sha='.length);
        else if (arg === '--repo') opts.repo = next();
        else if (arg.startsWith('--repo=')) opts.repo = arg.slice('--repo='.length);
        else if (arg === '--tree-hash') opts.treeHash = next();
        else if (arg.startsWith('--tree-hash=')) opts.treeHash = arg.slice('--tree-hash='.length);
        else if (arg === '--attestation-file') opts.attestationFile = next();
        else if (arg.startsWith('--attestation-file=')) opts.attestationFile = arg.slice('--attestation-file='.length);
        else if (arg === '--required-check') opts.requiredChecks.push(next());
        else if (arg.startsWith('--required-check=')) opts.requiredChecks.push(arg.slice('--required-check='.length));
        else if (arg === '--waiver-issue') opts.waiverIssue = next();
        else if (arg.startsWith('--waiver-issue=')) opts.waiverIssue = arg.slice('--waiver-issue='.length);
        else if (arg === '--waived-gates') opts.waivedGates.push(...next().split(',').map((s) => s.trim()).filter(Boolean));
        else if (arg.startsWith('--waived-gates=')) opts.waivedGates.push(...arg.slice('--waived-gates='.length).split(',').map((s) => s.trim()).filter(Boolean));
        else if (arg === '--waiver-approver') opts.waiverApprover = next();
        else if (arg.startsWith('--waiver-approver=')) opts.waiverApprover = arg.slice('--waiver-approver='.length);
        else if (arg === '--dual-approval') opts.dualApproval = true;
        else if (arg === '--write-waiver-record') opts.writeWaiverRecord = next();
        else if (arg.startsWith('--write-waiver-record=')) opts.writeWaiverRecord = arg.slice('--write-waiver-record='.length);
        else if (arg === '--version') opts.version = next();
        else if (arg.startsWith('--version=')) opts.version = arg.slice('--version='.length);
        else if (arg === '--skip-api-checks') opts.skipApiChecks = true;
        else throw new Error(`Unknown argument: ${arg}`);
    }

    return opts;
}

async function main() {
    let opts;
    try {
        opts = ParseCliArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`::error::verify-release-attestation: ${err.message}`);
        process.exit(2);
    }

    if (!opts.sha) {
        console.error('::error::verify-release-attestation: --sha is required.');
        process.exit(2);
    }

    const waiver = EvaluateEmergencyWaiver({
        waiverIssue: opts.waiverIssue,
        waivedGates: opts.waivedGates,
        approver: opts.waiverApprover,
        dualApproval: opts.dualApproval,
    });

    if (waiver.active && !waiver.valid) {
        for (const err of waiver.errors) {
            console.error(`::error::Waiver validation failed: ${err}`);
        }
        process.exit(1);
    }

    let failed = false;

    if (opts.attestationFile) {
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(opts.attestationFile, 'utf8'));
        } catch (err) {
            console.error(`::error::Failed to read attestation file ${opts.attestationFile}: ${err.message}`);
            process.exit(1);
        }
        const verdict = VerifyAttestationPayload(parsed, {
            expectedSha: opts.sha,
            expectedTreeHash: opts.treeHash || undefined,
            allowedWaivedGates: waiver.waivedGates,
        });
        if (!verdict.passed) {
            failed = true;
            for (const err of verdict.errors) {
                console.error(`::error::Attestation verification failed: ${err}`);
            }
        } else {
            console.log(`Attestation file verified for ${opts.sha} (digest=${parsed.digest.slice(0, 12)}...).`);
        }
    }

    if (!opts.skipApiChecks && opts.requiredChecks.length > 0) {
        const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
        if (!token || !opts.repo) {
            console.error('::error::verify-release-attestation: GITHUB_TOKEN and --repo (or GITHUB_REPOSITORY) are required to verify GitHub Check Runs.');
            process.exit(2);
        }
        const runs = await FetchCheckRuns({ repo: opts.repo, sha: opts.sha, token });
        const checkResult = EvaluateCheckRuns(runs, opts.requiredChecks, {
            waivedChecks: waiver.waivedGates,
        });

        for (const name of checkResult.passedChecks) {
            console.log(`  [PASS] ${name}`);
        }
        for (const name of checkResult.waived) {
            console.log(`  [WAIVED] ${name} (issue: ${opts.waiverIssue}, approver: @${opts.waiverApprover})`);
        }
        for (const name of checkResult.missing) {
            console.error(`::error::Required check "${name}" has NOT run on commit ${opts.sha}.`);
            failed = true;
        }
        for (const f of checkResult.failed) {
            console.error(`::error::Required check "${f.name}" on commit ${opts.sha} is not green (status=${f.status}, conclusion=${f.conclusion}). ${f.url ?? ''}`);
            failed = true;
        }
    }

    if (failed) {
        process.exit(1);
    }

    if (waiver.active && opts.writeWaiverRecord) {
        const markdown = RenderWaiverRecord({
            version: opts.version,
            sha: opts.sha,
            approver: opts.waiverApprover,
            waiverIssue: opts.waiverIssue,
            waivedGates: waiver.waivedGates,
            dualApproval: opts.dualApproval,
        });
        mkdirSync(dirname(opts.writeWaiverRecord), { recursive: true });
        writeFileSync(opts.writeWaiverRecord, markdown, 'utf8');
        console.log(`Wrote immutable emergency waiver audit record to ${opts.writeWaiverRecord}.`);
    }

    console.log(`Release attestation verification PASSED for ${opts.sha}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        console.error(`::error::verify-release-attestation failed unexpectedly: ${err.message}`);
        process.exit(1);
    });
}
