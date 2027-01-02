import { describe, expect, it } from 'vitest';
import type {
    MJAIAgentEntity,
    MJAIConfigurationEntity,
    MJAIModelEntity,
    MJAIModelVendorEntity,
    MJAIPrivacyRequirementEntity,
    MJAIPromptEntity,
    MJAIVendorAgreementCredentialEntity,
    MJAIVendorAgreementEntity,
    MJAIVendorAgreementTermEntity,
    MJAIVendorEntity,
} from '@memberjunction/core-entities';
import {
    AIPrivacyPolicyEvaluator,
    PrivacyCatalogView,
} from '@memberjunction/ai-engine-base';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    AI_APP_GROUPS,
    BuildGovernanceAgentContext,
    BuildGovernanceOverviewSummary,
    BuildIncompleteSimulationReport,
    BuildPolicySimulationReport,
    BuildRemediationHints,
    ComputeVendorGovernanceHealthList,
    CountPrivacyRequirementUsage,
    EvaluateAgreementRenewal,
    EvaluateModelEndpointsPosture,
    EvaluateTermFreshness,
    FindDefaultZdrRequirement,
    IsTermEffectiveAt,
    MapPromptRunsToAuditRows,
    ParseAgreementConfiguration,
    ParseOptionalNonNegativeInteger,
    ParseOptionalPositiveInteger,
    ParsePrivacyEvaluationSnapshot,
    SIMULATOR_CLASSIFICATION_PRESETS,
    TermHasUnknownPrivacyFields,
} from '../ai-governance-core';

const NOW = new Date('2027-06-15T12:00:00.000Z');
const VENDOR_ACME_ID = '11111111-1111-4111-8111-111111111101';
const VENDOR_DEV_ID = '11111111-1111-4111-8111-111111111102';
const MODEL_TITAN_ID = '22222222-2222-4222-8222-222222222201';
const MV_INF_ID = '33333333-3333-4333-8333-333333333301';
const MV_DEV_ID = '33333333-3333-4333-8333-333333333302';
const AG_STD_ID = '44444444-4444-4444-8444-444444444401';
const AG_CUSTOM_ID = '44444444-4444-4444-8444-444444444402';
const AG_DEV_ID = '44444444-4444-4444-8444-444444444403';
const TERM_STD_ID = '55555555-5555-4555-8555-555555555501';
const TERM_CUSTOM_ID = '55555555-5555-4555-8555-555555555502';
const TERM_DEV_ID = '55555555-5555-4555-8555-555555555503';
const CRED_ENT_ID = '66666666-6666-4666-8666-666666666601';
const REQ_ZDR_ID = '77777777-7777-4777-8777-777777777701';
const REQ_NOTRAIN_ID = '77777777-7777-4777-8777-777777777702';

function makeRequirement(overrides: Partial<MJAIPrivacyRequirementEntity>): MJAIPrivacyRequirementEntity {
    return {
        ID: REQ_ZDR_ID,
        Name: 'True ZDR',
        Description: 'Strict zero data retention',
        Status: 'Active',
        MaxRetentionDays: 0,
        MaxCacheStorage: 'Memory Only',
        AllowTraining: false,
        MaxHumanReview: 'Never',
        AllowContentRights: false,
        AllowPartnerHosted: false,
        AllowProxied: false,
        AllowVendorAddOnFeatures: false,
        RequireCredentialAgreement: false,
        MaxTermAgeDays: null,
        Configuration: JSON.stringify({ StaleTermWarningDays: 90, AuditTag: 'true-zdr' }),
        ConfigurationObject: { StaleTermWarningDays: 90, AuditTag: 'true-zdr' },
        ...overrides,
    } as unknown as MJAIPrivacyRequirementEntity;
}

