import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    ComputeAttestationDigest,
    CreateAttestation,
    EvaluateCheckRuns,
    EvaluateEmergencyWaiver,
    ParseCliArgs,
    RenderWaiverRecord,
    VerifyAttestationPayload,
} from './verify-release-attestation.mjs';

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';
const TREE_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('verify-release-attestation', () => {
    it('creates and verifies a valid SHA-pinned attestation with deterministic digest', () => {
        const att = CreateAttestation({
            sha: SHA_A,
            tree_hash: TREE_A,
            ref: 'refs/heads/main',
            workflow_run_id: '999',
            matrix_results: {
                'static-guards': 'success',
                'unit-tests': 'success',
                'integration-sqlserver': 'success',
                'integration-postgres': 'success',
                'live-model': 'success',
            },
            skip_count: 0,
            strict_skip_gate: true,
        });

        assert.equal(att.verdict, 'pass');
        assert.equal(att.digest, ComputeAttestationDigest(att));

        const check = VerifyAttestationPayload(att, {
            expectedSha: SHA_A,
            expectedTreeHash: TREE_A,
        });
        assert.equal(check.passed, true);
        assert.deepEqual(check.errors, []);
    });

    it('rejects post-validation SHA mutation and tampered digests', () => {
        const att = CreateAttestation({
            sha: SHA_A,
            tree_hash: TREE_A,
            matrix_results: { 'unit-tests': 'success' },
            skip_count: 0,
        });

        const wrongSha = VerifyAttestationPayload(att, { expectedSha: SHA_B });
        assert.equal(wrongSha.passed, false);
        assert.ok(wrongSha.errors.some((e) => e.includes('SHA mismatch')));

        const tampered = { ...att, skip_count: 0, verdict: 'pass', matrix_results: { 'unit-tests': 'failure' } };
        const tamperedResult = VerifyAttestationPayload(tampered, { expectedSha: SHA_A });
        assert.equal(tamperedResult.passed, false);
        assert.ok(tamperedResult.errors.some((e) => e.includes('digest verification failed')));
    });

    it('rejects non-zero unwaived skip_count and unauthorized waived gates', () => {
        const withSkips = CreateAttestation({
            sha: SHA_A,
            tree_hash: TREE_A,
            matrix_results: { 'integration-sqlserver': 'success' },
            skip_count: 3,
        });
        const skipResult = VerifyAttestationPayload(withSkips, { expectedSha: SHA_A });
        assert.equal(skipResult.passed, false);
        assert.ok(skipResult.errors.some((e) => e.includes('3 unwaived skipped')));

        const withWaiver = CreateAttestation({
            sha: SHA_A,
            tree_hash: TREE_A,
            matrix_results: { 'unit-tests': 'success', 'live-model': 'failure' },
            waived_checks: ['live-model'],
            skip_count: 0,
        });
        assert.equal(VerifyAttestationPayload(withWaiver, { expectedSha: SHA_A }).passed, false);
        assert.equal(
            VerifyAttestationPayload(withWaiver, { expectedSha: SHA_A, allowedWaivedGates: ['live-model'] }).passed,
            true
        );
    });

    it('evaluates GitHub Check Runs strictly: rejects skipped/neutral/missing and prefers latest re-run', () => {
        const runs = [
            { id: 10, name: 'Release Gate / aggregate-verdict', status: 'completed', conclusion: 'failure' },
            { id: 20, name: 'Release Gate / aggregate-verdict', status: 'completed', conclusion: 'success' },
            { id: 30, name: 'Check migrations', status: 'completed', conclusion: 'skipped' },
        ];

        const ok = EvaluateCheckRuns(runs, ['Release Gate / aggregate-verdict']);
        assert.equal(ok.passed, true);
        assert.deepEqual(ok.passedChecks, ['Release Gate / aggregate-verdict']);

        const bad = EvaluateCheckRuns(runs, [
            'Release Gate / aggregate-verdict',
            'Check migrations',
            'Never Ran Gate',
        ]);
        assert.equal(bad.passed, false);
        assert.deepEqual(bad.missing, ['Never Ran Gate']);
        assert.equal(bad.failed.length, 1);
        assert.equal(bad.failed[0].name, 'Check migrations');
        assert.equal(bad.failed[0].conclusion, 'skipped');
    });

    it('enforces waiver issue, single vs dual approval for core gates, and renders audit markdown', () => {
        const none = EvaluateEmergencyWaiver({});
        assert.equal(none.active, false);
        assert.equal(none.valid, true);

        const singleNonCore = EvaluateEmergencyWaiver({
            waiverIssue: '#7500',
            waivedGates: ['live-model', 'regression-ux'],
            approver: 'cadam11',
            dualApproval: false,
        });
        assert.equal(singleNonCore.active, true);
        assert.equal(singleNonCore.valid, true);
        assert.equal(singleNonCore.requiresDualApproval, false);

        const coreWithoutDual = EvaluateEmergencyWaiver({
            waiverIssue: '#7501',
            waivedGates: ['integration-postgres'],
            approver: 'cadam11',
            dualApproval: false,
        });
        assert.equal(coreWithoutDual.valid, false);
        assert.ok(coreWithoutDual.errors.some((e) => e.includes('--dual-approval')));

        const coreWithDual = EvaluateEmergencyWaiver({
            waiverIssue: 'https://github.com/MemberJunction/MJ/issues/7501',
            waivedGates: ['integration-postgres'],
            approver: 'cadam11',
            dualApproval: true,
        });
        assert.equal(coreWithDual.valid, true);

        const md = RenderWaiverRecord({
            version: '6.3.1',
            sha: SHA_A,
            approver: 'cadam11',
            waiverIssue: '#7501',
            waivedGates: ['live-model'],
            dualApproval: false,
            timestamp: '2026-12-09T00:00:00.000Z',
        });
        assert.ok(md.includes('expires_next_patch'));
        assert.ok(md.includes('@cadam11'));
        assert.ok(md.includes(SHA_A));
    });

    it('parses CLI arguments cleanly', () => {
        const parsed = ParseCliArgs([
            '--sha', SHA_A,
            '--repo=MemberJunction/MJ',
            '--required-check', 'Release Gate Verdict',
            '--waiver-issue', '#123',
            '--waived-gates=live-model,regression-ux',
            '--waiver-approver', 'rkihm-BC',
            '--dual-approval',
        ]);
        assert.equal(parsed.sha, SHA_A);
        assert.equal(parsed.repo, 'MemberJunction/MJ');
        assert.deepEqual(parsed.requiredChecks, ['Release Gate Verdict']);
        assert.deepEqual(parsed.waivedGates, ['live-model', 'regression-ux']);
        assert.equal(parsed.dualApproval, true);
    });
});
