import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { of, Subject } from 'rxjs';
import type { IMetadataProvider, RunViewParams, TransactionGroupBase } from '@memberjunction/core';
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
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    MJAlertComponent,
    MJButtonDirective,
    MJConfirmService,
    MJDialogActionsComponent,
    MJDialogComponent,
    MJEmptyStateComponent,
    MJFilterChipComponent,
    MJPageBodyInteriorComponent,
    MJPageHeaderInteriorComponent,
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
const LINK_ID = '88888888-8888-4888-8888-888888888888';

const SHARED_IMPORTS = [
    CommonModule,
    FormsModule,
    StubLoadingComponent,
    MJPageHeaderInteriorComponent,
    MJPageBodyInteriorComponent,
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

function createConfirmStub(result: boolean = true): { service: MJConfirmService; confirmSpy: ReturnType<typeof vi.fn> } {
    const confirmSpy = vi.fn(async () => result);
    return {
        service: { Confirm: confirmSpy } as unknown as MJConfirmService,
        confirmSpy,
    };
}

interface StubEngineFixtures {
    engine: AIEngineBase;
    agreement: MJAIVendorAgreementEntity;
    term: MJAIVendorAgreementTermEntity;
    link: MJAIVendorAgreementCredentialEntity;
}

function stubAIEngine(options: {
    hostingType?: 'Self-Hosted' | 'Partner-Hosted';
    includeModels?: boolean;
    agreementStatus?: 'Draft' | 'Active' | 'Ended';
    futureLinkEffectiveFrom?: Date | null;
} = {}): StubEngineFixtures {
    const hostingType = options.hostingType ?? 'Self-Hosted';
    const includeModels = options.includeModels ?? true;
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
    } as MJAIModelVendorEntity;
    const agreement = {
        ID: AG_ID,
        VendorID: VENDOR_ID,
        Name: 'Acme Enterprise ZDR',
        AgreementType: 'Standard',
        Status: options.agreementStatus ?? 'Active',
        EffectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        EffectiveTo: null,
        Configuration: JSON.stringify({ ContractReference: 'STD-ZDR-01', RenewalReminderDays: 30, CustomNote: 'preserve-me' }),
        ConfigurationObject: { ContractReference: 'STD-ZDR-01', RenewalReminderDays: 30 },
    } as MJAIVendorAgreementEntity;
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
    } as MJAIVendorAgreementTermEntity;
    const link = {
        ID: LINK_ID,
        CredentialID: CRED_ID,
        AgreementID: AG_ID,
        Status: 'Active',
        EffectiveFrom: options.futureLinkEffectiveFrom ?? new Date('2026-01-01T00:00:00.000Z'),
        EffectiveTo: null,
    } as MJAIVendorAgreementCredentialEntity;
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
    } as MJAIPrivacyRequirementEntity;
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
    } as MJAIPrivacyRequirementEntity;

    vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue(engine);
    vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
    vi.spyOn(engine, 'Vendors', 'get').mockReturnValue([vendor] as typeof engine.Vendors);
    vi.spyOn(engine, 'Models', 'get').mockReturnValue((includeModels ? [model] : []) as typeof engine.Models);
    vi.spyOn(engine, 'ModelVendors', 'get').mockReturnValue((includeModels ? [mv] : []) as typeof engine.ModelVendors);
    vi.spyOn(engine, 'VendorAgreements', 'get').mockReturnValue([agreement] as typeof engine.VendorAgreements);
    vi.spyOn(engine, 'VendorAgreementTerms', 'get').mockReturnValue([term] as typeof engine.VendorAgreementTerms);
    vi.spyOn(engine, 'PrivacyRequirements', 'get').mockReturnValue([zdrReq, noTrainReq] as typeof engine.PrivacyRequirements);
    vi.spyOn(engine, 'VendorAgreementCredentials', 'get').mockReturnValue(
        options.futureLinkEffectiveFrom ? [link] : [],
    );
    vi.spyOn(engine, 'Configurations', 'get').mockReturnValue([] as MJAIConfigurationEntity[]);
    vi.spyOn(engine, 'Agents', 'get').mockReturnValue([] as MJAIAgentEntity[]);
    vi.spyOn(engine, 'Prompts', 'get').mockReturnValue([] as MJAIPromptEntity[]);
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
    return { engine, agreement, term, link };
}

