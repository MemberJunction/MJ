import { describe, it, expect } from 'vitest';
import { parseArgs } from '../security/live-security-verification.mjs';

describe('live-security-verification CLI argument parser', () => {
    it('defaults to strict public HTTPS mode (allowLocalTarget=false) and excludes demo schemas', () => {
        const parsed = parseArgs(['--api-url', 'https://staging-api.example.com/']);
        expect(parsed.apiUrl).toBe('https://staging-api.example.com');
        expect(parsed.allowLocalTarget).toBe(false);
        expect(parsed.profile).toBe('mj-core');
        expect(parsed.severityGate).toBe('High');
        expect(parsed.excludedSchemas).toEqual(['more_cheese', 'more-cheese', 'morecheese']);
    });

    it('parses --allow-local-target, --profile full-bizapps, --exclude-schemas, --categories, and --load-module', () => {
        const parsed = parseArgs([
            '--api-url', 'http://127.0.0.1:4091/',
            '--allow-local-target',
            '--profile', 'full-bizapps',
            '--categories', 'http-surface,rls-fls,bizapps-estate',
            '--exclude-schemas', 'more_cheese,sandbox_demo',
            '--severity-gate', 'Critical',
            '--db-engine', 'postgresql-16',
            '--target-label', 'Local BizApps Stack',
            '--load-module', './custom-probe.mjs',
        ]);
        expect(parsed.apiUrl).toBe('http://127.0.0.1:4091');
        expect(parsed.allowLocalTarget).toBe(true);
        expect(parsed.profile).toBe('full-bizapps');
        expect(parsed.categories).toEqual(['http-surface', 'rls-fls', 'bizapps-estate']);
        expect(parsed.excludedSchemas).toEqual(['more_cheese', 'sandbox_demo']);
        expect(parsed.severityGate).toBe('Critical');
        expect(parsed.databaseEngine).toBe('postgresql-16');
        expect(parsed.targetLabel).toBe('Local BizApps Stack');
        expect(parsed.loadModules).toEqual(['./custom-probe.mjs']);
    });

    it('rejects non-numeric or non-positive --timeout-ms values', () => {
        expect(() => parseArgs(['--api-url', 'https://staging.example.com', '--timeout-ms', 'abc'])).toThrow(/timeout-ms/i);
        expect(() => parseArgs(['--api-url', 'https://staging.example.com', '--timeout-ms', '0'])).toThrow(/timeout-ms/i);
    });

    it('parses --require-isolated-sandbox flag', () => {
        const parsed = parseArgs([
            '--api-url', 'http://mjapi:4000',
            '--allow-local-target',
            '--require-isolated-sandbox',
        ]);
        expect(parsed.allowLocalTarget).toBe(true);
        expect(parsed.requireIsolatedSandbox).toBe(true);
    });
});
