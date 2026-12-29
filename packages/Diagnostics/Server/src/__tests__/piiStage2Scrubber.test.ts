import { describe, it, expect, vi } from 'vitest';
import type { DiagnosticBundleData } from '@memberjunction/diagnostics';
import { type IPIIDecisionModel, type PIISpan, PIIStage2FailedClosedError } from '@memberjunction/pii-protection';
import { ScrubDiagnosticBundleStage2 } from '../piiStage2Scrubber.js';

function makeBundle(): DiagnosticBundleData {
    return {
        environment: {
            mjVersion: '6.3.0',
            gitCommit: 'abc1234',
            nodeVersion: 'v24.10.0',
            osPlatform: 'darwin',
            osRelease: '24.1.0',
            osArch: 'arm64',
            databasePlatform: 'sqlserver',
            databaseVersion: '16.0.1000',
            timezone: 'America/Chicago',
        },
        repro: {
            userComment: 'Patient Jane Doe reported error with email alice@example.org and key sk-proj-1234567890abcdefghijklmnop',
            breadcrumbs: [],
        },
        clientLogs: [
            {
                timestamp: '2026-12-25T12:00:00.000Z',
                severity: 'error',
                source: 'client',
                message: 'Save failed for Jane Doe SSN 123-45-6789',
            },
        ],
        clientWaterfall: [],
        clientTelemetry: [],
        serverTraces: [],
        serverSql: [],
        serverLogs: [],
        findings: [],
    };
}

describe('ScrubDiagnosticBundleStage2', () => {
    it('runs Stage-1 credential scrubbing plus async Stage-2 semantic NER with injectable IPIIDecisionModel', async () => {
        const extractSpans = vi.fn(async (req: { Texts: readonly string[] }): Promise<PIISpan[][]> =>
            req.Texts.map((text) => {
                const idx = text.indexOf('Jane Doe');
                if (idx < 0) return [];
                return [
                    {
                        Start: idx,
                        End: idx + 'Jane Doe'.length,
                        EntityType: 'PERSON',
                        Score: 0.94,
                        Priority: 60,
                    },
                ];
            })
        );

        const fakeModel: IPIIDecisionModel = {
            Name: 'FakeStage2NER',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            ExtractSpans: extractSpans,
        };

        const result = await ScrubDiagnosticBundleStage2(makeBundle(), {
            DecisionModel: fakeModel,
            Profile: 'EnterpriseNER',
            EnableStage2: 'Always',
        });

        expect(result.Stage2Used).toBe(true);
        expect(result.Stage2Degraded).toBe(false);
        expect(result.CredentialsScrubbedCount).toBe(1);
        expect(result.PIIRedactionCount).toBeGreaterThanOrEqual(4); // 2x Jane Doe + email + SSN
        expect(result.Data.repro.userComment).not.toContain('Jane Doe');
        expect(result.Data.repro.userComment).not.toContain('alice@example.org');
        expect(result.Data.repro.userComment).not.toContain('sk-proj-1234567890abcdefghijklmnop');
        expect(result.Data.clientLogs[0].message).not.toContain('Jane Doe');
        expect(result.Data.clientLogs[0].message).not.toContain('123-45-6789');
        expect(result.Data.clientLogs[0].message).toContain('[REDACTED_PERSON]');
        expect(result.Data.clientLogs[0].message).toContain('[REDACTED_US_SSN]');
        expect(result.Data.environment.mjVersion).toBe('6.3.0');
        // Single batched Stage-2 call across the entire bundle
        expect(extractSpans).toHaveBeenCalledTimes(1);
    });

    it('preserves HIPAA_SafeHarbor fail-closed defaults when no DecisionModel is provided (F-4)', async () => {
        const phiBundle = makeBundle();
        phiBundle.repro.userComment = 'Patient Jane Doe diagnosed with diabetes, MRN 4471882';
        phiBundle.clientLogs = [];

        await expect(
            ScrubDiagnosticBundleStage2(phiBundle, { Profile: 'HIPAA_SafeHarbor' })
        ).rejects.toBeInstanceOf(PIIStage2FailedClosedError);
    });

    it('preserves HIPAA_SafeHarbor fail-closed defaults when DecisionModel fails with 503 (F-4)', async () => {
        const phiBundle = makeBundle();
        phiBundle.repro.userComment = 'Patient Jane Doe diagnosed with diabetes, MRN 4471882';
        phiBundle.clientLogs = [];

        const failingModel: IPIIDecisionModel = {
            Name: 'FailingStage2Model',
            SupportsCandidateVerification: true,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            VerifyCandidates: async () => {
                throw new Error('HTTP 503 Service Unavailable');
            },
            ExtractSpans: async () => {
                throw new Error('HTTP 503 Service Unavailable');
            },
        };

        await expect(
            ScrubDiagnosticBundleStage2(phiBundle, {
                Profile: 'HIPAA_SafeHarbor',
                DecisionModel: failingModel,
            })
        ).rejects.toBeInstanceOf(PIIStage2FailedClosedError);
    });

    it('rejects EnableStage2=Off for profiles requiring Stage-2 semantic or fail-closed detection (F-4)', async () => {
        const bundle = makeBundle();

        await expect(
            ScrubDiagnosticBundleStage2(bundle, { Profile: 'HIPAA_SafeHarbor', EnableStage2: 'Off' })
        ).rejects.toThrow(/EnableStage2 cannot be 'Off'/);

        await expect(
            ScrubDiagnosticBundleStage2(bundle, { Profile: 'PCIDSS', EnableStage2: 'Off' })
        ).rejects.toThrow(/EnableStage2 cannot be 'Off'/);

        await expect(
            ScrubDiagnosticBundleStage2(bundle, { Profile: 'EnterpriseNER', EnableStage2: 'Off' })
        ).rejects.toThrow(/EnableStage2 cannot be 'Off'/);

        // StructuredPII allows explicit EnableStage2='Off' cleanly
        const res = await ScrubDiagnosticBundleStage2(bundle, { Profile: 'StructuredPII', EnableStage2: 'Off' });
        expect(res.Stage2Used).toBe(false);
        expect(res.Stage2Degraded).toBe(false);
        expect(res.Data.clientLogs[0].message).toContain('[REDACTED_US_SSN]');
    });
});
