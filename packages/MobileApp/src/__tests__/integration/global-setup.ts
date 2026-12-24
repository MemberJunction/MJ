import { RunLivePreflight } from './preflight';

/**
 * Vitest `globalSetup` for `vitest.integration.config.ts`.
 *
 * Ensures missing MJAPI endpoints (or missing `MJ_TEST_JWT` when
 * `MJ_TEST_REQUIRE_LIVE=1`) fail fast with actionable diagnostics before
 * any `*.itest.ts` file boots or hits per-suite hook timeouts.
 */
export default async function setup(): Promise<void> {
    const result = await RunLivePreflight(process.env);
    if (result.Status === 'skipped' && result.Reason) {
        console.info(`[mobile-integration] ${result.Reason}`);
    } else if (result.Status === 'ready') {
        console.info(`[mobile-integration] MJAPI reachable at ${result.GraphqlUrl}; running live suites.`);
    }
}