function makeAgreement(overrides: Partial<MJAIVendorAgreementEntity>): MJAIVendorAgreementEntity {
    return {
        ID: AG_STD_ID,
        VendorID: VENDOR_ACME_ID,
        Name: 'Acme Standard Terms',
        AgreementType: 'Standard',
        Status: 'Active',
        EffectiveFrom: new Date('2027-01-01T00:00:00.000Z'),
        EffectiveTo: null,
        Configuration: JSON.stringify({ ContractReference: 'STD-2027', RenewalReminderDays: 30 }),
        ConfigurationObject: { ContractReference: 'STD-2027', RenewalReminderDays: 30 },
        ...overrides,
    } as unknown as MJAIVendorAgreementEntity;
}

function makeTerm(overrides: Partial<MJAIVendorAgreementTermEntity>): MJAIVendorAgreementTermEntity {
    return {
        ID: TERM_STD_ID,
        AgreementID: AG_STD_ID,
        ModelID: null,
        MaxRetentionDays: 0,
        CacheStorage: 'Memory Only',
        TrainsOnData: false,
        HumanReview: 'Never',
        ClaimsContentRights: false,
        AppliesOnAllPlatforms: false,
        EffectiveFrom: new Date('2027-01-01T00:00:00.000Z'),
        EffectiveTo: null,
        LastVerifiedAt: new Date('2027-06-01T00:00:00.000Z'),
        Configuration: null,
        ConfigurationObject: {},
        ...overrides,
    } as unknown as MJAIVendorAgreementTermEntity;
}

function makeModelVendor(overrides: Partial<MJAIModelVendorEntity>): MJAIModelVendorEntity {
    return {
        ID: MV_INF_ID,
        ModelID: MODEL_TITAN_ID,
        VendorID: VENDOR_ACME_ID,
        Vendor: 'Acme Inference',
        TypeID: 'INF-TYPE',
        Type: 'Inference Provider',
        DriverClass: 'AcmeLLM',
        Priority: 1,
        Status: 'Active',
        HostingType: 'Self-Hosted',
        ...overrides,
    } as unknown as MJAIModelVendorEntity;
}

