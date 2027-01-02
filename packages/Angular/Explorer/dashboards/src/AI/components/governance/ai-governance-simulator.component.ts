import { Component, OnInit, AfterViewInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { RunView } from '@memberjunction/core';
import {
    MJAIAgentEntity,
    MJAIConfigurationEntity,
    MJAIModelVendorEntity,
    MJAIPrivacyRequirementEntity,
    MJAIPromptEntity,
    ResourceData,
} from '@memberjunction/core-entities';
import {
    AIEngineBase,
    PrivacyCredentialSource,
} from '@memberjunction/ai-engine-base';
import { MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BuildGovernanceAgentContext,
    BuildIncompleteSimulationReport,
    BuildPolicySimulationReport,
    DataClassificationPreset,
    EvaluateModelEndpointsPosture,
    PolicySimulationReport,
    SIMULATOR_CLASSIFICATION_PRESETS,
    SimulatorCredentialMode,
    SimulatorRemediationHint,
} from '../../governance/ai-governance-core';
import { ValidateStringParam } from '../../../shared/agent-tool-validation';

interface SimulatorCredentialOption {
    ID: string;
    Name: string;
}

/**
 * Govern → Live 6-Step Policy Simulator.
 *
 * Executes the real `AIEngineBase.PrivacyEvaluator` (`AIPrivacyPolicyEvaluator`) live in the
 * browser against the organization's actual agreements, terms, privacy requirements, models,
 * inference endpoints, and credential bindings. Zero side effects — never executes a model call.
 *
 * 🚨 SAFETY BOUNDARY: Purely read-only simulation; exposes zero mutation or execution tools.
 */
@RegisterClass(BaseResourceComponent, 'AIGovernanceSimulatorResource')
@Component({
    standalone: false,
    selector: 'mj-ai-governance-simulator',
    templateUrl: './ai-governance-simulator.component.html',
    styleUrls: ['./ai-governance-shared.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIGovernanceSimulatorComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    public IsLoading = false;
    public LoadError: string | null = null;
    public readonly Presets: ReadonlyArray<DataClassificationPreset> = SIMULATOR_CLASSIFICATION_PRESETS;
    public ActivePresetKey: string | null = null;

    // Scenario inputs
    public SelectedConfigurationId = '';
    public SelectedAgentId = '';
    public SelectedPromptId = '';
    public SelectedRequirementId = '';
    public SelectedModelId = '';
    public SelectedModelVendorId = '';
    public CredentialMode: SimulatorCredentialMode = 'env-var';
    public SelectedCredentialId = '';
    public AsOfDate = new Date().toISOString().slice(0, 10);
    public HasVendorAddOnFeatures = false;

    public CredentialOptions: SimulatorCredentialOption[] = [];
    public Report: PolicySimulationReport | null = null;

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Policy Simulator';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-play';
    }

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        await this.LoadData(false);
        this.applyIncomingParams();
        this.RunSimulation();
        this.NotifyLoadComplete();
    }

    public ngAfterViewInit(): void {
        this.publishAgentContext();
    }

    public override ngOnDestroy(): void {
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyParamsObject(params);
        this.RunSimulation();
        this.cdr.markForCheck();
    }

    public ApplyNavigationConfig(config: Record<string, unknown>): void {
        const reqId = typeof config['initialRequirementId'] === 'string'
            ? config['initialRequirementId']
            : typeof config['requirementId'] === 'string'
              ? config['requirementId']
              : '';
        const modelId = typeof config['initialModelId'] === 'string'
            ? config['initialModelId']
            : typeof config['modelId'] === 'string'
              ? config['modelId']
              : '';
        const modelVendorId = typeof config['initialModelVendorId'] === 'string'
            ? config['initialModelVendorId']
            : typeof config['modelVendorId'] === 'string'
              ? config['modelVendorId']
              : '';
        const agentId = typeof config['agentId'] === 'string' ? config['agentId'] : '';
        const promptId = typeof config['promptId'] === 'string' ? config['promptId'] : '';
        if (reqId) this.SelectedRequirementId = reqId;
        if (agentId) this.SelectedAgentId = agentId;
        if (promptId) this.SelectedPromptId = promptId;
        if (modelId) {
            this.SelectedModelId = modelId;
            this.syncEndpointForSelectedModel(modelVendorId);
        }
        this.RunSimulation();
        this.cdr.markForCheck();
    }

    public get Engine(): AIEngineBase {
        return (AIEngineBase.GetProviderInstance<AIEngineBase>(this.ProviderToUse, AIEngineBase) as AIEngineBase | undefined) ?? AIEngineBase.Instance;
    }

    public get Models(): MJAIModelEntityExtended[] {
        return [...this.Engine.Models].sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
    }

    public get Configurations(): MJAIConfigurationEntity[] {
        return [...this.Engine.Configurations].sort((a, b) => a.Name.localeCompare(b.Name));
    }

    public get Agents(): MJAIAgentEntity[] {
        return [...this.Engine.Agents].sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
    }

    public get Prompts(): MJAIPromptEntity[] {
        return [...this.Engine.Prompts].sort((a, b) => a.Name.localeCompare(b.Name));
    }

    public get Requirements(): MJAIPrivacyRequirementEntity[] {
        return [...this.Engine.PrivacyRequirements].sort((a, b) => a.Name.localeCompare(b.Name));
    }

    public get EndpointsForSelectedModel(): MJAIModelVendorEntity[] {
        if (!this.SelectedModelId) return [];
        return this.Engine.ModelVendors
            .filter((mv) => UUIDsEqual(mv.ModelID, this.SelectedModelId) && this.Engine.IsInferenceProvider(mv))
            .sort((a, b) => (a.Priority ?? 999) - (b.Priority ?? 999));
    }

    public async LoadData(forceRefresh: boolean = false): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            await this.Engine.Config(forceRefresh, this.ProviderToUse.CurrentUser, this.ProviderToUse);
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const credRes = await rv.RunView<SimulatorCredentialOption>({
                EntityName: 'MJ: Credentials',
                Fields: ['ID', 'Name'],
                OrderBy: 'Name ASC',
                ResultType: 'simple',
            });
            if (credRes.Success) {
                this.CredentialOptions = credRes.Results ?? [];
            }

            if (!this.SelectedModelId && this.Models.length > 0) {
                const inferenceModelIds = new UUIDSet(
                    this.Engine.ModelVendors
                        .filter((mv) => this.Engine.IsInferenceProvider(mv))
                        .map((mv) => mv.ModelID),
                );
                const withEndpoint = this.Models.find((m) => inferenceModelIds.Has(m.ID));
                this.SelectedModelId = (withEndpoint ?? this.Models[0]).ID;
            }
            this.syncEndpointForSelectedModel();
            if (!this.SelectedRequirementId) {
                const zdr = this.Requirements.find((r) => r.Status === 'Active' && r.Name.toLowerCase().includes('zdr'));
                this.SelectedRequirementId = zdr?.ID ?? this.Requirements[0]?.ID ?? '';
            }
            this.RunSimulation();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : 'Failed to initialize policy simulator.';
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public ApplyPreset(preset: DataClassificationPreset): void {
        this.ActivePresetKey = preset.Key;
        this.SelectedConfigurationId = '';
        this.SelectedAgentId = '';
        this.SelectedPromptId = '';
        this.CredentialMode = preset.CredentialMode;
        this.HasVendorAddOnFeatures = preset.IncludeVendorAddOn;

        if (preset.PreferredRequirementNames.length === 0) {
            this.SelectedRequirementId = '';
        } else {
            const matched = preset.PreferredRequirementNames
                .map((name) => this.Requirements.find((r) => r.Name.toLowerCase() === name.toLowerCase() && r.Status === 'Active'))
                .find((r): r is MJAIPrivacyRequirementEntity => Boolean(r));
            this.SelectedRequirementId = matched?.ID ?? this.Requirements.find((r) => r.Status === 'Active')?.ID ?? '';
        }

        if (this.CredentialMode === 'linked' && !this.SelectedCredentialId) {
            const firstLinked = this.Engine.VendorAgreementCredentials.find((c) => c.Status === 'Active');
            this.SelectedCredentialId = firstLinked?.CredentialID ?? this.CredentialOptions[0]?.ID ?? '';
        }

        this.RunSimulation();
    }

    public OnModelChanged(): void {
        this.ActivePresetKey = null;
        this.syncEndpointForSelectedModel();
        this.RunSimulation();
    }

    public OnInputChanged(): void {
        this.ActivePresetKey = null;
        this.RunSimulation();
    }

    public RunSimulation(): void {
        const model = this.Models.find((m) => UUIDsEqual(m.ID, this.SelectedModelId)) ?? null;
        const endpoint = this.EndpointsForSelectedModel.find((e) => UUIDsEqual(e.ID, this.SelectedModelVendorId)) ?? null;
        const asOfUtc = this.AsOfDate ? new Date(`${this.AsOfDate}T12:00:00Z`) : new Date();
        const credentialSource = this.mapCredentialSource(this.CredentialMode);
        const credentialId = this.CredentialMode === 'linked' ? this.SelectedCredentialId || null : null;

        let effectiveReq = null;
        let configErr: string | null = null;
        try {
            const selectedPrompt = this.SelectedPromptId
                ? this.Engine.Prompts.find((p) => UUIDsEqual(p.ID, this.SelectedPromptId)) ?? null
                : null;
            effectiveReq = this.Engine.PrivacyEvaluator.ResolveEffectiveRequirement({
                ConfigurationId: this.SelectedConfigurationId || null,
                AgentId: this.SelectedAgentId || null,
                Prompt: selectedPrompt,
                RunPrivacyRequirementId: this.SelectedRequirementId || null,
            });
        } catch (err) {
            configErr = err instanceof Error ? err.message : String(err);
        }

        const credByVendor = new UUIDMap<string>();
        if (credentialId && endpoint) {
            credByVendor.Set(endpoint.VendorID, credentialId);
        }
        const failoverCandidates = model
            ? EvaluateModelEndpointsPosture(
                  model.ID,
                  model.Name,
                  this.Engine,
                  this.Engine.PrivacyEvaluator,
                  effectiveReq,
                  asOfUtc,
                  credByVendor,
                  this.HasVendorAddOnFeatures,
              )
            : [];

        if (configErr) {
            this.Report = BuildPolicySimulationReport(
                null,
                null,
                credentialSource,
                asOfUtc,
                failoverCandidates,
                configErr,
            );
            this.publishAgentContext();
            this.cdr.markForCheck();
            return;
        }

        if (!effectiveReq) {
            this.Report = BuildPolicySimulationReport(null, null, credentialSource, asOfUtc, failoverCandidates);
            this.publishAgentContext();
            this.cdr.markForCheck();
            return;
        }

        if (!model) {
            this.Report = BuildIncompleteSimulationReport(
                effectiveReq,
                'Select an AI Model to run the 6-step privacy evaluation against the active policy.',
            );
            this.publishAgentContext();
            this.cdr.markForCheck();
            return;
        }

        const evaluation = this.Engine.PrivacyEvaluator.EvaluateCandidate(
            {
                ModelID: model.ID,
                ModelName: model.Name,
                VendorID: endpoint?.VendorID ?? null,
                VendorName: endpoint?.Vendor ?? undefined,
                ModelVendorID: endpoint?.ID ?? null,
                ModelVendor: endpoint,
                DriverClass: endpoint?.DriverClass ?? undefined,
                CredentialID: credentialId,
                CredentialSource: credentialSource,
                HasVendorAddOnFeatures: this.HasVendorAddOnFeatures,
            },
            effectiveReq,
            asOfUtc,
        );

        this.Report = BuildPolicySimulationReport(
            evaluation,
            effectiveReq,
            credentialSource,
            asOfUtc,
            failoverCandidates,
        );
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public FollowRemediation(hint: SimulatorRemediationHint): void {
        if (hint.TargetTab === 'Govern') {
            const cfg = this.Data?.Configuration as { navigateToAISection?: (id: string) => void } | undefined;
            if (typeof cfg?.navigateToAISection === 'function') {
                cfg.navigateToAISection(hint.TargetSection);
                return;
            }
        }
        const params = { section: hint.TargetSection };
        void this.navigationService.OpenNavItemByName(hint.TargetTab, params, undefined, { queryParams: params });
    }

    public GetEndpointLabel(mv: MJAIModelVendorEntity): string {
        const vendorName = this.Engine.Vendors.find((v) => UUIDsEqual(v.ID, mv.VendorID))?.Name ?? mv.Vendor ?? 'Vendor';
        return `${vendorName} (P${mv.Priority ?? 1} · ${mv.HostingType ?? 'Unknown'})`;
    }

    private syncEndpointForSelectedModel(preferredModelVendorId?: string): void {
        const endpoints = this.EndpointsForSelectedModel;
        if (preferredModelVendorId) {
            const match = endpoints.find((e) => UUIDsEqual(e.ID, preferredModelVendorId));
            if (match) {
                this.SelectedModelVendorId = match.ID;
                return;
            }
        }
        if (!endpoints.some((e) => UUIDsEqual(e.ID, this.SelectedModelVendorId))) {
            this.SelectedModelVendorId = endpoints[0]?.ID ?? '';
        }
    }

    private mapCredentialSource(mode: SimulatorCredentialMode): PrivacyCredentialSource {
        switch (mode) {
            case 'linked':
                return 'VendorBinding';
            case 'keyless':
                return 'Keyless';
            case 'consumer-subscription':
                return 'ConsumerSubscription';
            default:
                return 'Environment';
        }
    }

    private applyIncomingParams(): void {
        this.applyParamsObject(this.GetQueryParams());
        const cfg = this.Data?.Configuration as Record<string, unknown> | undefined;
        if (cfg) {
            this.ApplyNavigationConfig(cfg);
        }
    }

    private applyParamsObject(params: Record<string, string>): void {
        if (params['requirementId']) this.SelectedRequirementId = params['requirementId'];
        if (params['modelId']) {
            this.SelectedModelId = params['modelId'];
            this.syncEndpointForSelectedModel(params['modelVendorId']);
        }
        if (params['agentId']) this.SelectedAgentId = params['agentId'];
        if (params['promptId']) this.SelectedPromptId = params['promptId'];
    }

    public RepublishAgentContext(): void {
        this.publishAgentContext();
    }

    private publishAgentContext(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentContext(
            this,
            BuildGovernanceAgentContext({
                Surface: 'AI Governance — Live 6-Step Policy Simulator',
                ActiveSection: 'simulator',
                ItemCount: this.Report?.Steps.length ?? 0,
                Extras: {
                    Verdict: this.Report?.VerdictLabel ?? 'Pending',
                    Allowed: this.Report?.Allowed ?? null,
                    EffectivePolicy: this.Report?.EffectiveRequirement?.DisplayName ?? 'None',
                    FailureCount: this.Report?.Evaluation?.Failures.length ?? 0,
                },
            }),
        );
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'ApplyPolicySimulationPreset',
                Description: 'Run a read-only Policy Simulator dry-run using a Data Classification preset key',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        presetKey: {
                            type: 'string',
                            enum: this.Presets.map((p) => p.Key),
                        },
                    },
                    required: ['presetKey'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const checked = ValidateStringParam(params['presetKey'], 'presetKey');
                    if (!checked.ok) return checked.result;
                    const preset = this.Presets.find((p) => p.Key === checked.value);
                    if (!preset) {
                        return { Success: false, ErrorMessage: `Unknown preset "${checked.value}".` };
                    }
                    this.ApplyPreset(preset);
                    return {
                        Success: true,
                        Verdict: this.Report?.VerdictLabel ?? 'Pending',
                        Allowed: this.Report?.Allowed ?? null,
                    };
                },
            },
        ]);
    }
}

export function LoadAIGovernanceSimulator(): void {
    // Tree-shaking prevention
}
