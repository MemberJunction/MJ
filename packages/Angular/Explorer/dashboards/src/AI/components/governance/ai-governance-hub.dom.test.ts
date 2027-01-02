import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { of, Subject } from 'rxjs';
import type { RunViewParams } from '@memberjunction/core';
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
    MJRedactionModeEntity,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    MJAlertComponent,
    MJButtonDirective,
    MJDialogActionsComponent,
    MJDialogComponent,
    MJEmptyStateComponent,
    MJFilterChipComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MJPageSearchComponent,
    MJRefreshButtonComponent,
    MJStatBadgeComponent,
    MJSwitchComponent,
    MJViewToggleComponent,
    MjSlidePanelComponent,
} from '@memberjunction/ng-ui-components';
import { MJBadgeComponent } from '@memberjunction/ui-primitives-core/angular';
import {
    CreateFakeProvider,
    query,
    queryAll,
    renderComponentFixture,
    StubLoadingComponent,
} from '@memberjunction/ng-test-utils';
import { AIGovernanceAgreementsComponent } from './ai-governance-agreements.component';
import { AIGovernanceRequirementsComponent } from './ai-governance-requirements.component';
import { AIGovernanceCredentialsComponent } from './ai-governance-credentials.component';
import { AIGovernanceSimulatorComponent } from './ai-governance-simulator.component';
import { AIGovernanceRedactionComponent } from './ai-governance-redaction.component';
import { AIGovernanceAuditComponent } from './ai-governance-audit.component';

const VENDOR_ID = '11111111-1111-4111-8111-111111111111';
const MODEL_ID = '22222222-2222-4222-8222-222222222222';
const MV_ID = '33333333-3333-4333-8333-333333333333';
const AG_ID = '44444444-4444-4444-8444-444444444444';
const TERM_ID = '55555555-5555-4555-8555-555555555555';
const REQ_ZDR_ID = '77777777-7777-4777-8777-777777777777';
const REQ_NOTRAIN_ID = '77777777-7777-4777-8777-777777777778';
const CRED_ID = '66666666-6666-4666-8666-666666666666';

const SHARED_IMPORTS = [
    CommonModule,
    FormsModule,
    StubLoadingComponent,
    MJPageLayoutComponent,
    MJPageHeaderComponent,
    MJPageBodyComponent,
    MJPageSearchComponent,
    MJRefreshButtonComponent,
    MJButtonDirective,
    MJBadgeComponent,
    MJAlertComponent,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJEmptyStateComponent,
    MJFilterChipComponent,
    MJStatBadgeComponent,
    MJSwitchComponent,
    MJViewToggleComponent,
    MjSlidePanelComponent,
];

function createNavServiceStub(): NavigationService {
    const stub: Partial<NavigationService> = {
        QueryParamChanged$: new Subject<never>(),
        ResourceReattached$: new Subject() as NavigationService['ResourceReattached$'],
        ObserveTabQueryParams: () => of({}),
        UpdateTabQueryParams: () => true,
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        OpenEntityRecord: vi.fn(() => 'tab-rec'),
        OpenNavItemByName: vi.fn(async () => 'tab-nav'),
    };
    return stub as NavigationService;
}

