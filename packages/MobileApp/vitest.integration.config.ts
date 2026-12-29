import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

/**
 * Vitest config for the mobile app's LIVE integration suite.
 *
 * Unlike the unit config (vitest.config.ts), these tests do NOT mock
 * @memberjunction/core — they exercise the real data/service layer against a
 * live MJAPI (default GraphQL at http://localhost:4000/graphql, override with
 * `EXPO_PUBLIC_MJ_GRAPHQL_URL`). The suite is gated on `MJ_TEST_JWT`:
 * - Unset (default): skips cleanly so runs without a backend stay green.
 * - Unset + `MJ_TEST_REQUIRE_LIVE=1`: `globalSetup` fails fast with diagnostics.
 * - Set + MJAPI unreachable: `globalSetup` fails fast (<=5s) instead of hanging.
 *
 * We reuse the unit suite's `react-native` -> stub alias so any service module
 * that transitively imports react-native still loads under Node.
 */
const srcDir = fileURLToPath(new URL('./src', import.meta.url).href);

export default defineConfig({
    resolve: {
        alias: {
            // Mirror tsconfig `paths`: "@/*" -> "./src/*"
            '@': srcDir,
            // The real react-native entry is Flow-typed JS Vite can't parse and is a
            // native module. Alias it to the same lightweight stub the unit suite uses.
            'react-native': fileURLToPath(new URL('./src/__tests__/rn-stub.ts', import.meta.url).href),
        },
    },
    esbuild: { jsx: 'automatic' },
    test: {
        name: '@memberjunction/mobile-app (integration)',
        environment: 'node',
        globals: true,
        // `.itest.ts` (not `.test.ts`) so the unit config's `**/*.test.ts`
        // include never collects these live tests.
        include: ['src/__tests__/integration/**/*.itest.ts'],
        // Preflight validates MJ_TEST_JWT / MJ_TEST_REQUIRE_LIVE and fails fast
        // when MJAPI is absent or unhealthy.
        globalSetup: ['./src/__tests__/integration/global-setup.ts'],
        // Live agent runs can take a while; give the suite generous headroom.
        // Individual fast tests still finish quickly; only the opt-in agent-send
        // test approaches this ceiling.
        testTimeout: 120_000,
        hookTimeout: 60_000,
        // Live provider setup mutates process-global singletons (the GraphQL
        // provider, Metadata). Run integration files serially to avoid cross-file
        // interference.
        fileParallelism: false,
    },
});
