import { describe, expect, it } from 'vitest';
import {
    BuildCustomZipArchive,
    BuildMjdiagArchive,
    type DiagnosticBundleData,
} from '@memberjunction/diagnostics';
import {
    AdaptMjdiagArchive,
    AdaptMjdiagBundleData,
} from '../eval-architect/mjdiag-bundle-adapter';

function sampleBundleData(): DiagnosticBundleData {
    return {
        environment: { mjVersion: '6.3.0-edge.6', databasePlatform: 'sqlserver' },
        repro: {
            route: '/testing/runs/run-1',
            userComment: 'Contact alice@example.com failed with api_key=sk-live-secret1234567890abcdef',
            breadcrumbs: [
                {
                    timestamp: '2026-12-22T10:00:00.000Z',
                    type: 'error',
                    target: 'button.run-suite',
                    detail: 'SSN 123-45-6789 leaked in form error',
                },
            ],
        },
        clientLogs: [
            {
                timestamp: '2026-12-22T10:00:01.000Z',
                severity: 'error',
                source: 'client',
                message: 'Failed saving for bob@example.org',
            },
        ],
        clientWaterfall: [],
        clientTelemetry: [],
        serverTraces: [
            {
                traceId: 'trace-err-1',
                spanId: 'span-1',
                name: 'AgentRunner.RunAgent',
                layer: 'agent',
                startTimeUnixMs: 1734861600000,
                durationMs: 420,
                status: 'error',
                errorMessage: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U failed',
                attributes: { authorization: 'Bearer secret-header-token-value' },
            },
        ],
        serverSql: [
            {
                timestamp: '2026-12-22T10:00:02.000Z',
                traceId: 'trace-err-1',
                sql: "SELECT * FROM Users WHERE Email = 'carol@example.com'",
                durationMs: 1500,
                parameterTypes: [],
            },
        ],
        serverLogs: [],
        findings: [
            {
                id: 'finding-1',
                severity: 'critical',
                category: 'failed_entity_save',
                title: 'Entity save failure for alice@example.com',
                summary: 'Save aborted due to token=ghp_1234567890abcdefghij1234567890abcd',
                evidence: { apiKey: 'sk-proj-supersecretkeyvalue1234567890' },
                recommendation: 'Add regression guard covering validation path.',
                relatedTraceIds: ['trace-err-1'],
            },
        ],
        contrib: {
            custom: {
                secretNote: 'dave@example.net',
            },
        },
    };
}