function stubAIEngine(hostingType: 'Self-Hosted' | 'Partner-Hosted' = 'Self-Hosted'): AIEngineBase {
    const engine = AIEngineBase.Instance;
    const vendor = { ID: VENDOR_ID, Name: 'Acme Inference' } as MJAIVendorEntity;
    const model = { ID: MODEL_ID, Name: 'Titan-X' } as MJAIModelEntity;
    const mv = {
        ID: MV_ID,
        ModelID: MODEL_ID,
        VendorID: VENDOR_ID,
        Vendor: 'Acme Inference',
        Type: 'Inference Provider',
        DriverClass: 'AcmeLLM',
        Priority: 1,
        Status: 'Active',
        HostingType: hostingType,
    } as unknown as MJAIModelVendorEntity;
    const agreement = {
        ID: AG_ID,
        VendorID: VENDOR_ID,
        Name: 'Acme Enterprise ZDR',
        AgreementType: 'Standard',
        Status: 'Active',
        EffectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        EffectiveTo: null,
        Configuration: JSON.stringify({ ContractReference: 'STD-ZDR-01', RenewalReminderDays: 30 }),
        ConfigurationObject: { ContractReference: 'STD-ZDR-01', RenewalReminderDays: 30 },
    } as unknown as MJAIVendorAgreementEntity;
    const term = {
        ID: TERM_ID,
        AgreementID: AG_ID,
        ModelID: null,
        MaxRetentionDays: 0,
        CacheStorage: 'Memory Only',
        TrainsOnData: false,
        HumanReview: 'Never',
        ClaimsContentRights: false,
        AppliesOnAllPlatforms: false,
        EffectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        EffectiveTo: null,
        LastVerifiedAt: new Date(),
        Configuration: null,
        ConfigurationObject: {},
    } as unknown as MJAIVendorAgreementTermEntity;
    const zdrReq = {
        ID: REQ_ZDR_ID,
        Name: 'True ZDR',
        Description: 'Zero Data Retention',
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
    } as unknown as MJAIPrivacyRequirementEntity;
    const noTrainReq = {
        ID: REQ_NOTRAIN_ID,
        Name: 'No Training',
        Description: 'Prohibit model training',
        Status: 'Active',
        MaxRetentionDays: null,
        MaxCacheStorage: 'Persisted',
        AllowTraining: false,
        MaxHumanReview: 'Allowed',
        AllowContentRights: false,
        AllowPartnerHosted: true,
        AllowProxied: true,
        AllowVendorAddOnFeatures: true,
        RequireCredentialAgreement: false,
        MaxTermAgeDays: null,
        Configuration: JSON.stringify({ StaleTermWarningDays: 180, AuditTag: 'no-training' }),
        ConfigurationObject: { StaleTermWarningDays: 180, AuditTag: 'no-training' },
    } as unknown as MJAIPrivacyRequirementEntity;

    vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue(engine);
    vi.spyOn(engine, 'Config').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'Vendors', 'get').mockReturnValue([vendor] as typeof engine.Vendors);
    vi.spyOn(engine, 'Models', 'get').mockReturnValue([model] as typeof engine.Models);
    vi.spyOn(engine, 'ModelVendors', 'get').mockReturnValue([mv] as typeof engine.ModelVendors);
    vi.spyOn(engine, 'VendorAgreements', 'get').mockReturnValue([agreement] as typeof engine.VendorAgreements);
    vi.spyOn(engine, 'VendorAgreementTerms', 'get').mockReturnValue([term] as typeof engine.VendorAgreementTerms);
    vi.spyOn(engine, 'PrivacyRequirements', 'get').mockReturnValue([zdrReq, noTrainReq] as typeof engine.PrivacyRequirements);
    vi.spyOn(engine, 'VendorAgreementCredentials', 'get').mockReturnValue([] as unknown as MJAIVendorAgreementCredentialEntity[]);
    vi.spyOn(engine, 'Configurations', 'get').mockReturnValue([] as unknown as MJAIConfigurationEntity[]);
    vi.spyOn(engine, 'Agents', 'get').mockReturnValue([] as unknown as MJAIAgentEntity[]);
    vi.spyOn(engine, 'Prompts', 'get').mockReturnValue([] as unknown as MJAIPromptEntity[]);
    vi.spyOn(engine, 'VendorsByID', 'get').mockReturnValue(new Map([[VENDOR_ID, vendor]]));
    vi.spyOn(engine, 'VendorAgreementsByID', 'get').mockReturnValue(new Map([[AG_ID, agreement]]));
    vi.spyOn(engine, 'ActiveStandardAgreementByVendorID', 'get').mockReturnValue(new Map([[VENDOR_ID, agreement]]));
    vi.spyOn(engine, 'ActiveAgreementCredentialByCredentialID', 'get').mockReturnValue(new Map());
    vi.spyOn(engine, 'TermsByAgreementID', 'get').mockReturnValue(new Map([[AG_ID, [term]]]));
    vi.spyOn(engine, 'PrivacyRequirementsByID', 'get').mockReturnValue(
        new Map([
            [REQ_ZDR_ID, zdrReq],
            [REQ_NOTRAIN_ID, noTrainReq],
        ]),
    );
    vi.spyOn(engine, 'ModelDevelopersByModelID', 'get').mockReturnValue(new Map());
    vi.spyOn(engine, 'IsInferenceProvider').mockReturnValue(true);
    vi.spyOn(engine, 'IsModelDeveloper').mockReturnValue(false);
    return engine;
}

