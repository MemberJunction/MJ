import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExtractionRawValue } from '../../../graph/ModelExtractionOutputValidator.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..', '..', '..');
const LIVE_EXTRACTION_TEST_METADATA =
    'metadata-optional/integration-test/tests/integration/.IT202-canon-wave1b-extraction-live.json';
const REPLAY_EXTRACTION_TEST_METADATA =
    'metadata-optional/integration-test/tests/integration/.IT203-canon-wave1b-extraction-replay.json';
const SUITE_METADATA = 'metadata-optional/integration-test/test-suites/.integration-suite.json';

interface MetadataEntry {
    readonly fields: Readonly<Record<string, ExtractionRawValue>>;
    readonly relatedEntities?: Readonly<Record<string, ReadonlyArray<MetadataEntry>>>;
    readonly primaryKey: { readonly ID: string };
}

function assertWeeklyLiveTierOptIn(env: Readonly<Record<string, string | undefined>>): void {
    if (env['RUN_AGENT_TESTS'] !== '1' || env['MJ_INTEGRATION_TEST'] !== '1') {
        throw new Error(
            'D35 guard: live extraction tests execute exclusively in the D35 weekly live tier with RUN_AGENT_TESTS=1 and MJ_INTEGRATION_TEST=1.',
        );
    }
}

function readSingleMetadataEntry(repoRelativePath: string): MetadataEntry {
    const raw = JSON.parse(readFileSync(resolve(REPO_ROOT, repoRelativePath), 'utf8')) as
        | MetadataEntry
        | MetadataEntry[];
    const entries = Array.isArray(raw) ? raw : [raw];
    expect(entries).toHaveLength(1);
    return entries[0];
}

describe('Model Tier Live Extraction D35 Isolation (AC-1B2-5)', () => {
    it('blocks live extraction outside the D35 weekly live tier without silently passing quality', () => {
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: undefined, MJ_INTEGRATION_TEST: undefined })).toThrow(
            'D35 guard',
        );
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: '0', MJ_INTEGRATION_TEST: '1' })).toThrow('D35 guard');
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: '1', MJ_INTEGRATION_TEST: '0' })).toThrow('D35 guard');
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: '1', MJ_INTEGRATION_TEST: '1' })).not.toThrow();
    });

    it('places IT202 strictly in the D35 Live Model suite (tier live-model) and IT203 strictly in Deterministic', () => {
        const it202 = readSingleMetadataEntry(LIVE_EXTRACTION_TEST_METADATA);
        const it203 = readSingleMetadataEntry(REPLAY_EXTRACTION_TEST_METADATA);

        expect(String(it202.fields['Name'])).toContain('IT202');
        expect(String(it203.fields['Name'])).toContain('IT203');

        const it202Config = it202.fields['Configuration'] as Readonly<Record<string, ExtractionRawValue>>;
        const it203Config = it203.fields['Configuration'] as Readonly<Record<string, ExtractionRawValue>>;
        expect(it202Config['tier']).toBe('live-model');
        expect(it203Config['tier']).toBe('deterministic');

        const suites = JSON.parse(readFileSync(resolve(REPO_ROOT, SUITE_METADATA), 'utf8')) as MetadataEntry[];
        const deterministicSuite = suites.find((s) => s.fields['Name'] === 'Integration Tests — Deterministic');
        const liveSuite = suites.find((s) => s.fields['Name'] === 'Integration Tests — Live Model');
        expect(deterministicSuite).toBeDefined();
        expect(liveSuite).toBeDefined();

        const it202Ref = `@lookup:MJ: Tests.Name=${String(it202.fields['Name'])}`;
        const it203Ref = `@lookup:MJ: Tests.Name=${String(it203.fields['Name'])}`;
        const detLinks = deterministicSuite?.relatedEntities?.['MJ: Test Suite Tests'] ?? [];
        const liveLinks = liveSuite?.relatedEntities?.['MJ: Test Suite Tests'] ?? [];

        expect(detLinks.some((link) => link.fields['TestID'] === it202Ref)).toBe(false);
        expect(liveLinks.some((link) => link.fields['TestID'] === it202Ref)).toBe(true);
        expect(detLinks.some((link) => link.fields['TestID'] === it203Ref)).toBe(true);
        expect(liveLinks.some((link) => link.fields['TestID'] === it203Ref)).toBe(false);
    });
});
