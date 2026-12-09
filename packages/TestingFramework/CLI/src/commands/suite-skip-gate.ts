/**
 * @fileoverview Applies the integration skip gate to a finished suite run.
 * @module @memberjunction/testing-cli
 */
import { NormalizeUUID } from '@memberjunction/global';
import { EvaluateSkipGate, ExpectedCheckIds } from '@memberjunction/testing-integration';
import type { ExpectedChecksByTest, SkipGateOptions, SkipGateReport } from '@memberjunction/testing-integration';
import type { TestSuiteRunResult } from '@memberjunction/testing-engine';

/** The fields of a Test the gate reads. */
export interface SkipGateTest {
    ID: string;
    Configuration: string | null;
}

/**
 * Determine whether strict skip-gate mode is armed via CLI flag (`--strict-skip-gate`)
 * or environment variable (`MJ_STRICT_SKIP_GATE=1` / `MJ_STRICT_SKIP_GATE=true`).
 */
export function IsStrictSkipGateEnabled(
    flagValue?: boolean,
    env: Record<string, string | undefined> = process.env
): boolean {
    if (flagValue === true) {
        return true;
    }
    const raw = (env.MJ_STRICT_SKIP_GATE ?? '').trim().toLowerCase();
    return raw === '1' || raw === 'true';
}

/**
 * Judge a suite run's integration skips. Each test's expected check Ids come from the bundles its
 * Configuration selects, so a registered check that never reported is caught as well.
 *
 * @param result the suite result from `TestEngine.RunSuite`
 * @param tests the engine's loaded Tests, used to read each result's Configuration
 * @param options optional strictness controls (e.g. `{ Strict: true }` fails even on allowlisted skips)
 */
export function EvaluateSuiteSkipGate(
    result: TestSuiteRunResult,
    tests: readonly SkipGateTest[],
    options: SkipGateOptions = {}
): SkipGateReport {
    const configByTestId = new Map(tests.map(t => [NormalizeUUID(t.ID), t.Configuration] as const));
    const expected: ExpectedChecksByTest = new Map(
        result.testResults.map(r => [r.testId, ExpectedCheckIds(configByTestId.get(NormalizeUUID(r.testId)))] as const)
    );
    return EvaluateSkipGate(result.testResults, expected, options);
}