describe('AI Governance Hub Resource Components (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders AIGovernanceAgreementsComponent master-detail vendor list, active agreement, and term table', async () => {
        stubAIEngine('Self-Hosted');
        const fixture = renderComponentFixture(AIGovernanceAgreementsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceAgreementsComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: CreateFakeProvider() },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.SelectedVendor?.Name).toBe('Acme Inference');
        expect(fixture.componentInstance.SelectedAgreement?.Name).toBe('Acme Enterprise ZDR');
        expect(fixture.componentInstance.SelectedAgreementTerms.length).toBe(1);
        expect(fixture.nativeElement.textContent).toContain('Acme Inference');
        expect(fixture.nativeElement.textContent).toContain('0 days (ZDR)');
    });

    it('renders AIGovernanceRequirementsComponent cards and live Monotonic Lattice Join visualizer', async () => {
        stubAIEngine('Self-Hosted');
        const fixture = renderComponentFixture(AIGovernanceRequirementsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceRequirementsComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: CreateFakeProvider() },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.Requirements.length).toBe(2);
        // Demo joins No Training (Config) ⊔ True ZDR (Agent) -> strictest wins (0 days retention, no training)
        expect(fixture.componentInstance.DemoEffective?.MaxRetentionDays).toBe(0);
        expect(fixture.componentInstance.DemoEffective?.AllowTraining).toBe(false);
        expect(fixture.nativeElement.textContent).toContain('True ZDR');
        expect(fixture.nativeElement.textContent).toContain('No Training');
    });

    it('renders AIGovernanceCredentialsComponent with optional-credentials env-var transparency alert', async () => {
        stubAIEngine('Self-Hosted');
        const provider = CreateFakeProvider({
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Credentials') {
                    return [{ ID: CRED_ID, Name: 'Acme Prod Key', Description: 'Prod API Key' }];
                }
                return [];
            },
        });
        const fixture = renderComponentFixture(AIGovernanceCredentialsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceCredentialsComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(query(fixture, 'mj-alert')).not.toBeNull();
        expect(fixture.nativeElement.textContent).toContain('Agreements & Credentials Are Optional');
        expect(fixture.componentInstance.UnlinkedCredentials.length).toBe(1);
    });

    it('renders AIGovernanceSimulatorComponent running live AIPrivacyPolicyEvaluator (Allowed vs Refused + Remediation)', async () => {
        stubAIEngine('Self-Hosted');
        const provider = CreateFakeProvider({ runViewResults: () => [] });
        const fixture = renderComponentFixture(AIGovernanceSimulatorComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceSimulatorComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.Report?.Allowed).toBe(true);
        expect(fixture.componentInstance.Report?.Steps.length).toBe(6);
        expect(fixture.nativeElement.textContent).toContain('EXECUTION ALLOWED');

        // Enable provider add-on feature while True ZDR disallows add-ons -> live refusal + remediation hint
        fixture.componentInstance.HasVendorAddOnFeatures = true;
        fixture.componentInstance.RunSimulation();
        fixture.detectChanges();

        expect(fixture.componentInstance.Report?.Allowed).toBe(false);
        expect(fixture.componentInstance.Report?.RemediationHints.some((h) => h.Field === 'VendorAddOnFeatures')).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('REFUSED');
    });

    it('renders AIGovernanceRedactionComponent listing MJ: Redaction Modes', async () => {
        const provider = CreateFakeProvider({
            runViewResults: () => [
                {
                    ID: 'RM-1',
                    Name: 'Tokenized Placeholder',
                    Description: 'Replaces PII with deterministic reversible tokens',
                    DriverClass: 'TokenizedRedactionDriver',
                    IsReversible: true,
                    IsBuiltIn: true,
                    Status: 'Active',
                } as unknown as MJRedactionModeEntity,
            ],
        });
        const fixture = renderComponentFixture(AIGovernanceRedactionComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceRedactionComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.Modes.length).toBe(1);
        expect(fixture.nativeElement.textContent).toContain('Tokenized Placeholder');
        expect(fixture.nativeElement.textContent).toContain('Reversible');
    });

    it('renders AIGovernanceAuditComponent inspecting PrivacyEvaluationJSON rows', async () => {
        stubAIEngine('Self-Hosted');
        const snapshot = JSON.stringify({
            EvaluatedAtUtc: '2027-06-15T12:00:00.000Z',
            Allowed: true,
            RequirementDisplayName: 'True ZDR',
            RequirementIDs: [REQ_ZDR_ID],
            AuditTags: ['true-zdr'],
            Endpoint: {
                ModelID: MODEL_ID,
                ModelName: 'Titan-X',
                VendorID: VENDOR_ID,
                VendorName: 'Acme Inference',
                HostingType: 'Self-Hosted',
            },
            Credential: { Source: 'Environment', CredentialID: null },
            Agreement: { ID: AG_ID, Name: 'Acme Enterprise ZDR', AgreementType: 'Standard' },
            Terms: { VendorAgreementTermID: TERM_ID, DeveloperAgreementTermIDs: [], CustomExemptionApplied: false },
            Failures: [],
            StalenessWarnings: [],
        });

        const provider = CreateFakeProvider({
            runViewResults: () => [
                {
                    ID: 'PR-101',
                    RunAt: '2027-06-15T12:00:00.000Z',
                    Model: 'Titan-X',
                    Vendor: 'Acme Inference',
                    Prompt: 'Clinical Summary',
                    PrivacyRequirementID: REQ_ZDR_ID,
                    VendorAgreementTermID: TERM_ID,
                    PrivacyEvaluationJSON: snapshot,
                    Success: true,
                },
            ],
        });
        const fixture = renderComponentFixture(AIGovernanceAuditComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceAuditComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.AuditRows.length).toBe(1);
        expect(fixture.componentInstance.AuditRows[0].Outcome).toBe('Allowed');
        expect(queryAll(fixture, 'tbody tr').length).toBe(1);
        expect(fixture.nativeElement.textContent).toContain('Clinical Summary');
    });
});