function makeCatalog(options: {
    vendors?: MJAIVendorEntity[];
    models?: Array<{ ID: string; Name: string }>;
    modelVendors?: MJAIModelVendorEntity[];
    agreements?: MJAIVendorAgreementEntity[];
    terms?: MJAIVendorAgreementTermEntity[];
    requirements?: MJAIPrivacyRequirementEntity[];
    agreementCredentials?: MJAIVendorAgreementCredentialEntity[];
    configurations?: MJAIConfigurationEntity[];
    agents?: MJAIAgentEntity[];
    prompts?: MJAIPromptEntity[];
    instanceDefaultReqId?: string | null;
}): PrivacyCatalogView {
    const vendors = options.vendors ?? [
        { ID: VENDOR_ACME_ID, Name: 'Acme Inference' } as MJAIVendorEntity,
        { ID: VENDOR_DEV_ID, Name: 'OmniModel Labs' } as MJAIVendorEntity,
    ];
    const models = options.models ?? [{ ID: MODEL_TITAN_ID, Name: 'Titan-X' }];
    const modelVendors = options.modelVendors ?? [makeModelVendor({})];
    const agreements = options.agreements ?? [makeAgreement({})];
    const terms = options.terms ?? [makeTerm({})];
    const requirements = options.requirements ?? [makeRequirement({})];
    const agreementCredentials = options.agreementCredentials ?? [];
    const configurations = options.configurations ?? [];
    const agents = options.agents ?? [];
    const prompts = options.prompts ?? [];

    const vendorsByID = new Map(vendors.map((v) => [NormalizeUUID(v.ID), v]));
    const modelsByID = new Map(models.map((m) => [NormalizeUUID(m.ID), m]));
    const agreementsByID = new Map(agreements.map((a) => [NormalizeUUID(a.ID), a]));
    const requirementsByID = new Map(requirements.map((r) => [NormalizeUUID(r.ID), r]));
    const activeStandardByVendor = new Map<string, MJAIVendorAgreementEntity>();
    for (const ag of agreements) {
        if (ag.Status === 'Active' && ag.AgreementType === 'Standard') {
            activeStandardByVendor.set(NormalizeUUID(ag.VendorID), ag);
        }
    }
    const activeCredLink = new Map<string, MJAIVendorAgreementCredentialEntity>();
    for (const link of agreementCredentials) {
        if (link.Status === 'Active') {
            activeCredLink.set(NormalizeUUID(link.CredentialID), link);
        }
    }
    const termsByAgreement = new Map<string, MJAIVendorAgreementTermEntity[]>();
    for (const term of terms) {
        const key = NormalizeUUID(term.AgreementID);
        const list = termsByAgreement.get(key) ?? [];
        list.push(term);
        termsByAgreement.set(key, list);
    }
    const modelDevsByModel = new Map<string, MJAIModelVendorEntity[]>();
    for (const mv of modelVendors) {
        if (mv.Type === 'Model Developer') {
            const key = NormalizeUUID(mv.ModelID);
            const list = modelDevsByModel.get(key) ?? [];
            list.push(mv);
            modelDevsByModel.set(key, list);
        }
    }

    return {
        InstanceDefaultPrivacyRequirementID: options.instanceDefaultReqId ?? null,
        Configurations: configurations,
        ModelVendors: modelVendors,
        VendorsByID: vendorsByID,
        ModelsByID: modelsByID,
        PrivacyRequirementsByID: requirementsByID,
        VendorAgreementsByID: agreementsByID,
        ActiveStandardAgreementByVendorID: activeStandardByVendor,
        ActiveAgreementCredentialByCredentialID: activeCredLink,
        TermsByAgreementID: termsByAgreement,
        ModelDevelopersByModelID: modelDevsByModel,
        GetConfigurationChain: (configurationId: string): MJAIConfigurationEntity[] => {
            const chain: MJAIConfigurationEntity[] = [];
            const seen = new Set<string>();
            let currentId: string | null | undefined = configurationId;
            while (currentId) {
                const key = NormalizeUUID(currentId);
                if (seen.has(key)) break;
                seen.add(key);
                const cfg = configurations.find((c) => UUIDsEqual(c.ID, key));
                if (!cfg) break;
                chain.push(cfg);
                currentId = cfg.ParentID;
            }
            return chain;
        },
        GetAgentByID: (agentId: string): MJAIAgentEntity | undefined =>
            agents.find((a) => UUIDsEqual(a.ID, agentId)),
        GetPromptByID: (promptId: string): MJAIPromptEntity | undefined =>
            prompts.find((p) => UUIDsEqual(p.ID, promptId)),
        IsInferenceProvider: (mv) => mv.Type !== 'Model Developer',
        IsModelDeveloper: (mv) => mv.Type === 'Model Developer',
    };
}

