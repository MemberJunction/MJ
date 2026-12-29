import { describe, expect, it } from 'vitest';
import {
    AnchorVerbatimSpans, PIIPolicyConfigurationError, PIIProtectionEngine, PIIScrubPolicy,
    STAGE2_SEMANTIC_ENTITY_TYPES, type IPIIDecisionModel, type PIIEntityType,
} from '../index.js';

const semanticTypes: readonly PIIEntityType[] = [...STAGE2_SEMANTIC_ENTITY_TYPES, 'CUSTOM:employee'];
const model: IPIIDecisionModel = {
    Name: 'Test model', TrustTier: 'Local', SupportsCandidateVerification: false, SupportsSpanExtraction: true,
    ExtractSpans: async ({ Texts }) => Texts.map(text => AnchorVerbatimSpans(text, [
        { EntityType: 'PERSON', Value: 'Ada Lovelace', Score: 1 }, // Certain match in this fixture.
    ])),
};

describe('PIIScrubPolicy', () => {
    it.each(semanticTypes)('requires a Stage-2 extractor for %s', type => {
        expect(() => new PIIScrubPolicy({ EntityTypes: ['EMAIL_ADDRESS', type] })).toThrow(PIIPolicyConfigurationError);
    });

    it('checks the injected engine default even when the caller omits Profile', () => {
        const engine = new PIIProtectionEngine({ DefaultProfile: 'PCIDSS' });
        expect(() => new PIIScrubPolicy({ Engine: engine })).toThrow(PIIPolicyConfigurationError);
    });

    it('rejects a verification-only model or an extractor with no implementation', () => {
        for (const stage2Model of [
            { ...model, SupportsSpanExtraction: false, SupportsCandidateVerification: true },
            { ...model, ExtractSpans: undefined },
        ]) {
            expect(() => new PIIScrubPolicy({ Profile: 'EnterpriseNER', Stage2Model: stage2Model }))
                .toThrow(PIIPolicyConfigurationError);
        }
    });

    it('honors an explicit deterministic list replacing a semantic profile', async () => {
        const policy = new PIIScrubPolicy({ Profile: 'EnterpriseNER', EntityTypes: ['EMAIL_ADDRESS'] });
        expect(await policy.Scrub('ada@example.org')).toBe('[REDACTED_EMAIL_ADDRESS]');
    });

    it('enables extraction for semantic types overriding a profile that normally disables Stage 2', async () => {
        const policy = new PIIScrubPolicy({ Profile: 'CredentialsOnly', EntityTypes: ['PERSON'], Stage2Model: model });
        expect(await policy.Scrub('Ada Lovelace')).toBe('[REDACTED_PERSON]');
    });

    it('withholds data and detector details when a model fails on a fallback profile', async () => {
        const broken = { ...model, ExtractSpans: async () => { throw new Error('Ada Lovelace'); } };
        const policy = new PIIScrubPolicy({ Profile: 'EnterpriseNER', Stage2Model: broken });
        await expect(policy.Scrub('Ada Lovelace')).rejects.toMatchObject({
            Code: 'STAGE2_FAILED_CLOSED', message: expect.not.stringContaining('Ada Lovelace'), CauseError: undefined,
        });
    });
});