describe('mjdiag-bundle-adapter', () => {
    it('round-trips a valid .mjdiag archive and scrubs all PII/secrets with VerifiedClean=true', async () => {
        const archive = await BuildMjdiagArchive(sampleBundleData(), {
            bundleId: 'bundle-a-s4-1',
            captureReason: 'EvalArchitectTest',
            scrubberProfile: 'Standard',
        });

        const result = await AdaptMjdiagArchive(archive);
        expect(result.Success).toBe(true);
        if (!result.Success) return;

        expect(result.Bundle.BundleId).toBe('bundle-a-s4-1');
        expect(result.Bundle.BundleDigestSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(result.Bundle.RedactionProof.VerifiedClean).toBe(true);
        expect(result.Bundle.RedactionProof.RedactedCount).toBeGreaterThan(0);

        const serialized = JSON.stringify(result.Bundle);
        expect(serialized).not.toContain('alice@example.com');
        expect(serialized).not.toContain('bob@example.org');
        expect(serialized).not.toContain('carol@example.com');
        expect(serialized).not.toContain('dave@example.net');
        expect(serialized).not.toContain('123-45-6789');
        expect(serialized).not.toContain('sk-live-secret1234567890abcdef');
        expect(serialized).not.toContain('sk-proj-supersecretkeyvalue1234567890');
        expect(serialized).not.toContain('secret-header-token-value');
    });

    it('fails closed on empty, malformed, oversized, zip-bomb, and path-traversal archives', async () => {
        const emptyRes = await AdaptMjdiagArchive(new Uint8Array(0));
        expect(emptyRes.Success).toBe(false);
        if (!emptyRes.Success) expect(emptyRes.ErrorCode).toBe('INVALID_ARCHIVE');

        const garbageRes = await AdaptMjdiagArchive(new TextEncoder().encode('not-a-zip-file'));
        expect(garbageRes.Success).toBe(false);
        if (!garbageRes.Success) expect(garbageRes.ErrorCode).toBe('INVALID_ARCHIVE');

        const oversizedRes = await AdaptMjdiagArchive(new Uint8Array(128), {
            ArchiveLimits: { maxCompressedBytes: 64 },
        });
        expect(oversizedRes.Success).toBe(false);
        if (!oversizedRes.Success) expect(oversizedRes.ErrorCode).toBe('OVERSIZED_BUNDLE');

        const traversalZip = await BuildCustomZipArchive([
            { name: '../evil.json', data: '{"pwn":true}' },
        ]);
        const traversalRes = await AdaptMjdiagArchive(traversalZip);
        expect(traversalRes.Success).toBe(false);
        if (!traversalRes.Success) expect(traversalRes.ErrorCode).toBe('UNSAFE_ENTRY');

        const bombData = sampleBundleData();
        bombData.clientLogs = Array.from({ length: 400 }, (_, i) => ({
            timestamp: '2026-12-22T10:00:00.000Z',
            severity: 'error',
            source: 'client',
            message: 'A'.repeat(256) + i,
        }));
        const bombZip = await BuildMjdiagArchive(bombData, { bundleId: 'bomb-bundle' });
        const bombRes = await AdaptMjdiagArchive(bombZip, {
            ArchiveLimits: { maxCompressionRatio: 2 },
        });
        expect(bombRes.Success).toBe(false);
        if (!bombRes.Success) expect(bombRes.ErrorCode).toBe('ZIP_BOMB');
    });

    it('rejects untrusted prototype-pollution keys and excessive JSON nesting depth', () => {
        const poisoned = JSON.parse(
            '{"environment":{"mjVersion":"6.3.0"},"repro":{"breadcrumbs":[]},"clientLogs":[],"clientWaterfall":[],"clientTelemetry":[],"serverTraces":[],"serverSql":[],"serverLogs":[],"findings":[{"id":"f1","severity":"warning","category":"slow_sql","title":"t","summary":"s","recommendation":"r","evidence":{"__proto__":{"polluted":true}}}]}'
        ) as DiagnosticBundleData;

        const protoRes = AdaptMjdiagBundleData(poisoned);
        expect(protoRes.Success).toBe(false);
        if (!protoRes.Success) expect(protoRes.ErrorCode).toBe('UNTRUSTED_PAYLOAD');

        const deep = sampleBundleData();
        let nested: Record<string, unknown> = { leaf: 'x' };
        for (let i = 0; i < 30; i++) {
            nested = { next: nested };
        }
        deep.findings[0].evidence = nested;
        const depthRes = AdaptMjdiagBundleData(deep, undefined, { MaxJsonDepth: 10 });
        expect(depthRes.Success).toBe(false);
        if (!depthRes.Success) expect(depthRes.ErrorCode).toBe('UNTRUSTED_PAYLOAD');
    });

    it('PR-7 & PR-12: returns SCHEMA_INVALID instead of throwing on null/primitive elements or invalid enums', () => {
        const withNullFinding = {
            ...sampleBundleData(),
            findings: [null],
        } as unknown as DiagnosticBundleData;
        const findingRes = AdaptMjdiagBundleData(withNullFinding);
        expect(findingRes.Success).toBe(false);
        if (!findingRes.Success) expect(findingRes.ErrorCode).toBe('SCHEMA_INVALID');

        const withNullTrace = {
            ...sampleBundleData(),
            serverTraces: [null],
        } as unknown as DiagnosticBundleData;
        const traceRes = AdaptMjdiagBundleData(withNullTrace);
        expect(traceRes.Success).toBe(false);
        if (!traceRes.Success) expect(traceRes.ErrorCode).toBe('SCHEMA_INVALID');

        const withNullBreadcrumb = {
            ...sampleBundleData(),
            repro: { breadcrumbs: [null] },
        } as unknown as DiagnosticBundleData;
        const bcRes = AdaptMjdiagBundleData(withNullBreadcrumb);
        expect(bcRes.Success).toBe(false);
        if (!bcRes.Success) expect(bcRes.ErrorCode).toBe('SCHEMA_INVALID');

        const withPrimitiveLog = {
            ...sampleBundleData(),
            clientLogs: ['not-an-object'],
        } as unknown as DiagnosticBundleData;
        const logRes = AdaptMjdiagBundleData(withPrimitiveLog);
        expect(logRes.Success).toBe(false);
        if (!logRes.Success) expect(logRes.ErrorCode).toBe('SCHEMA_INVALID');

        const withEmailInEnums = sampleBundleData();
        withEmailInEnums.findings[0] = {
            ...withEmailInEnums.findings[0],
            severity: 'alice@example.com' as 'critical',
            category: 'bob@example.org' as 'failed_entity_save',
        };
        const enumRes = AdaptMjdiagBundleData(withEmailInEnums);
        expect(enumRes.Success).toBe(false);
        if (!enumRes.Success) expect(enumRes.ErrorCode).toBe('SCHEMA_INVALID');
    });
});
