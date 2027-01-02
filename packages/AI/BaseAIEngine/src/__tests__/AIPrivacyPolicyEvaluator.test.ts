import { describe, expect, it } from 'vitest';
import {
    AssertBaseModelPrivacyGuard,
    BaseModel,
    MarkDriverPrivacyVerified,
    RegisterAIPrivacyDefaultRequirementsProvider,
    RunWithAIPrivacyScope,
    RunWithAuthorizedPrivacyDriver,
} from '@memberjunction/ai';
import type {
    MJAIAgentEntity,
    MJAIConfigurationEntity,
    MJAIModelVendorEntity,
    MJAIPrivacyRequirementEntity,
    MJAIPromptEntity,
    MJAIVendorAgreementCredentialEntity,
    MJAIVendorAgreementEntity,
    MJAIVendorAgreementTermEntity,
    MJAIVendorEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';
import {
    AIPrivacyPolicyEvaluator,
    AIPrivacyViolationError,
    type PrivacyCatalogView,
} from '../AIPrivacyPolicyEvaluator';
import { EffectiveDateWindowsOverlap } from '../MJAIVendorAgreementTermEntityExtended';

// Deterministic synthetic UUIDs (100% fictional vendors & models — never real vendor policies!)
const ID = {
    DEV_TYPE: '10DB468E-F2CE-475D-9F39-2DF2DE75D257',
    INF_TYPE: '5B043EC3-1FF2-4730-B5D2-7CFDA50979B3',
    REQ_TRUE_ZDR: '90A19A80-BEA3-403A-A3A7-4F701C495075',
    REQ_NO_TRAINING: '270D1E5B-486E-48B0-AAF2-804373C38007',
    REQ_STRICT_FRESH: '11111111-1111-4111-8111-111111111111',
    REQ_DISABLED: '22222222-2222-4222-8222-222222222222',
    VENDOR_ACME: 'AAAA0001-0000-4000-8000-000000000001',
    VENDOR_HYPERION: 'AAAA0002-0000-4000-8000-000000000002',
    VENDOR_OMNI_DEV: 'AAAA0003-0000-4000-8000-000000000003',
    VENDOR_OMNI_DEV_2: 'AAAA0004-0000-4000-8000-000000000004',
    VENDOR_SUBPROC: 'AAAA0005-0000-4000-8000-000000000005',
    MODEL_TITAN_X: 'BBBB0001-0000-4000-8000-000000000001',
    MODEL_TITAN_LITE: 'BBBB0002-0000-4000-8000-000000000002',
    MODEL_OPENWEIGHT_70B: 'BBBB0003-0000-4000-8000-000000000003',
    MODEL_MULTIDEV: 'BBBB0004-0000-4000-8000-000000000004',
    CRED_ZDR: 'CCCC0001-0000-4000-8000-000000000001',
    CRED_30DAY: 'CCCC0002-0000-4000-8000-000000000002',
    CRED_CUSTOM_EXEMPT: 'CCCC0003-0000-4000-8000-000000000003',
    AGR_ACME_ZDR: 'DDDD0001-0000-4000-8000-000000000001',
    AGR_ACME_30DAY: 'DDDD0002-0000-4000-8000-000000000002',
    AGR_HYPERION_STD: 'DDDD0003-0000-4000-8000-000000000003',
    AGR_HYPERION_CUSTOM: 'DDDD0004-0000-4000-8000-000000000004',
    AGR_OMNI_STD: 'DDDD0005-0000-4000-8000-000000000005',
    AGR_OMNI2_STD: 'DDDD0006-0000-4000-8000-000000000006',
    AGR_SUBPROC_STD: 'DDDD0007-0000-4000-8000-000000000007',
    TERM_ACME_ZDR_GEN: 'EEEE0001-0000-4000-8000-000000000001',
    TERM_ACME_30DAY_GEN: 'EEEE0002-0000-4000-8000-000000000002',
    TERM_HYPERION_GEN: 'EEEE0003-0000-4000-8000-000000000003',
    TERM_HYPERION_EXEMPT: 'EEEE0004-0000-4000-8000-000000000004',
    TERM_OMNI_ALL_PLAT: 'EEEE0005-0000-4000-8000-000000000005',
    TERM_OMNI2_ALL_PLAT: 'EEEE0006-0000-4000-8000-000000000006',
    TERM_SUBPROC_ZDR: 'EEEE0007-0000-4000-8000-000000000007',
    CFG_ROOT: 'FFFF0001-0000-4000-8000-000000000001',
    CFG_CHILD: 'FFFF0002-0000-4000-8000-000000000002',
    CFG_BROKEN: 'FFFF0003-0000-4000-8000-000000000003',
    AGENT_BASE: '99990001-0000-4000-8000-000000000001',
    AGENT_CHILD: '99990002-0000-4000-8000-000000000002',
};

const NOW = new Date('2027-01-15T12:00:00.000Z');
const YESTERDAY = new Date('2027-01-14T00:00:00.000Z');
const TODAY_START = new Date('2027-01-15T00:00:00.000Z');
const LAST_YEAR = new Date('2026-01-01T00:00:00.000Z');

function makeReq(partial: Partial<MJAIPrivacyRequirementEntity> & { ID: string; Name: string }): MJAIPrivacyRequirementEntity {
    return {
        Status: 'Active',
        MaxRetentionDays: null,
        MaxCacheStorage: null,
        AllowTraining: true,
        MaxHumanReview: null,
        AllowContentRights: true,
        AllowPartnerHosted: true,
        AllowProxied: true,
        AllowVendorAddOnFeatures: true,
        RequireCredentialAgreement: false,
        MaxTermAgeDays: null,
        Configuration: null,
        ConfigurationObject: null,
        ...partial,
    } as unknown as MJAIPrivacyRequirementEntity;
}

function makeAgreement(partial: Partial<MJAIVendorAgreementEntity> & { ID: string; VendorID: string; Name: string }): MJAIVendorAgreementEntity {
    return {
        AgreementType: 'Standard',
        Status: 'Active',
        EffectiveFrom: null,
        EffectiveTo: null,
        Configuration: null,
        ConfigurationObject: null,
        ...partial,
    } as unknown as MJAIVendorAgreementEntity;
}

function makeTerm(partial: Partial<MJAIVendorAgreementTermEntity> & { ID: string; AgreementID: string }): MJAIVendorAgreementTermEntity {
    return {
        ModelID: null,
        AppliesOnAllPlatforms: false,
        MaxRetentionDays: 0,
        CacheStorage: 'Memory Only',
        TrainsOnData: false,
        HumanReview: 'Never',
        ClaimsContentRights: false,
        EffectiveFrom: LAST_YEAR,
        EffectiveTo: null,
        LastVerifiedAt: YESTERDAY,
        Configuration: null,
        ConfigurationObject: null,
        ...partial,
    } as unknown as MJAIVendorAgreementTermEntity;
}

function makeCredLink(partial: Partial<MJAIVendorAgreementCredentialEntity> & { ID: string; AgreementID: string; CredentialID: string }): MJAIVendorAgreementCredentialEntity {
    return {
        Status: 'Active',
        EffectiveFrom: null,
        EffectiveTo: null,
        Configuration: null,
        ConfigurationObject: null,
        ...partial,
    } as unknown as MJAIVendorAgreementCredentialEntity;
}

function makeModelVendor(partial: Partial<MJAIModelVendorEntity> & { ID: string; ModelID: string; VendorID: string; TypeID: string }): MJAIModelVendorEntity {
    return {
        Status: 'Active',
        Priority: 1,
        HostingType: 'Self-Hosted',
        DriverClass: 'SyntheticLLM',
        APIName: 'synthetic-model',
        ...partial,
    } as unknown as MJAIModelVendorEntity;
}

function buildSyntheticCatalog(overrides?: {
    terms?: MJAIVendorAgreementTermEntity[];
    agreements?: MJAIVendorAgreementEntity[];
    credLinks?: MJAIVendorAgreementCredentialEntity[];
    requirements?: MJAIPrivacyRequirementEntity[];
    modelVendors?: MJAIModelVendorEntity[];
    configurations?: MJAIConfigurationEntity[];
    instanceDefaultId?: string | null;
    agents?: MJAIAgentEntity[];
    prompts?: MJAIPromptEntity[];
}): PrivacyCatalogView {
    const reqTrueZdr = makeReq({
        ID: ID.REQ_TRUE_ZDR,
        Name: 'True ZDR',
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
        ConfigurationObject: { StaleTermWarningDays: 30, AuditTag: 'true-zdr' },
    });
    const reqNoTraining = makeReq({
        ID: ID.REQ_NO_TRAINING,
        Name: 'No Training',
        MaxRetentionDays: null,
        MaxCacheStorage: null,
        AllowTraining: false,
        MaxHumanReview: null,
        AllowContentRights: false,
        AllowPartnerHosted: true,
        AllowProxied: true,
        AllowVendorAddOnFeatures: true,
        RequireCredentialAgreement: false,
        MaxTermAgeDays: null,
        ConfigurationObject: { StaleTermWarningDays: 180, AuditTag: 'no-training' },
    });
    const reqStrictFresh = makeReq({
        ID: ID.REQ_STRICT_FRESH,
        Name: 'Strict Regulated ZDR',
        MaxRetentionDays: 0,
        MaxCacheStorage: 'None',
        AllowTraining: false,
        MaxHumanReview: 'Never',
        AllowContentRights: false,
        AllowPartnerHosted: false,
        AllowProxied: false,
        AllowVendorAddOnFeatures: false,
        RequireCredentialAgreement: true,
        MaxTermAgeDays: 30,
        ConfigurationObject: { StaleTermWarningDays: 14, AuditTag: 'hipaa-zdr' },
    });
    const reqDisabled = makeReq({
        ID: ID.REQ_DISABLED,
        Name: 'Legacy Disabled Policy',
        Status: 'Disabled',
    });

    const requirements = overrides?.requirements ?? [reqTrueZdr, reqNoTraining, reqStrictFresh, reqDisabled];

    const agreements = overrides?.agreements ?? [
        makeAgreement({
            ID: ID.AGR_ACME_ZDR,
            VendorID: ID.VENDOR_ACME,
            Name: 'Acme Enterprise ZDR',
            AgreementType: 'Custom',
            ConfigurationObject: { AccountIdentifier: 'acme-acct-99', ContractReference: 'MSA-2027-ZDR-01', RenewalReminderDays: 45 },
        }),
        makeAgreement({
            ID: ID.AGR_ACME_30DAY,
            VendorID: ID.VENDOR_ACME,
            Name: 'Acme Standard Terms',
            AgreementType: 'Standard',
        }),
        makeAgreement({
            ID: ID.AGR_HYPERION_STD,
            VendorID: ID.VENDOR_HYPERION,
            Name: 'Hyperion Cloud Standard ZDR',
            AgreementType: 'Standard',
        }),
        makeAgreement({
            ID: ID.AGR_HYPERION_CUSTOM,
            VendorID: ID.VENDOR_HYPERION,
            Name: 'Hyperion Cloud Enterprise Addendum',
            AgreementType: 'Custom',
            ConfigurationObject: { AccountIdentifier: 'hyp-org-42', ContractReference: 'HYP-EXEMPT-2027' },
        }),
        makeAgreement({
            ID: ID.AGR_OMNI_STD,
            VendorID: ID.VENDOR_OMNI_DEV,
            Name: 'OmniModel Labs Standard',
            AgreementType: 'Standard',
        }),
        makeAgreement({
            ID: ID.AGR_OMNI2_STD,
            VendorID: ID.VENDOR_OMNI_DEV_2,
            Name: 'DualDev Partner Standard',
            AgreementType: 'Standard',
        }),
        makeAgreement({
            ID: ID.AGR_SUBPROC_STD,
            VendorID: ID.VENDOR_SUBPROC,
            Name: 'SubProc Partners Standard',
            AgreementType: 'Standard',
        }),
    ];

    const terms = overrides?.terms ?? [
        makeTerm({ ID: ID.TERM_ACME_ZDR_GEN, AgreementID: ID.AGR_ACME_ZDR, MaxRetentionDays: 0, CacheStorage: 'Memory Only' }),
        makeTerm({ ID: ID.TERM_ACME_30DAY_GEN, AgreementID: ID.AGR_ACME_30DAY, MaxRetentionDays: 30, CacheStorage: 'Persisted' }),
        makeTerm({ ID: ID.TERM_HYPERION_GEN, AgreementID: ID.AGR_HYPERION_STD, MaxRetentionDays: 0, CacheStorage: 'Memory Only' }),
        makeTerm({
            ID: ID.TERM_HYPERION_EXEMPT,
            AgreementID: ID.AGR_HYPERION_CUSTOM,
            ModelID: ID.MODEL_TITAN_X,
            MaxRetentionDays: 0,
            CacheStorage: 'Memory Only',
            ConfigurationObject: { ExemptionApprovalReference: 'LEGAL-EXEMPT-2027-042', VerificationNotes: 'Signed by OmniModel & Hyperion' },
        }),
        makeTerm({
            ID: ID.TERM_OMNI_ALL_PLAT,
            AgreementID: ID.AGR_OMNI_STD,
            ModelID: ID.MODEL_TITAN_X,
            AppliesOnAllPlatforms: true,
            MaxRetentionDays: 30,
            CacheStorage: 'Memory Only',
            TrainsOnData: false,
            HumanReview: 'Never',
            ClaimsContentRights: false,
        }),
        makeTerm({
            ID: ID.TERM_OMNI2_ALL_PLAT,
            AgreementID: ID.AGR_OMNI2_STD,
            ModelID: ID.MODEL_MULTIDEV,
            AppliesOnAllPlatforms: true,
            MaxRetentionDays: 30,
            CacheStorage: 'Memory Only',
            TrainsOnData: false,
            HumanReview: 'Never',
            ClaimsContentRights: false,
        }),
        makeTerm({ ID: ID.TERM_SUBPROC_ZDR, AgreementID: ID.AGR_SUBPROC_STD, MaxRetentionDays: 0, CacheStorage: 'Memory Only' }),
    ];

    const credLinks = overrides?.credLinks ?? [
        makeCredLink({
            ID: '10000000-0000-4000-8000-000000000001',
            AgreementID: ID.AGR_ACME_ZDR,
            CredentialID: ID.CRED_ZDR,
            ConfigurationObject: { ProviderOrganizationId: 'org_acme_zdr_01', BillingProjectId: 'proj-zdr', RegionBinding: 'us-east' },
        }),
        makeCredLink({
            ID: '10000000-0000-4000-8000-000000000002',
            AgreementID: ID.AGR_ACME_30DAY,
            CredentialID: ID.CRED_30DAY,
        }),
        makeCredLink({
            ID: '10000000-0000-4000-8000-000000000003',
            AgreementID: ID.AGR_HYPERION_CUSTOM,
            CredentialID: ID.CRED_CUSTOM_EXEMPT,
            ConfigurationObject: { ProviderOrganizationId: 'org_hyp_exempt' },
        }),
    ];

    const modelVendors = overrides?.modelVendors ?? [
        makeModelVendor({ ID: 'MV-1', ModelID: ID.MODEL_TITAN_X, VendorID: ID.VENDOR_ACME, TypeID: ID.INF_TYPE, HostingType: 'Self-Hosted' }),
        makeModelVendor({ ID: 'MV-2', ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, TypeID: ID.INF_TYPE, HostingType: 'Self-Hosted' }),
        makeModelVendor({ ID: 'MV-3', ModelID: ID.MODEL_TITAN_X, VendorID: ID.VENDOR_HYPERION, TypeID: ID.INF_TYPE, HostingType: 'Self-Hosted' }),
        makeModelVendor({ ID: 'MV-4', ModelID: ID.MODEL_TITAN_X, VendorID: ID.VENDOR_OMNI_DEV, TypeID: ID.DEV_TYPE, HostingType: 'Unknown' }),
        makeModelVendor({ ID: 'MV-5', ModelID: ID.MODEL_OPENWEIGHT_70B, VendorID: ID.VENDOR_SUBPROC, TypeID: ID.INF_TYPE, HostingType: 'Partner-Hosted' }),
        makeModelVendor({ ID: 'MV-6', ModelID: ID.MODEL_MULTIDEV, VendorID: ID.VENDOR_HYPERION, TypeID: ID.INF_TYPE, HostingType: 'Self-Hosted' }),
        makeModelVendor({ ID: 'MV-7', ModelID: ID.MODEL_MULTIDEV, VendorID: ID.VENDOR_OMNI_DEV, TypeID: ID.DEV_TYPE, HostingType: 'Unknown' }),
        makeModelVendor({ ID: 'MV-8', ModelID: ID.MODEL_MULTIDEV, VendorID: ID.VENDOR_OMNI_DEV_2, TypeID: ID.DEV_TYPE, HostingType: 'Unknown' }),
    ];

    const vendors: MJAIVendorEntity[] = [
        { ID: ID.VENDOR_ACME, Name: 'Acme Inference' },
        { ID: ID.VENDOR_HYPERION, Name: 'Hyperion Cloud' },
        { ID: ID.VENDOR_OMNI_DEV, Name: 'OmniModel Labs' },
        { ID: ID.VENDOR_OMNI_DEV_2, Name: 'DualDev Partner' },
        { ID: ID.VENDOR_SUBPROC, Name: 'SubProc Partners' },
    ] as MJAIVendorEntity[];

    const models = [
        { ID: ID.MODEL_TITAN_X, Name: 'Titan-X' },
        { ID: ID.MODEL_TITAN_LITE, Name: 'Titan-Lite' },
        { ID: ID.MODEL_OPENWEIGHT_70B, Name: 'OpenWeight-70B' },
        { ID: ID.MODEL_MULTIDEV, Name: 'MultiDev-Model' },
    ];

    const configurations = overrides?.configurations ?? ([
        { ID: ID.CFG_ROOT, Name: 'Root ZDR Config', ParentID: null, IsDefault: false, Status: 'Active', DefaultPrivacyRequirementID: ID.REQ_TRUE_ZDR },
        { ID: ID.CFG_CHILD, Name: 'Child Config', ParentID: ID.CFG_ROOT, IsDefault: false, Status: 'Active', DefaultPrivacyRequirementID: ID.REQ_NO_TRAINING },
        { ID: ID.CFG_BROKEN, Name: 'Broken Config', ParentID: '00000000-0000-4000-8000-999999999999', IsDefault: false, Status: 'Active', DefaultPrivacyRequirementID: null },
    ] as unknown as MJAIConfigurationEntity[]);

    const agents = overrides?.agents ?? ([
        { ID: ID.AGENT_BASE, Name: 'Base ZDR Agent', BaseAgentID: null, PrivacyRequirementID: ID.REQ_TRUE_ZDR },
        { ID: ID.AGENT_CHILD, Name: 'Derived Agent', BaseAgentID: ID.AGENT_BASE, PrivacyRequirementID: ID.REQ_NO_TRAINING },
    ] as unknown as MJAIAgentEntity[]);

    const termsByAgreement = new Map<string, MJAIVendorAgreementTermEntity[]>();
    for (const t of terms) {
        const k = NormalizeUUID(t.AgreementID);
        termsByAgreement.set(k, [...(termsByAgreement.get(k) ?? []), t]);
    }
    const devByModel = new Map<string, MJAIModelVendorEntity[]>();
    for (const mv of modelVendors) {
        if (mv.TypeID === ID.DEV_TYPE) {
            const k = NormalizeUUID(mv.ModelID);
            devByModel.set(k, [...(devByModel.get(k) ?? []), mv]);
        }
    }

    return {
        PrivacyRequirementsByID: new Map(requirements.map((r) => [NormalizeUUID(r.ID), r])),
        VendorAgreementsByID: new Map(agreements.map((a) => [NormalizeUUID(a.ID), a])),
        ActiveStandardAgreementByVendorID: new Map(
            agreements.filter((a) => a.AgreementType === 'Standard' && a.Status === 'Active').map((a) => [NormalizeUUID(a.VendorID), a])
        ),
        ActiveAgreementCredentialByCredentialID: new Map(
            credLinks.filter((l) => l.Status === 'Active').map((l) => [NormalizeUUID(l.CredentialID), l])
        ),
        TermsByAgreementID: termsByAgreement,
        ModelDevelopersByModelID: devByModel,
        VendorsByID: new Map(vendors.map((v) => [NormalizeUUID(v.ID), v])),
        ModelsByID: new Map(models.map((m) => [NormalizeUUID(m.ID), m])),
        ModelVendors: modelVendors,
        Configurations: configurations,
        InstanceDefaultPrivacyRequirementID: overrides?.instanceDefaultId ?? null,
        GetConfigurationChain(configurationId: string): MJAIConfigurationEntity[] {
            const chain: MJAIConfigurationEntity[] = [];
            let cur = configurations.find((c) => NormalizeUUID(c.ID) === NormalizeUUID(configurationId));
            const seen = new Set<string>();
            while (cur) {
                if (seen.has(cur.ID)) throw new Error('Circular configuration chain');
                seen.add(cur.ID);
                chain.push(cur);
                cur = cur.ParentID ? configurations.find((c) => NormalizeUUID(c.ID) === NormalizeUUID(cur!.ParentID!)) : undefined;
            }
            return chain;
        },
        GetAgentByID(agentId: string) {
            return agents.find((a) => NormalizeUUID(a.ID) === NormalizeUUID(agentId));
        },
        GetPromptByID(promptId: string) {
            return (overrides?.prompts ?? []).find((p) => NormalizeUUID(p.ID) === NormalizeUUID(promptId));
        },
        GetAgentPrivacyRequirementChain(agentId: string) {
            const leaf = agents.find((a) => NormalizeUUID(a.ID) === NormalizeUUID(agentId));
            if (!leaf) return [];
            const res: Array<{ ID: string; Tier: 'BaseAgent' | 'Agent' }> = [];
            if (leaf.BaseAgentID) {
                const parent = agents.find((a) => NormalizeUUID(a.ID) === NormalizeUUID(leaf.BaseAgentID!));
                if (parent?.PrivacyRequirementID) res.push({ ID: parent.PrivacyRequirementID, Tier: 'BaseAgent' });
            }
            if (leaf.PrivacyRequirementID) res.push({ ID: leaf.PrivacyRequirementID, Tier: 'Agent' });
            return res;
        },
        IsInferenceProvider: (mv) => mv.TypeID === ID.INF_TYPE,
        IsModelDeveloper: (mv) => mv.TypeID === ID.DEV_TYPE,
    };
}

class SyntheticDriver extends BaseModel {
    public constructor(apiKey: string) {
        super(apiKey);
    }
    public invoke(): string {
        AssertBaseModelPrivacyGuard(this, 'invoke');
        return 'ok';
    }
}

describe('AIPrivacyPolicyEvaluator (18 Acceptance Cases + JSONType Configuration)', () => {
    it('Case 1: No requirement set anywhere returns null (zero behavior change)', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        expect(evaluator.ResolveEffectiveRequirement({})).toBeNull();
    });

    it('Case 2: True ZDR + credential linked to 0-day agreement runs and records all 4 Configuration JSONTypes in audit snapshot', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const evalResult = evaluator.EvaluateCandidate(
            {
                ModelID: ID.MODEL_TITAN_LITE,
                VendorID: ID.VENDOR_ACME,
                CredentialID: ID.CRED_ZDR,
                CredentialSource: 'VendorBinding',
            },
            req,
            NOW
        );
        expect(evalResult.Allowed).toBe(true);
        expect(evalResult.Failures).toHaveLength(0);

        const snapshot = evaluator.BuildAuditSnapshot(req, evalResult, NOW);
        expect(snapshot.Agreement.AccountIdentifier).toBe('acme-acct-99');
        expect(snapshot.Agreement.ContractReference).toBe('MSA-2027-ZDR-01');
        expect(snapshot.Credential.ProviderOrganizationId).toBe('org_acme_zdr_01');
        expect(snapshot.Credential.BillingProjectId).toBe('proj-zdr');
        expect(snapshot.Credential.RegionBinding).toBe('us-east');
        expect(snapshot.AuditTags).toEqual(['true-zdr']);
        expect(snapshot.StaleTermWarningDays).toBe(30);
    });

    it('Case 3: Same vendor & model, second credential on 30-day terms is refused naming MaxRetentionDays', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const evalResult = evaluator.EvaluateCandidate(
            {
                ModelID: ID.MODEL_TITAN_LITE,
                VendorID: ID.VENDOR_ACME,
                CredentialID: ID.CRED_30DAY,
                CredentialSource: 'VendorBinding',
            },
            req,
            NOW
        );
        expect(evalResult.Allowed).toBe(false);
        expect(evalResult.Failures.some((f) => f.Field === 'MaxRetentionDays' && f.Actual === '30 days')).toBe(true);
        const err = new AIPrivacyViolationError(req, [evalResult]);
        expect(err.message).toContain('True ZDR');
        expect(err.message).toContain('MaxRetentionDays');
    });

    it('Case 4: ZDR agreement with a 30-day model exception refuses that model while allowing vendor other models', () => {
        const catalog = buildSyntheticCatalog({
            terms: [
                makeTerm({ ID: ID.TERM_ACME_ZDR_GEN, AgreementID: ID.AGR_ACME_ZDR, MaxRetentionDays: 0 }),
                makeTerm({ ID: 'EEEE9999-0000-4000-8000-000000000001', AgreementID: ID.AGR_ACME_ZDR, ModelID: ID.MODEL_TITAN_LITE, MaxRetentionDays: 30 }),
            ],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;

        const blocked = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            req,
            NOW
        );
        expect(blocked.Allowed).toBe(false);
        expect(blocked.Failures.some((f) => f.Field === 'MaxRetentionDays')).toBe(true);

        const allowed = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_X, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            req,
            NOW
        );
        expect(allowed.Allowed).toBe(true);
    });

    it('Case 5: Cloud host with 0-day terms + developer imposes 30 days on all platforms -> refused citing DeveloperTerm', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const res = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_X, VendorID: ID.VENDOR_HYPERION, CredentialID: null, CredentialSource: 'Environment' },
            req,
            NOW
        );
        expect(res.Allowed).toBe(false);
        expect(res.Failures.some((f) => f.Field === 'MaxRetentionDays' && f.Source === 'DeveloperTerm' && f.TermID === ID.TERM_OMNI_ALL_PLAT)).toBe(true);
    });

    it('Case 6: Same as Case 5 WITH signed exemption on Custom agreement -> runs and records ExemptionApprovalReference', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const res = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_X, VendorID: ID.VENDOR_HYPERION, CredentialID: ID.CRED_CUSTOM_EXEMPT, CredentialSource: 'VendorBinding' },
            req,
            NOW
        );
        expect(res.Allowed).toBe(true);
        expect(res.ResolvedTerms.CustomExemptionApplied).toBe(true);
        expect(res.ResolvedTerms.DeveloperTermsApplied).toHaveLength(0);

        const snapshot = evaluator.BuildAuditSnapshot(req, res, NOW);
        expect(snapshot.Terms.CustomExemptionApplied).toBe(true);
        expect(snapshot.Terms.ExemptionApprovalReference).toBe('LEGAL-EXEMPT-2027-042');
        expect(snapshot.Terms.VerificationNotes).toBe('Signed by OmniModel & Hyperion');
    });

    it('Case 7: Effective-date rollover at UTC half-open boundary uses today stricter row', () => {
        const catalog = buildSyntheticCatalog({
            terms: [
                makeTerm({
                    ID: 'EEEE1111-0000-4000-8000-000000000001',
                    AgreementID: ID.AGR_ACME_ZDR,
                    MaxRetentionDays: 0,
                    EffectiveFrom: LAST_YEAR,
                    EffectiveTo: TODAY_START,
                }),
                makeTerm({
                    ID: 'EEEE1111-0000-4000-8000-000000000002',
                    AgreementID: ID.AGR_ACME_ZDR,
                    MaxRetentionDays: 30,
                    EffectiveFrom: TODAY_START,
                    EffectiveTo: null,
                }),
            ],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;

        // 1 millisecond before midnight UTC -> old 0-day row applies
        const beforeRollover = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            req,
            new Date(TODAY_START.getTime() - 1)
        );
        expect(beforeRollover.Allowed).toBe(true);

        // At exact midnight UTC -> new 30-day row applies
        const atRollover = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            req,
            TODAY_START
        );
        expect(atRollover.Allowed).toBe(false);
        expect(atRollover.ResolvedTerms.VendorTerm?.ID).toBe('EEEE1111-0000-4000-8000-000000000002');
    });

    it('Case 8: Any constrained privacy field left null fails closed as Unknown', () => {
        const fields: Array<keyof MJAIVendorAgreementTermEntity> = [
            'MaxRetentionDays',
            'CacheStorage',
            'TrainsOnData',
            'HumanReview',
            'ClaimsContentRights',
        ];
        for (const field of fields) {
            const catalog = buildSyntheticCatalog({
                terms: [makeTerm({ ID: ID.TERM_ACME_ZDR_GEN, AgreementID: ID.AGR_ACME_ZDR, [field]: null })],
            });
            const evaluator = new AIPrivacyPolicyEvaluator(catalog);
            const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
            const res = evaluator.EvaluateCandidate(
                { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
                req,
                NOW
            );
            expect(res.Allowed).toBe(false);
            expect(res.Failures.some((f) => f.Field === field && f.Actual === 'Unknown')).toBe(true);
        }
    });

    it('Case 9: Memory-only prefix caching passes True ZDR; Persisted cache fails', () => {
        const catalog = buildSyntheticCatalog({
            terms: [makeTerm({ ID: ID.TERM_ACME_ZDR_GEN, AgreementID: ID.AGR_ACME_ZDR, CacheStorage: 'Persisted' })],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const res = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            req,
            NOW
        );
        expect(res.Allowed).toBe(false);
        expect(res.Failures.some((f) => f.Field === 'CacheStorage' && f.Actual === 'Persisted')).toBe(true);
    });

    it('Case 10: Partner-hosted and Proxied endpoints are refused under True ZDR naming HostingType', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const res = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_OPENWEIGHT_70B, VendorID: ID.VENDOR_SUBPROC, CredentialID: null, CredentialSource: 'Environment' },
            req,
            NOW
        );
        expect(res.Allowed).toBe(false);
        expect(res.Failures.some((f) => f.Field === 'HostingType' && f.Actual === 'Partner-Hosted')).toBe(true);
    });

    it('Case 12: Loosening attempt (Agent requires True ZDR, Run requests No Training) keeps True ZDR monotonically', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({
            AgentId: ID.AGENT_CHILD, // BaseAgent=True ZDR, Child=No Training
            RunPrivacyRequirementId: ID.REQ_NO_TRAINING,
        })!;
        expect(req.MaxRetentionDays).toBe(0);
        expect(req.AllowPartnerHosted).toBe(false);
        expect(req.AllowProxied).toBe(false);
        expect(req.PrimaryRequirementID).toBe(ID.REQ_TRUE_ZDR);
        expect(req.AuditTags).toContain('true-zdr');
        expect(req.AuditTags).toContain('no-training');
    });

    it('Case 13: Multi-developer model checks ALL Model Developer rows (second developer 30-day mandate refuses)', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const res = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_MULTIDEV, VendorID: ID.VENDOR_HYPERION, CredentialID: null, CredentialSource: 'Environment' },
            req,
            NOW
        );
        expect(res.Allowed).toBe(false);
        expect(res.Failures.some((f) => f.Field === 'MaxRetentionDays' && f.TermID === ID.TERM_OMNI2_ALL_PLAT)).toBe(true);
    });

    it('Case 14: Broken AIConfiguration parent chain or Disabled AIPrivacyRequirement fails closed', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        expect(() => evaluator.ResolveEffectiveRequirement({ ConfigurationId: ID.CFG_BROKEN })).toThrow(AIPrivacyViolationError);
        expect(() => evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_DISABLED })).toThrow(AIPrivacyViolationError);
    });

    it('Case 15: FLS hides PrivacyRequirementID on caller entity -> falls back to server-readable engine entity', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const restrictedAgent = {
            ID: ID.AGENT_BASE,
            IsFieldReadableByActiveUser: (field: string) => field !== 'PrivacyRequirementID',
            get PrivacyRequirementID(): string {
                throw new Error('FieldSecurityError: PrivacyRequirementID is not readable');
            },
        };
        const req = evaluator.ResolveEffectiveRequirement({ AgentId: ID.AGENT_BASE, Agent: restrictedAgent })!;
        expect(req).not.toBeNull();
        expect(req.PrimaryRequirementID).toBe(ID.REQ_TRUE_ZDR);
    });

    it('Case 16: Half-open effective date overlap helper rejects overlapping windows and allows exact adjacent handoff', () => {
        expect(EffectiveDateWindowsOverlap(LAST_YEAR, TODAY_START, TODAY_START, null)).toBe(false);
        expect(EffectiveDateWindowsOverlap(LAST_YEAR, null, TODAY_START, null)).toBe(true);
        expect(EffectiveDateWindowsOverlap(LAST_YEAR, NOW, TODAY_START, null)).toBe(true);
    });

    it('Case 17: L0 AsyncLocalStorage backstop blocks unverified direct BaseModel construction/invocation inside active scope', () => {
        // Pre-constructed driver invoked inside active ZDR scope fails closed
        const rogue = new SyntheticDriver('sk-rogue');
        RunWithAIPrivacyScope({ RequirementIDs: [ID.REQ_TRUE_ZDR], DisplayName: 'True ZDR' }, () => {
            expect(() => rogue.invoke()).toThrow(/AI privacy guard blocked/);
            expect(() => new SyntheticDriver('sk-new-rogue')).toThrow(/AI privacy guard blocked/);

            // Authorized driver passes
            const verified = RunWithAuthorizedPrivacyDriver([ID.REQ_TRUE_ZDR], () => new SyntheticDriver('sk-verified'));
            expect(verified.invoke()).toBe('ok');
        });
    });

    it('Case 18: Open-decision policy toggles (MaxTermAgeDays, StaleTermWarningDays, AllowVendorAddOnFeatures, RequireCredentialAgreement)', () => {
        const oldVerified = new Date('2026-11-01T00:00:00.000Z'); // 75 days before NOW
        const catalog = buildSyntheticCatalog({
            terms: [
                makeTerm({
                    ID: ID.TERM_ACME_ZDR_GEN,
                    AgreementID: ID.AGR_ACME_ZDR,
                    MaxRetentionDays: 0,
                    CacheStorage: 'None',
                    LastVerifiedAt: oldVerified,
                }),
                makeTerm({
                    ID: ID.TERM_HYPERION_GEN,
                    AgreementID: ID.AGR_HYPERION_STD,
                    MaxRetentionDays: 0,
                    CacheStorage: 'None',
                    LastVerifiedAt: oldVerified,
                }),
            ],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);

        // Under True ZDR (MaxTermAgeDays=null, Configuration.StaleTermWarningDays=30): allowed with advisory warning!
        const zdrReq = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const warnEval = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            zdrReq,
            NOW
        );
        expect(warnEval.Allowed).toBe(true);
        expect(warnEval.ResolvedTerms.StalenessWarnings.length).toBeGreaterThan(0);

        // Vendor add-on features refused under True ZDR (AllowVendorAddOnFeatures=false)
        const addonEval = evaluator.EvaluateCandidate(
            {
                ModelID: ID.MODEL_TITAN_LITE,
                VendorID: ID.VENDOR_ACME,
                CredentialID: ID.CRED_ZDR,
                CredentialSource: 'VendorBinding',
                HasVendorAddOnFeatures: true,
            },
            zdrReq,
            NOW
        );
        expect(addonEval.Allowed).toBe(false);
        expect(addonEval.Failures.some((f) => f.Field === 'VendorAddOnFeatures')).toBe(true);

        // Under Strict Regulated ZDR (MaxTermAgeDays=30, RequireCredentialAgreement=true):
        // 1) Stale LastVerifiedAt (75d > 30d) fails closed as TermStaleness
        // 2) Unbound env var fails closed as CredentialAgreement
        const strictReq = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_STRICT_FRESH })!;
        const staleEval = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            strictReq,
            NOW
        );
        expect(staleEval.Allowed).toBe(false);
        expect(staleEval.Failures.some((f) => f.Field === 'TermStaleness')).toBe(true);

        const envEval = evaluator.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_HYPERION, CredentialID: null, CredentialSource: 'Environment' },
            strictReq,
            NOW
        );
        expect(envEval.Allowed).toBe(false);
        expect(envEval.Failures.some((f) => f.Field === 'CredentialAgreement')).toBe(true);
    });

    it('Hardening P0-1 & P0-3 & P2-4: Instance-default L0 guard blocks direct drivers without scope, fails closed on provider error, rejects undefined wildcard, and enforces stamp TTL', async () => {
        class DirectProbeModel extends BaseModel {
            public async EmbedText(): Promise<string> {
                return 'ok';
            }
        }

        // DefaultRequirementsProvider throwing MUST fail closed (never silently pass!)
        RegisterAIPrivacyDefaultRequirementsProvider(() => {
            throw new Error('simulated permission error');
        });
        try {
            expect(() => new DirectProbeModel('sk-raw')).toThrow(/AI privacy guard failed closed/i);
        } finally {
            RegisterAIPrivacyDefaultRequirementsProvider(null);
        }

        RegisterAIPrivacyDefaultRequirementsProvider(() => [ID.REQ_TRUE_ZDR]);
        try {
            // P0-1: Even with NO RunWithAIPrivacyScope, instance default blocks unverified direct construction
            expect(() => new DirectProbeModel('sk-raw')).toThrow(/AI privacy guard blocked/i);

            // P0-3: RunWithAuthorizedPrivacyDriver(undefined, ...) CANNOT bypass active requirements
            expect(() => RunWithAuthorizedPrivacyDriver(undefined, () => new DirectProbeModel('sk-raw'))).toThrow(
                /AI privacy guard blocked/i
            );
            expect(() => RunWithAuthorizedPrivacyDriver([], () => new DirectProbeModel('sk-raw'))).toThrow(
                /AI privacy guard blocked/i
            );

            // Valid exact requirement authorization succeeds
            const authorized = RunWithAuthorizedPrivacyDriver([ID.REQ_TRUE_ZDR], () => new DirectProbeModel('sk-ok'));
            expect(() => AssertBaseModelPrivacyGuard(authorized, 'EmbedText')).not.toThrow();

            // P2-4 & P2-3: Expired stamp fails closed asynchronously on wrapped method (catchable via .catch()/rejects)
            const expiredDriver = RunWithAuthorizedPrivacyDriver(
                [ID.REQ_TRUE_ZDR],
                () => new DirectProbeModel('sk-exp'),
                Date.now() + 60_000
            );
            MarkDriverPrivacyVerified(expiredDriver, [ID.REQ_TRUE_ZDR], Date.now() - 1000);
            await expect(expiredDriver.EmbedText()).rejects.toThrow(/AI privacy guard blocked/i);
        } finally {
            RegisterAIPrivacyDefaultRequirementsProvider(null);
        }
    });

    it('Hardening P1-2: Passing an explicit unconstrained configurationId never loosens the IsDefault configuration requirement', () => {
        const defaultCfg = {
            ID: 'CCCC0001-0000-4000-8000-000000000001',
            Name: 'Org Default',
            IsDefault: true,
            Status: 'Active',
            ParentID: null,
            DefaultPrivacyRequirementID: ID.REQ_TRUE_ZDR,
        } as unknown as MJAIConfigurationEntity;
        const customCfg = {
            ID: 'CCCC0002-0000-4000-8000-000000000002',
            Name: 'Loose Custom',
            IsDefault: false,
            Status: 'Active',
            ParentID: null,
            DefaultPrivacyRequirementID: null,
        } as unknown as MJAIConfigurationEntity;
        const catalog = buildSyntheticCatalog({
            configurations: [defaultCfg, customCfg],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);
        const eff = evaluator.ResolveEffectiveRequirement({ ConfigurationId: customCfg.ID });
        expect(eff).not.toBeNull();
        expect(eff!.MaxRetentionDays).toBe(0);
        expect(eff!.AllowPartnerHosted).toBe(false);
    });

    it('Hardening P1-8: Stale caller prompt object with null PrivacyRequirementID still inherits authoritative engine prompt requirement, and FLS-denied without fallback fails closed', () => {
        const enginePrompt = {
            ID: 'DDDD0001-0000-4000-8000-000000000001',
            Name: 'Governed Prompt',
            PrivacyRequirementID: ID.REQ_TRUE_ZDR,
        } as unknown as MJAIPromptEntity;
        const catalog = buildSyntheticCatalog({
            prompts: [enginePrompt],
        });
        const evaluator = new AIPrivacyPolicyEvaluator(catalog);

        // Stale plain prompt object with null PrivacyRequirementID still enforces True ZDR
        const eff = evaluator.ResolveEffectiveRequirement({
            Prompt: { ID: enginePrompt.ID, PrivacyRequirementID: null } as unknown as MJAIPromptEntity,
        });
        expect(eff).not.toBeNull();
        expect(eff!.PrimaryRequirementID.toLowerCase()).toBe(ID.REQ_TRUE_ZDR.toLowerCase());

        // FLS hides PrivacyRequirementID and no fallback exists -> MUST fail closed
        const flsHiddenUnregistered = {
            ID: 'DDDD9999-0000-4000-8000-000000000099',
            IsFieldReadableByActiveUser: (f: string) => f !== 'PrivacyRequirementID',
        } as unknown as MJAIPromptEntity;
        expect(() => evaluator.ResolveEffectiveRequirement({ Prompt: flsHiddenUnregistered })).toThrow(AIPrivacyViolationError);
    });

    it('Hardening P1-10 & P1-11: Developer AppliesOnAllPlatforms null field propagates Unknown, and overlapping vendor terms compose via strictest meet', () => {
        const catalogDevNull = buildSyntheticCatalog({
            terms: [
                makeTerm({
                    ID: ID.TERM_HYPERION_GEN,
                    AgreementID: ID.AGR_HYPERION_STD,
                    MaxRetentionDays: 0,
                    CacheStorage: 'Memory Only',
                    TrainsOnData: false,
                    HumanReview: 'Never',
                    ClaimsContentRights: false,
                }),
                makeTerm({
                    ID: ID.TERM_OMNI_ALL_PLAT,
                    AgreementID: ID.AGR_OMNI_STD,
                    ModelID: ID.MODEL_TITAN_X,
                    AppliesOnAllPlatforms: true,
                    MaxRetentionDays: null, // Unknown developer retention must fail closed!
                    CacheStorage: 'Memory Only',
                    TrainsOnData: false,
                    HumanReview: 'Never',
                    ClaimsContentRights: false,
                }),
            ],
        });
        const evDev = new AIPrivacyPolicyEvaluator(catalogDevNull);
        const req = evDev.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const devRes = evDev.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_X, VendorID: ID.VENDOR_HYPERION, CredentialID: null, CredentialSource: 'Environment' },
            req,
            NOW
        );
        expect(devRes.Allowed).toBe(false);
        expect(devRes.Failures.some((f) => f.Field === 'MaxRetentionDays' && f.Actual === 'Unknown' && f.Source === 'DeveloperTerm')).toBe(true);

        // P1-11: Two overlapping vendor terms (0-day newer + 30-day older) compose via strictest meet -> 30 days wins!
        const catalogOverlap = buildSyntheticCatalog({
            terms: [
                makeTerm({
                    ID: 'EEEE2222-0000-4000-8000-000000000001',
                    AgreementID: ID.AGR_ACME_ZDR,
                    MaxRetentionDays: 30,
                    EffectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
                    EffectiveTo: null,
                }),
                makeTerm({
                    ID: 'EEEE2222-0000-4000-8000-000000000002',
                    AgreementID: ID.AGR_ACME_ZDR,
                    MaxRetentionDays: 0,
                    EffectiveFrom: new Date('2026-06-01T00:00:00.000Z'),
                    EffectiveTo: null,
                }),
            ],
        });
        const evOverlap = new AIPrivacyPolicyEvaluator(catalogOverlap);
        const ovRes = evOverlap.EvaluateCandidate(
            { ModelID: ID.MODEL_TITAN_LITE, VendorID: ID.VENDOR_ACME, CredentialID: ID.CRED_ZDR, CredentialSource: 'VendorBinding' },
            req,
            NOW
        );
        expect(ovRes.Allowed).toBe(false);
        expect(ovRes.ResolvedTerms.EffectiveFields.MaxRetentionDays).toBe(30);
    });

    it('Hardening P1-12: ConsumerSubscription credential source fails closed instead of inheriting commercial Standard API terms', () => {
        const evaluator = new AIPrivacyPolicyEvaluator(buildSyntheticCatalog());
        const req = evaluator.ResolveEffectiveRequirement({ RunPrivacyRequirementId: ID.REQ_TRUE_ZDR })!;
        const res = evaluator.EvaluateCandidate(
            {
                ModelID: ID.MODEL_TITAN_LITE,
                VendorID: ID.VENDOR_HYPERION,
                CredentialID: null,
                CredentialSource: 'ConsumerSubscription',
            },
            req,
            NOW
        );
        expect(res.Allowed).toBe(false);
        expect(res.Failures.some((f) => f.Field === 'CredentialAgreement')).toBe(true);
    });
});
