import { describe, it, expect } from 'vitest';
import {
    type DataFeatureSpec,
    FeaturePipelinePin,
    ValidateSpec,
} from '../index.js';

function makeBaseSpec(overrides?: Partial<DataFeatureSpec>): DataFeatureSpec {
    return {
        Name: 'Lead Risk Classifier',
        Description: 'Classifies account risk',
        PromptID: '11111111-1111-4111-8111-111111111111',
        Context: { Fields: ['Email', 'Notes'] },
        Outputs: [{ Name: 'Risk', Ref: '$.risk' }],
        Caching: { Cacheable: true, KeyFields: ['Email'] },
        ...overrides,
    };
}

describe('DataFeatureSpec PIIProtection validation & ComputeSpecHash', () => {
    it('accepts a valid PIIProtection spec configuration with zero errors', () => {
        const spec = makeBaseSpec({
            PIIProtection: {
                Profile: 'StructuredPII',
                EntityTypes: ['US_SSN', 'EMAIL_ADDRESS'],
                ScoreThreshold: 0.75,
                EnableStage2: false,
                AllowList: ['MemberJunction'],
                RehydrateOutputs: true,
            },
        });
        expect(ValidateSpec(spec)).toEqual([]);
    });

    it('rejects invalid Profile, out-of-range ScoreThreshold, and non-boolean RehydrateOutputs', () => {
        const spec = makeBaseSpec({
            PIIProtection: {
                Profile: 'NotARealProfile' as unknown as 'StructuredPII',
                ScoreThreshold: 1.5,
                EnableStage2: 'yes' as unknown as boolean,
                RehydrateOutputs: 'true' as unknown as boolean,
                EntityTypes: [''],
                AllowList: [123 as unknown as string],
            },
        });
        const issues = ValidateSpec(spec);
        const paths = issues.map((i) => i.Path);
        expect(paths).toContain('PIIProtection.Profile');
        expect(paths).toContain('PIIProtection.ScoreThreshold');
        expect(paths).toContain('PIIProtection.EnableStage2');
        expect(paths).toContain('PIIProtection.RehydrateOutputs');
        expect(paths).toContain('PIIProtection.EntityTypes');
        expect(paths).toContain('PIIProtection.AllowList');
    });

    it('rejects EnableStage2=false with profiles or entity types that require Stage-2 detection (F-6)', () => {
        for (const profile of ['HIPAA_SafeHarbor', 'EnterpriseNER', 'PCIDSS'] as const) {
            const issues = ValidateSpec(
                makeBaseSpec({
                    PIIProtection: { Profile: profile, EnableStage2: false },
                })
            );
            expect(issues.some((i) => i.Path === 'PIIProtection.EnableStage2')).toBe(true);
        }

        const semanticIssues = ValidateSpec(
            makeBaseSpec({
                PIIProtection: { Profile: 'StructuredPII', EntityTypes: ['PERSON', 'MRN'], EnableStage2: false },
            })
        );
        expect(semanticIssues.some((i) => i.Path === 'PIIProtection.EnableStage2')).toBe(true);

        // Omitting EnableStage2 on HIPAA_SafeHarbor / EnterpriseNER is valid (profile default applies)
        expect(
            ValidateSpec(makeBaseSpec({ PIIProtection: { Profile: 'HIPAA_SafeHarbor' } }))
        ).toEqual([]);
        expect(
            ValidateSpec(makeBaseSpec({ PIIProtection: { Profile: 'CredentialsOnly', EnableStage2: false } }))
        ).toEqual([]);
    });

    it('rejects unrecognized PIIProtection.EntityTypes and accepts case-variant built-ins and CUSTOM:* (F-5)', () => {
        const badIssues = ValidateSpec(
            makeBaseSpec({
                PIIProtection: {
                    Profile: 'StructuredPII',
                    EntityTypes: ['SSN', 'EMAIL', 'CUSTOM:'] as unknown as DataFeatureSpec['PIIProtection'] extends { EntityTypes?: infer E } ? E : never,
                },
            })
        );
        expect(badIssues.some((i) => i.Path === 'PIIProtection.EntityTypes')).toBe(true);
        expect(badIssues[0].Message).toContain('SSN');
        expect(badIssues[0].Message).toContain('EMAIL');

        const lowerValid = ValidateSpec(
            makeBaseSpec({
                PIIProtection: {
                    Profile: 'StructuredPII',
                    EntityTypes: ['us_ssn', 'email_address'] as unknown as NonNullable<DataFeatureSpec['PIIProtection']>['EntityTypes'],
                    EnableStage2: false,
                },
            })
        );
        expect(lowerValid).toEqual([]);

        const customValid = ValidateSpec(
            makeBaseSpec({
                PIIProtection: {
                    Profile: 'StructuredPII',
                    EntityTypes: ['CUSTOM:EMPLOYEE_ID'],
                },
            })
        );
        expect(customValid).toEqual([]);

        // Lowercase semantic entity type with EnableStage2: false must still be caught!
        const lowerSemanticIssues = ValidateSpec(
            makeBaseSpec({
                PIIProtection: {
                    Profile: 'StructuredPII',
                    EntityTypes: ['person'] as unknown as NonNullable<DataFeatureSpec['PIIProtection']>['EntityTypes'],
                    EnableStage2: false,
                },
            })
        );
        expect(lowerSemanticIssues.some((i) => i.Path === 'PIIProtection.EnableStage2')).toBe(true);
    });

    it('preserves 100% identical SpecHash when PIIProtection and RedactionModeID are absent, and changes when set', async () => {
        const base = makeBaseSpec();
        const hashLegacy3Arg = await FeaturePipelinePin.ComputeSpecHash(base, null, null);
        const hashNull4Arg = await FeaturePipelinePin.ComputeSpecHash(base, null, null, null);
        const hashUndef4Arg = await FeaturePipelinePin.ComputeSpecHash(base, null, null, undefined);
        expect(hashNull4Arg).toBe(hashLegacy3Arg);
        expect(hashUndef4Arg).toBe(hashLegacy3Arg);

        const modeUpper = 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5';
        const modeLower = modeUpper.toLowerCase();
        const hashWithModeUpper = await FeaturePipelinePin.ComputeSpecHash(base, null, null, modeUpper);
        const hashWithModeLower = await FeaturePipelinePin.ComputeSpecHash(base, null, null, modeLower);
        expect(hashWithModeUpper).not.toBe(hashLegacy3Arg);
        // UUID normalization ensures SQL Server uppercase and PostgreSQL lowercase hash identically
        expect(hashWithModeUpper).toBe(hashWithModeLower);

        const hashWithProfile = await FeaturePipelinePin.ComputeSpecHash(
            makeBaseSpec({ PIIProtection: { Profile: 'HIPAA_SafeHarbor', RehydrateOutputs: true } }),
            null,
            null,
            modeUpper
        );
        expect(hashWithProfile).not.toBe(hashWithModeUpper);
    });
});