describe('AI Governance L0 Core (ai-governance-core)', () => {
    it('exports all 5 canonical AI App workspace groups matching metadata IA', () => {
        expect(AI_APP_GROUPS.map((g) => g.NavItemLabel)).toEqual([
            'Operate',
            'Govern',
            'Infra',
            'Build',
            'Observe',
        ]);
        expect(SIMULATOR_CLASSIFICATION_PRESETS.length).toBeGreaterThanOrEqual(4);
    });

    it('evaluates term freshness states across fresh, stale-warning, stale-expired, and unverified', () => {
        expect(EvaluateTermFreshness({ LastVerifiedAt: null }, NOW)).toMatchObject({
            State: 'unverified',
            Tone: 'warning',
        });

        expect(
            EvaluateTermFreshness({ LastVerifiedAt: new Date('2027-06-15T06:00:00.000Z') }, NOW, 90, 120),
        ).toMatchObject({
            State: 'fresh',
            AgeDays: 0,
            Label: 'Verified today',
            Tone: 'success',
        });

        expect(
            EvaluateTermFreshness({ LastVerifiedAt: new Date('2027-02-01T00:00:00.000Z') }, NOW, 90, null),
        ).toMatchObject({
            State: 'stale-warning',
            Tone: 'warning',
        });

        expect(
            EvaluateTermFreshness({ LastVerifiedAt: new Date('2027-01-01T00:00:00.000Z') }, NOW, 90, 120),
        ).toMatchObject({
            State: 'stale-expired',
            Tone: 'danger',
        });
    });

    it('evaluates half-open effective windows [EffectiveFrom, EffectiveTo) and unknown privacy fields', () => {
        const activeTerm = makeTerm({
            EffectiveFrom: new Date('2027-01-01T00:00:00.000Z'),
            EffectiveTo: new Date('2027-07-01T00:00:00.000Z'),
        });
        expect(IsTermEffectiveAt(activeTerm, NOW)).toBe(true);
        expect(IsTermEffectiveAt(activeTerm, new Date('2027-07-01T00:00:00.000Z'))).toBe(false);
        expect(TermHasUnknownPrivacyFields(activeTerm)).toBe(false);
        expect(TermHasUnknownPrivacyFields(makeTerm({ MaxRetentionDays: null }))).toBe(true);
    });

    it('evaluates agreement renewal windows and parses typed Configuration JSON safely', () => {
        const openEnded = makeAgreement({ EffectiveTo: null });
        expect(EvaluateAgreementRenewal(openEnded, NOW)).toMatchObject({
            NeedsRenewalAlert: false,
            IsExpired: false,
            Label: 'Open-ended',
        });

        const renewingSoon = makeAgreement({
            EffectiveTo: new Date('2027-07-01T00:00:00.000Z'),
            ConfigurationObject: { RenewalReminderDays: 30 },
        });
        expect(EvaluateAgreementRenewal(renewingSoon, NOW)).toMatchObject({
            NeedsRenewalAlert: true,
            IsExpired: false,
            Tone: 'warning',
        });

        const expired = makeAgreement({
            EffectiveTo: new Date('2027-05-01T00:00:00.000Z'),
        });
        expect(EvaluateAgreementRenewal(expired, NOW)).toMatchObject({
            NeedsRenewalAlert: true,
            IsExpired: true,
            Tone: 'danger',
        });

        expect(ParseAgreementConfiguration({ Configuration: '{bad-json' })).toEqual({});
        expect(ParseAgreementConfiguration({ Configuration: '{"ContractReference":"MSA-1"}' })).toEqual({
            ContractReference: 'MSA-1',
        });
    });

    it('computes vendor governance health, endpoint ZDR posture, and overview summary with live AIPrivacyPolicyEvaluator', () => {
        const catalog = makeCatalog({
            agreements: [
                makeAgreement({ ID: AG_STD_ID, VendorID: VENDOR_ACME_ID, AgreementType: 'Standard' }),
            ],
            terms: [makeTerm({ ID: TERM_STD_ID, AgreementID: AG_STD_ID })],
            requirements: [makeRequirement({ ID: REQ_ZDR_ID, Name: 'True ZDR' })],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);

        const health = ComputeVendorGovernanceHealthList(
            [{ ID: VENDOR_ACME_ID, Name: 'Acme Inference' } as MJAIVendorEntity],
            [makeAgreement({})],
            [makeTerm({})],
            catalog.ModelVendors,
            catalog.IsModelDeveloper,
            catalog.IsInferenceProvider,
            NOW,
        );
        expect(health[0]).toMatchObject({
            VendorName: 'Acme Inference',
            ActiveAgreementCount: 1,
            StandardAgreementCount: 1,
            HealthTone: 'success',
            HealthLabel: 'Verified',
        });

        const zdrReq = FindDefaultZdrRequirement([makeRequirement({ ID: REQ_ZDR_ID, Name: 'True ZDR' })]);
        expect(zdrReq?.ID).toBe(REQ_ZDR_ID);

        const effective = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: REQ_ZDR_ID });
        const posture = EvaluateModelEndpointsPosture(MODEL_TITAN_ID, 'Titan-X', catalog, evaluator, effective, NOW);
        expect(posture).toHaveLength(1);
        expect(posture[0].ZdrEligible).toBe(true);

        const summary = BuildGovernanceOverviewSummary(
            [{ ID: MODEL_TITAN_ID, Name: 'Titan-X' } as MJAIModelEntity],
            [makeAgreement({})],
            [makeTerm({})],
            [makeRequirement({})],
            [],
            catalog,
            evaluator,
            NOW,
        );
        expect(summary).toMatchObject({
            TotalModels: 1,
            ZdrReadyModels: 1,
            ActiveAgreements: 1,
            ActiveRequirements: 1,
            TotalGovernanceAlerts: 0,
        });
    });

    it('builds 6-step Policy Simulator report for Fast Path, Allowed, Developer Refusal, and Custom Signed Exemption', () => {
        const fastPath = BuildPolicySimulationReport(null, null, 'Environment', NOW, []);
        expect(fastPath.FastPathNoPolicy).toBe(true);
        expect(fastPath.Allowed).toBe(true);
        expect(fastPath.Steps).toHaveLength(1);

        // Scenario: Developer imposes 30-day retention AppliesOnAllPlatforms -> Standard host fails, Custom model exemption passes!
        const stdAgreement = makeAgreement({ ID: AG_STD_ID, VendorID: VENDOR_ACME_ID, AgreementType: 'Standard' });
        const customAgreement = makeAgreement({
            ID: AG_CUSTOM_ID,
            VendorID: VENDOR_ACME_ID,
            Name: 'Acme Enterprise ZDR',
            AgreementType: 'Custom',
            ConfigurationObject: { ContractReference: 'MSA-ZDR-2027' },
        });
        const devAgreement = makeAgreement({ ID: AG_DEV_ID, VendorID: VENDOR_DEV_ID, Name: 'OmniModel Standard', AgreementType: 'Standard' });

        const catalog = makeCatalog({
            modelVendors: [
                makeModelVendor({ ID: MV_INF_ID, VendorID: VENDOR_ACME_ID, Type: 'Inference Provider', HostingType: 'Self-Hosted' }),
                makeModelVendor({ ID: MV_DEV_ID, VendorID: VENDOR_DEV_ID, Vendor: 'OmniModel Labs', Type: 'Model Developer', HostingType: 'Unknown' }),
            ],
            agreements: [stdAgreement, customAgreement, devAgreement],
            terms: [
                makeTerm({ ID: TERM_STD_ID, AgreementID: AG_STD_ID, ModelID: null, MaxRetentionDays: 0 }),
                makeTerm({
                    ID: TERM_CUSTOM_ID,
                    AgreementID: AG_CUSTOM_ID,
                    ModelID: MODEL_TITAN_ID,
                    MaxRetentionDays: 0,
                    ConfigurationObject: { ExemptionApprovalReference: 'APPROVAL-2027-99' },
                }),
                makeTerm({
                    ID: TERM_DEV_ID,
                    AgreementID: AG_DEV_ID,
                    ModelID: MODEL_TITAN_ID,
                    MaxRetentionDays: 30,
                    AppliesOnAllPlatforms: true,
                }),
            ],
            agreementCredentials: [
                {
                    ID: '88888888-8888-4888-8888-888888888801',
                    AgreementID: AG_CUSTOM_ID,
                    CredentialID: CRED_ENT_ID,
                    Status: 'Active',
                    EffectiveFrom: new Date('2027-01-01T00:00:00.000Z'),
                    EffectiveTo: null,
                } as unknown as MJAIVendorAgreementCredentialEntity,
            ],
            requirements: [makeRequirement({ ID: REQ_ZDR_ID })],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);
        const eff = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: REQ_ZDR_ID })!;

        // 1) Standard (env var) -> Refused due to DeveloperTerm MaxRetentionDays=30
        const refusedEval = evaluator.EvaluateCandidate(
            {
                ModelID: MODEL_TITAN_ID,
                ModelName: 'Titan-X',
                VendorID: VENDOR_ACME_ID,
                VendorName: 'Acme Inference',
                ModelVendorID: MV_INF_ID,
                ModelVendor: catalog.ModelVendors[0],
                CredentialID: null,
                CredentialSource: 'Environment',
                HasVendorAddOnFeatures: false,
            },
            eff,
            NOW,
        );
        const refusedReport = BuildPolicySimulationReport(refusedEval, eff, 'Environment', NOW, []);
        expect(refusedReport.Allowed).toBe(false);
        expect(refusedReport.Steps).toHaveLength(6);
        expect(refusedReport.Steps[3].BadgeLabel).toContain('1 Overlay');
        expect(refusedReport.RemediationHints.some((h) => h.Field === 'MaxRetentionDays')).toBe(true);

        // 2) Linked Enterprise Credential -> Custom model-specific exemption overrides DeveloperTerm -> Allowed!
        const allowedEval = evaluator.EvaluateCandidate(
            {
                ModelID: MODEL_TITAN_ID,
                ModelName: 'Titan-X',
                VendorID: VENDOR_ACME_ID,
                VendorName: 'Acme Inference',
                ModelVendorID: MV_INF_ID,
                ModelVendor: catalog.ModelVendors[0],
                CredentialID: CRED_ENT_ID,
                CredentialSource: 'VendorBinding',
                HasVendorAddOnFeatures: false,
            },
            eff,
            NOW,
        );
        const allowedReport = BuildPolicySimulationReport(allowedEval, eff, 'VendorBinding', NOW, []);
        expect(allowedReport.Allowed).toBe(true);
        expect(allowedReport.VerdictTone).toBe('success');
        expect(allowedReport.Steps[4].BadgeLabel).toBe('Custom Exemption Applied');
        expect(allowedReport.Steps[4].Summary).toContain('APPROVAL-2027-99');
    });

    it('generates distinct remediation hints for HostingType, CredentialAgreement, VendorAddOnFeatures, and TermStaleness', () => {
        const hints = BuildRemediationHints([
            { Field: 'HostingType', Required: 'Self-Hosted', Actual: 'Unknown', Source: 'Endpoint' },
            { Field: 'CredentialAgreement', Required: 'Active credential agreement', Actual: 'Environment', Source: 'Credential' },
            { Field: 'VendorAddOnFeatures', Required: 'false', Actual: 'true', Source: 'Request' },
            { Field: 'TermStaleness', Required: '<= 90d', Actual: '120d', Source: 'VendorTerm' },
        ]);
        expect(hints.map((h) => h.TargetSection)).toEqual(['models', 'credentials', 'requirements', 'agreements']);
    });

    it('parses PrivacyEvaluationJSON audit snapshots, counts requirement usage, and bounds agent context', () => {
        expect(ParsePrivacyEvaluationSnapshot(null)).toBeNull();
        expect(ParsePrivacyEvaluationSnapshot('{bad')).toBeNull();

        const snapshotJSON = JSON.stringify({
            EvaluatedAtUtc: NOW.toISOString(),
            Allowed: false,
            RequirementDisplayName: 'True ZDR',
            RequirementIDs: [REQ_ZDR_ID],
            AuditTags: ['true-zdr'],
            Endpoint: {
                ModelID: MODEL_TITAN_ID,
                ModelName: 'Titan-X',
                VendorID: VENDOR_ACME_ID,
                VendorName: 'Acme Inference',
                HostingType: 'Partner-Hosted',
            },
            Credential: { Source: 'Environment', CredentialID: null },
            Agreement: { ID: AG_STD_ID, Name: 'Acme Standard', AgreementType: 'Standard' },
            Terms: {
                VendorAgreementTermID: TERM_STD_ID,
                DeveloperAgreementTermIDs: [],
                CustomExemptionApplied: false,
            },
            Failures: [
                { Field: 'HostingType', Required: 'Self-Hosted', Actual: 'Partner-Hosted', Source: 'ModelVendor', Message: 'disallowed' },
            ],
            StalenessWarnings: [],
        });

        const reqsMap = new Map([[NormalizeUUID(REQ_ZDR_ID), makeRequirement({ ID: REQ_ZDR_ID })]]);
        const auditRows = MapPromptRunsToAuditRows(
            [
                {
                    ID: 'RUN-001',
                    RunAt: NOW,
                    Model: 'Titan-X',
                    Vendor: 'Acme Inference',
                    Prompt: 'PHI Classifier',
                    PrivacyRequirementID: REQ_ZDR_ID,
                    PrivacyEvaluationJSON: snapshotJSON,
                    Success: false,
                },
            ],
            reqsMap,
        );
        expect(auditRows[0]).toMatchObject({
            Outcome: 'Refused',
            OutcomeTone: 'danger',
            RequirementName: 'True ZDR',
            ModelName: 'Titan-X',
        });
        expect(auditRows[0].SummaryNote).toContain('HostingType');

        const usage = CountPrivacyRequirementUsage(
            [makeRequirement({ ID: REQ_ZDR_ID }), makeRequirement({ ID: REQ_NOTRAIN_ID, Name: 'No Training' })],
            [{ DefaultPrivacyRequirementID: REQ_ZDR_ID }],
            [{ PrivacyRequirementID: REQ_ZDR_ID }, { PrivacyRequirementID: REQ_NOTRAIN_ID }],
            [{ PrivacyRequirementID: REQ_ZDR_ID }],
        );
        expect(usage.Get(REQ_ZDR_ID)).toEqual({ Configs: 1, Agents: 1, Prompts: 1, Total: 3 });
        expect(usage.Get(REQ_NOTRAIN_ID)).toEqual({ Configs: 0, Agents: 1, Prompts: 0, Total: 1 });

        const manyNames = Array.from({ length: 40 }, (_, i) => `Vendor-${i + 1}`);
        const ctx = BuildGovernanceAgentContext({
            Surface: 'Vendor Agreements',
            ActiveSection: 'agreements',
            ItemCount: 40,
            VisibleNames: manyNames,
            AlertCount: 2,
        });
        expect((ctx['VisibleNames'] as string[]).length).toBe(25);
        expect(ctx['VisibleNamesTotalCount']).toBe(40);
        expect(UUIDsEqual(REQ_ZDR_ID, REQ_ZDR_ID.toUpperCase())).toBe(true);
    });

    it('validates optional integer inputs strictly and refuses incomplete simulation when a policy is active', () => {
        expect(ParseOptionalNonNegativeInteger('', 'Max Retention Days')).toEqual({ Valid: true, Value: null });
        expect(ParseOptionalNonNegativeInteger('0', 'Max Retention Days')).toEqual({ Valid: true, Value: 0 });
        expect(ParseOptionalNonNegativeInteger('30', 'Max Retention Days')).toEqual({ Valid: true, Value: 30 });
        expect(ParseOptionalNonNegativeInteger('-5', 'Max Retention Days').Valid).toBe(false);
        expect(ParseOptionalNonNegativeInteger('abc', 'Max Retention Days').Valid).toBe(false);
        expect(ParseOptionalNonNegativeInteger('1.5', 'Max Retention Days').Valid).toBe(false);

        expect(ParseOptionalPositiveInteger('0', 'Max Term Age').Valid).toBe(false);
        expect(ParseOptionalPositiveInteger('90', 'Max Term Age')).toEqual({ Valid: true, Value: 90 });

        const catalog = makeCatalog({ requirements: [makeRequirement({ ID: REQ_ZDR_ID })] });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);
        const eff = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: REQ_ZDR_ID })!;
        const incomplete = BuildIncompleteSimulationReport(eff, 'Select an AI Model first.');
        expect(incomplete.Allowed).toBe(false);
        expect(incomplete.FastPathNoPolicy).toBe(false);
        expect(incomplete.VerdictLabel).toContain('INCOMPLETE INPUT');
        expect(incomplete.EffectiveRequirement?.DisplayName).toBe('True ZDR');
    });
});