describe('AI Governance Hub Resource Components (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders AIGovernanceAgreementsComponent with interior chrome, rolls over terms atomically in TransactionGroup without mutating engine cache, and confirms Verify Terms', async () => {
        const { term } = stubAIEngine();
        const confirm = createConfirmStub(true);

        const savedEntities: Array<Record<string, unknown>> = [];
        const submitSpy = vi.fn(async () => true);
        const fakeTg = { Submit: submitSpy } as unknown as TransactionGroupBase;
        const provider = Object.assign(CreateFakeProvider(), {
            CreateTransactionGroup: vi.fn(async () => fakeTg),
            GetEntityObject: vi.fn(async () => {
                const draft: Record<string, unknown> = {
                    ID: '',
                    Load: vi.fn(async (id: string) => {
                        draft['ID'] = id;
                        return true;
                    }),
                    Save: vi.fn(async () => {
                        savedEntities.push({ ...draft });
                        return true;
                    }),
                };
                return draft;
            }) as unknown as IMetadataProvider['GetEntityObject'],
        });

        const fixture = renderComponentFixture(AIGovernanceAgreementsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceAgreementsComponent],
            providers: [
                { provide: NavigationService, useValue: createNavServiceStub() },
                { provide: MJConfirmService, useValue: confirm.service },
            ],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(query(fixture, 'mj-page-header-interior')).not.toBeNull();
        expect(fixture.componentInstance.SelectedVendor?.Name).toBe('Acme Inference');
        expect(fixture.componentInstance.SelectedAgreement?.Name).toBe('Acme Enterprise ZDR');

        // Default rollover EffectiveFrom is UTC datetime-local in the future (never midnight in the past)
        fixture.componentInstance.OpenTermRolloverDialog();
        expect(fixture.componentInstance.TermRolloverDraft.EffectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
        await fixture.componentInstance.SaveNewTermVersion();

        // Atomic TransactionGroup submitted once with 2 fresh entity saves (prior closed + new inserted),
        // and the cached engine term instance was NEVER mutated in place.
        expect(submitSpy).toHaveBeenCalledTimes(1);
        expect(savedEntities.length).toBe(2);
        expect(term.EffectiveTo).toBeNull();

        // VerifyActiveTerms requires human confirmation via MJConfirmService
        await fixture.componentInstance.VerifyActiveTerms();
        expect(confirm.confirmSpy).toHaveBeenCalledTimes(1);
        expect(submitSpy).toHaveBeenCalledTimes(2);
    });

    it('aborts TransactionGroup and NEVER calls Submit when successor Save() returns false during term rollover', async () => {
        stubAIEngine();
        const confirm = createConfirmStub(true);
        const notifySpy = vi.fn();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
            CreateSimpleNotification: notifySpy,
        } as unknown as MJNotificationService);

        const submitSpy = vi.fn(async () => true);
        const abortSpy = vi.fn();
        const fakeTg = { Submit: submitSpy, Abort: abortSpy } as unknown as TransactionGroupBase;
        let saveCall = 0;
        const provider = Object.assign(CreateFakeProvider(), {
            CreateTransactionGroup: vi.fn(async () => fakeTg),
            GetEntityObject: vi.fn(async () => {
                const draft: Record<string, unknown> = {
                    ID: '',
                    LatestResult: { CompleteMessage: 'Effective date window overlaps existing term row' },
                    Load: vi.fn(async (id: string) => {
                        draft['ID'] = id;
                        return true;
                    }),
                    Save: vi.fn(async () => {
                        saveCall++;
                        // Prior close succeeds (call 1), new successor fails validation (call 2)
                        return saveCall === 1;
                    }),
                };
                return draft;
            }) as unknown as IMetadataProvider['GetEntityObject'],
        });

        const fixture = renderComponentFixture(AIGovernanceAgreementsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceAgreementsComponent],
            providers: [
                { provide: NavigationService, useValue: createNavServiceStub() },
                { provide: MJConfirmService, useValue: confirm.service },
            ],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();

        fixture.componentInstance.OpenTermRolloverDialog();
        // Also verify datetime-local strings with seconds parse cleanly
        fixture.componentInstance.TermRolloverDraft.EffectiveFrom = '2028-06-15T12:34:56';
        fixture.componentInstance.OnRolloverEffectiveFromChange();
        await fixture.componentInstance.SaveNewTermVersion();

        expect(saveCall).toBe(2);
        expect(abortSpy).toHaveBeenCalledTimes(1);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(notifySpy).toHaveBeenCalledWith(
            expect.stringContaining('overlaps existing term row'),
            'error',
            5000,
        );
    });

    it('persists AgreementType edits on Draft agreements while preserving unknown ConfigurationObject keys', async () => {
        const { agreement } = stubAIEngine({ agreementStatus: 'Draft' });
        const confirm = createConfirmStub(true);

        const loadedDraft: Record<string, unknown> = {
            ID: AG_ID,
            VendorID: VENDOR_ID,
            Status: 'Draft',
            AgreementType: 'Standard',
            Configuration: JSON.stringify({ ContractReference: 'STD-ZDR-01', UnknownExtraKey: 'keep-me' }),
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const provider = Object.assign(CreateFakeProvider(), {
            GetEntityObject: vi.fn(async () => loadedDraft) as unknown as IMetadataProvider['GetEntityObject'],
        });

        const fixture = renderComponentFixture(AIGovernanceAgreementsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceAgreementsComponent],
            providers: [
                { provide: NavigationService, useValue: createNavServiceStub() },
                { provide: MJConfirmService, useValue: confirm.service },
            ],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();

        fixture.componentInstance.OpenEditAgreementDialog(agreement);
        expect(fixture.componentInstance.AgreementDraft.OriginalStatus).toBe('Draft');
        fixture.componentInstance.AgreementDraft.AgreementType = 'Custom';
        await fixture.componentInstance.SaveAgreementDraft();

        expect(loadedDraft['AgreementType']).toBe('Custom');
        expect((loadedDraft['ConfigurationObject'] as Record<string, unknown>)['UnknownExtraKey']).toBe('keep-me');
    });

    it('renders AIGovernanceRequirementsComponent cards and live Monotonic Lattice Join visualizer', async () => {
        stubAIEngine();
        const fixture = renderComponentFixture(AIGovernanceRequirementsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceRequirementsComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: CreateFakeProvider() },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(query(fixture, 'mj-page-header-interior')).not.toBeNull();
        expect(fixture.componentInstance.Requirements.length).toBe(2);
        expect(fixture.componentInstance.DemoEffective?.MaxRetentionDays).toBe(0);
        expect(fixture.componentInstance.DemoEffective?.AllowTraining).toBe(false);
        expect(fixture.nativeElement.textContent).toContain('True ZDR');
        expect(fixture.nativeElement.textContent).toContain('No Training');
    });

    it('renders AIGovernanceCredentialsComponent with optional banner, confirms EndLink, and respects future EffectiveFrom CHECK', async () => {
        const futureStart = new Date(Date.now() + 86_400_000 * 7);
        const { link } = stubAIEngine({ futureLinkEffectiveFrom: futureStart });
        const confirm = createConfirmStub(true);

        const freshLinkRecord: Record<string, unknown> = {
            ID: LINK_ID,
            Status: 'Active',
            EffectiveFrom: futureStart,
            EffectiveTo: null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const provider = Object.assign(
            CreateFakeProvider({
                runViewResults: (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: Credentials') {
                        return [{ ID: CRED_ID, Name: 'Acme Prod Key', Description: 'Prod API Key' }];
                    }
                    return [];
                },
            }),
            {
                GetEntityObject: vi.fn(async () => freshLinkRecord) as unknown as IMetadataProvider['GetEntityObject'],
            },
        );

        const fixture = renderComponentFixture(AIGovernanceCredentialsComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceCredentialsComponent],
            providers: [
                { provide: NavigationService, useValue: createNavServiceStub() },
                { provide: MJConfirmService, useValue: confirm.service },
            ],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(query(fixture, 'mj-page-header-interior')).not.toBeNull();
        expect(query(fixture, 'mj-alert')).not.toBeNull();
        expect(fixture.nativeElement.textContent).toContain('Agreements & Credentials Are Optional');

        await fixture.componentInstance.EndLink(link);
        expect(confirm.confirmSpy).toHaveBeenCalledTimes(1);
        expect(freshLinkRecord['Status']).toBe('Ended');
        // Future EffectiveFrom must NOT set EffectiveTo <= EffectiveFrom
        expect(freshLinkRecord['EffectiveTo']).toBeNull();
        // Engine cached link instance untouched
        expect(link.Status).toBe('Active');
    });

    it('renders AIGovernanceSimulatorComponent running live AIPrivacyPolicyEvaluator and refuses incomplete input when policy is active without a model', async () => {
        stubAIEngine();
        const provider = CreateFakeProvider({ runViewResults: () => [] });
        const fixture = renderComponentFixture(AIGovernanceSimulatorComponent, {
            imports: SHARED_IMPORTS,
            declarations: [AIGovernanceSimulatorComponent],
            providers: [{ provide: NavigationService, useValue: createNavServiceStub() }],
            inputs: { Provider: provider },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(query(fixture, 'mj-page-header-interior')).not.toBeNull();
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

        // Clear selected model while policy stays attached -> MUST report Incomplete Input (Allowed: false), NEVER Fast Path!
        fixture.componentInstance.SelectedModelId = '';
        fixture.componentInstance.RunSimulation();
        fixture.detectChanges();
        expect(fixture.componentInstance.Report?.Allowed).toBe(false);
        expect(fixture.componentInstance.Report?.FastPathNoPolicy).toBe(false);
        expect(fixture.componentInstance.Report?.VerdictLabel).toContain('INCOMPLETE INPUT');
    });

    it('renders AIGovernanceRedactionComponent listing MJ: Redaction Modes with interior chrome', async () => {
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
                } as MJRedactionModeEntity,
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

        expect(query(fixture, 'mj-page-header-interior')).not.toBeNull();
        expect(fixture.componentInstance.Modes.length).toBe(1);
        expect(fixture.nativeElement.textContent).toContain('Tokenized Placeholder');
        expect(fixture.nativeElement.textContent).toContain('Reversible');
    });

    it('renders AIGovernanceAuditComponent inspecting PrivacyEvaluationJSON rows with TotalAuditCount pagination transparency', async () => {
        stubAIEngine();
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

        expect(query(fixture, 'mj-page-header-interior')).not.toBeNull();
        expect(fixture.componentInstance.AuditRows.length).toBe(1);
        expect(fixture.componentInstance.TotalAuditCount).toBe(1);
        expect(fixture.componentInstance.AuditRows[0].Outcome).toBe('Allowed');
        expect(queryAll(fixture, 'tbody tr').length).toBe(1);
        expect(fixture.nativeElement.textContent).toContain('Clinical Summary');
    });
});
