import {
    AgentSpecToWorkflowDraft,
    ConvertTaskGraphToAgentSpec,
    SerializeWorkflowDraftForCollaboration,
    type TaskGraphSpec,
} from '@memberjunction/ai-core-plus';
import { Injectable, inject } from '@angular/core';
import { RunView, type IMetadataProvider, type IRemoteOperationProvider } from '@memberjunction/core';
import type {
    MJActionEntity, MJActionParamEntity, MJAIPromptEntity, MJAIPromptModelEntity, MJArtifactVersionEntity, MJRecordArtifactEntity,
    MJUserConnectedAccountTypeEntity, MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    DocumentCollaborationService,
    type DocumentCollaborationSession,
    type ReviewArtifactSuggestionOptions,
    type ReviewArtifactSuggestionResult,
} from '@memberjunction/ng-artifacts';
import type {
    WorkflowRebaseDraftInput, WorkflowRebaseDraftOutput,
    WorkflowOpenDraftInput, WorkflowOpenDraftOutput, WorkflowPreparePublishInput, WorkflowPreparePublishOutput,
    WorkflowPublishInput, WorkflowPublishOutput, WorkflowPreviewInput, WorkflowPreviewOutput
} from '@memberjunction/ai-core-plus';
import {
    CanonicalWorkflowJSON,
    ValidateWorkflowDraftStructure,
    WithNormalizedWorkflowVisualRoots,
    type WorkflowDraftDocument,
    type WorkflowDraftStep,
    type WorkflowObject,
} from '@memberjunction/workflow-studio-core';
import type { ActionParamDescriptor, WorkflowAccountBinding } from '@memberjunction/workflow-studio-core/dom';

type Action = Pick<MJActionEntity, 'ID' | 'Name'>;
type Param = Pick<MJActionParamEntity, 'Name' | 'Type' | 'ValueType' | 'IsArray' | 'IsRequired' | 'ValueSchema' | 'Description'>;
type AccountType = Pick<MJUserConnectedAccountTypeEntity, 'ID' | 'Name' | 'Code' | 'OAuthConfigJSON'>;
type Account = Pick<MJUserConnectedAccountEntity, 'ID' | 'TypeID' | 'Status' | 'GrantedScopes'>;
type Version = Pick<MJArtifactVersionEntity, 'ID' | 'VersionNumber' | 'Content' | 'Configuration'>;
type Receipt = Pick<MJRecordArtifactEntity, 'RecordID' | 'PinnedArtifactVersionID'>;

export interface StudioVersion {
    Draft: WorkflowDraftDocument;
    VersionID: string;
    Number: number;
    Published: boolean;
    AgentID: string | null;
    Configuration?: string | null;
}

export function ParseWorkflow(content: string | null): WorkflowDraftDocument {
    const draft: WorkflowDraftDocument = JSON.parse(content ?? 'null');
    if (ValidateWorkflowDraftStructure(draft).some(issue => issue.Code === 'Schema' || issue.Code === 'InvalidKey'))
        throw new Error('This artifact is not a valid Flow draft.');
    return draft;
}

function supportsOperations(provider: IMetadataProvider): provider is IMetadataProvider & IRemoteOperationProvider {
    return 'RouteOperation' in provider && typeof provider.RouteOperation === 'function';
}

function scopes(value: WorkflowObject[string]): string[] {
    if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
    if (typeof value !== 'string') return [];
    if (value.startsWith('[')) return scopes(SafeJSONParse<string[]>(value) ?? []);
    return value.split(/[ ,]+/).filter(Boolean);
}

@Injectable()
export class WorkflowStudioSessionService {
    public ProviderToUse!: IMetadataProvider;
    private readonly collaboration = inject(DocumentCollaborationService);

    public OpenDraft(input: WorkflowOpenDraftInput): Promise<WorkflowOpenDraftOutput> {
        return this.route<WorkflowOpenDraftInput, WorkflowOpenDraftOutput>('Workflow.OpenDraft', input);
    }
    public PreparePublish(input: WorkflowPreparePublishInput): Promise<WorkflowPreparePublishOutput> {
        return this.route<WorkflowPreparePublishInput, WorkflowPreparePublishOutput>('Workflow.PreparePublish', input);
    }
    public RebaseDraft(input: WorkflowRebaseDraftInput): Promise<WorkflowRebaseDraftOutput> {
        return this.route<WorkflowRebaseDraftInput, WorkflowRebaseDraftOutput>('Workflow.RebaseDraft', input);
    }
    public Publish(input: WorkflowPublishInput): Promise<WorkflowPublishOutput> {
        return this.route<WorkflowPublishInput, WorkflowPublishOutput>('Workflow.Publish', input);
    }
    public Preview(input: WorkflowPreviewInput): Promise<WorkflowPreviewOutput> {
        return this.route<WorkflowPreviewInput, WorkflowPreviewOutput>('Workflow.Preview', input);
    }
    private async route<I, O>(key: string, input: I): Promise<O> {
        if (!supportsOperations(this.ProviderToUse)) throw new Error('This provider cannot run workflow operations.');
        const result = await this.ProviderToUse.RouteOperation<I, O>(key, input);
        if (!result.Success || !result.Output) throw new Error(result.ErrorMessage || key + ' failed.');
        return result.Output;
    }

    public Room(id: string, draft: WorkflowDraftDocument): DocumentCollaborationSession | null {
        const user = this.ProviderToUse.CurrentUser;
        if (!user || !this.collaboration.HasCollaborationBackend(this.ProviderToUse)) return null;
        return this.collaboration.CreateSession(id, SerializeWorkflowDraftForCollaboration(draft), { id: user.ID, name: user.Name }, true, true);
    }

    public async Latest(id: string): Promise<StudioVersion> {
        const [versions, links] = await RunView.FromMetadataProvider(this.ProviderToUse).RunViews<Version | Receipt>([
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: 'ArtifactID=@id', Parameters: {id},
                ResultType: 'simple', Fields: ['ID','Content','VersionNumber','Configuration'], MaxRows: 1, OrderBy: 'VersionNumber DESC', BypassCache: true },
            { EntityName: 'MJ: Record Artifacts', ExtraFilter: "ArtifactID=@id AND Role='Workflow Draft'", Parameters: {id},
                ResultType: 'simple', Fields: ['RecordID','PinnedArtifactVersionID'], BypassCache: true }
        ]);
        const row = versions.Results?.[0] as Version | undefined;
        if (!versions.Success || !row) throw new Error(versions.ErrorMessage || 'Draft unavailable.');
        if (!links.Success) throw new Error(links.ErrorMessage || 'Cannot verify publication.');
        const link = links.Results[0] as Receipt | undefined;
        return {
            Draft: ParseWorkflow(row.Content),
            VersionID: row.ID,
            Number: row.VersionNumber,
            AgentID: link?.RecordID ?? null,
            Published: !!link && UUIDsEqual(link.PinnedArtifactVersionID, row.ID),
            Configuration: row.Configuration ?? null,
        };
    }

    /** Persists a visual suggestion accept/reject through the server-authoritative `ReviewArtifactSuggestion` mutation (F-6). */
    public async ReviewSuggestion(
        artifactId: string,
        suggestionId: string,
        decision: 'accept' | 'reject',
        options?: Omit<ReviewArtifactSuggestionOptions, 'ProviderOverride'>,
    ): Promise<ReviewArtifactSuggestionResult> {
        if (typeof this.collaboration.ReviewArtifactSuggestion !== 'function') {
            return {
                HandledByServer: false,
                Success: false,
                ErrorMessage: 'Suggestion review collaboration service is unavailable.',
            };
        }
        return this.collaboration.ReviewArtifactSuggestion(artifactId, suggestionId, decision, {
            ...options,
            ProviderOverride: this.ProviderToUse,
        });
    }

    public async Save(id: string, draft: WorkflowDraftDocument, expected: string): Promise<StudioVersion> {
        const latest = await this.Latest(id);
        const same = (v: StudioVersion) =>
            CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(v.Draft)) ===
            CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(draft));
        if (same(latest)) return latest;
        if (!UUIDsEqual(latest.VersionID, expected)) throw new Error('The draft changed. Refresh to reconcile before saving.');
        const saved = await this.collaboration.CommitInlineEditOnServer(id, JSON.stringify(draft), true, this.ProviderToUse);
        if (!saved.Success) throw new Error(saved.ErrorMessage || 'Could not save this artifact with the current provider.');
        const verified = await this.Latest(id);
        if (!same(verified)) throw new Error('Another edit arrived during save. Refresh and review the draft.');
        return verified;
    }

    /** Preserve the server-issued base, owner policy and paused status on past-run imports. */
    public async ImportRun(graph: TaskGraphSpec, base: WorkflowDraftDocument): Promise<WorkflowDraftDocument> {
        const results = await RunView.FromMetadataProvider(this.ProviderToUse).RunViews<Action>(
            ['MJ: Actions','MJ: AI Agents','MJ: AI Prompts'].map(EntityName => ({EntityName, Fields:['ID','Name'], ResultType:'simple'}))
        );
        for (const result of results) if (!result.Success) throw new Error(result.ErrorMessage || 'Cannot resolve workflow references.');
        const [actions, agents, prompts] = results.map(result => {
            const ids = new Map(result.Results.map(row => [row.Name.toLowerCase(),row.ID]));
            return (name:string) => ids.get(name.toLowerCase()) ?? null;
        });
        const converted = ConvertTaskGraphToAgentSpec(graph,{AgentID:'', Name:base.Agent.Name, FlowAgentTypeID:base.Agent.TypeID,
            ResolveActionID:actions, ResolveAgentID:agents, ResolvePromptID:prompts, NextID:()=>'new_'+crypto.randomUUID()});
        if (!converted.Success || !converted.Spec || converted.Losses.length)
            throw new Error([converted.ErrorMessage,...converted.Losses.map(loss => loss.Detail)].filter(Boolean).join(' ') || 'Cannot import this run.');
        const imported = AgentSpecToWorkflowDraft(converted.Spec);
        return {...imported, Agent:{...imported.Agent,...base.Agent}, Base:base.Base, Revision:base.Revision+1};
    }

    /** Choose an existing prompt with its ordered model bindings. Do not mutate a shared prompt. */
    public async Prompts(): Promise<{ID:string; Name:string; Models:string[]}[]> {
        type Prompt = Pick<MJAIPromptEntity,'ID'|'Name'>;
        type Model = Pick<MJAIPromptModelEntity,'PromptID'|'Model'|'Vendor'>;
        const [prompts, models] = await RunView.FromMetadataProvider(this.ProviderToUse).RunViews<Prompt|Model>([
            {EntityName:'MJ: AI Prompts', ExtraFilter:"Status='Active'", OrderBy:'Name', ResultType:'simple', Fields:['ID','Name']},
            {EntityName:'MJ: AI Prompt Models', ExtraFilter:"Status='Active'", OrderBy:'Priority DESC', ResultType:'simple',
                Fields:['PromptID','Model','Vendor']}
        ]);
        if (!prompts.Success || !models.Success) throw new Error(prompts.ErrorMessage || models.ErrorMessage || 'Cannot load model settings.');
        const bindings = new Map<string,string[]>();
        for (const row of models.Results as Model[]) {
            if (!row.Model) continue;
            const id = row.PromptID.toLowerCase();
            const names = bindings.get(id) ?? [];
            names.push(row.Vendor ? row.Model + ' (' + row.Vendor + ')' : row.Model);
            bindings.set(id,names);
        }
        return (prompts.Results as Prompt[]).map(p => ({...p, Models:bindings.get(p.ID.toLowerCase()) ?? []}));
    }

    public async Actions(): Promise<Action[]> {
        const result = await RunView.FromMetadataProvider(this.ProviderToUse).RunView<Action>({
            EntityName: 'MJ: Actions', ExtraFilter: "Status='Active'", OrderBy: 'Name', ResultType:'simple', Fields:['ID','Name']
        });
        if (!result.Success) throw new Error(result.ErrorMessage || 'Cannot load actions.');
        return result.Results;
    }

    public async Inspector(step: WorkflowDraftStep, action?: Action): Promise<{ Params: ActionParamDescriptor[]; Account?: WorkflowAccountBinding }> {
        if (!step.ActionID) return {Params:[]};
        const [params, types, accounts] = await RunView.FromMetadataProvider(this.ProviderToUse).RunViews<Param | AccountType | Account>([
            {EntityName:'MJ: Action Params', ExtraFilter:'ActionID=@id', Parameters:{ id:step.ActionID }, ResultType:'simple',
                Fields:['Name','Type','ValueType','IsArray','IsRequired','ValueSchema','Description']},
            {EntityName:'MJ: User Connected Account Types', ExtraFilter:"Status='Active' AND IsEnabledForOrg=1", ResultType:'simple',
                Fields:['ID','Name','Code','OAuthConfigJSON']},
            {EntityName:'MJ: User Connected Accounts', ExtraFilter:'UserID=@user', Parameters:{user:this.ProviderToUse.CurrentUser.ID},
                ResultType:'simple', Fields:['ID','TypeID','Status','GrantedScopes'], BypassCache:true}
        ]);
        if (!params.Success) throw new Error(params.ErrorMessage || 'Cannot load action inputs.');
        const data = { Params: params.Results as Param[] };
        if (!types.Success || !accounts.Success) throw new Error(types.ErrorMessage || accounts.ErrorMessage || 'Cannot verify account status.');
        const config = typeof step.Configuration === 'string' ? SafeJSONParse<WorkflowObject>(step.Configuration) : step.Configuration;
        const code = config?.accountTypeCode ?? config?.ConnectedAccountTypeCode;
        const typeID = config?.accountTypeID ?? config?.ConnectedAccountTypeID;
        // An explicit binding always wins. Never imply a connection when the action name is ambiguous.
        const candidates = (types.Results as AccountType[]).filter(t => {
            if (typeID || code) return (!typeID || UUIDsEqual(t.ID,String(typeID))) && (!code || t.Code === code);
            return action?.Name.toLowerCase().includes(t.Name.toLowerCase());
        });
        const type = candidates.length === 1 ? candidates[0] : undefined;
        if (!type) return data;
        const defaults = SafeJSONParse<WorkflowObject>(type.OAuthConfigJSON ?? '{}');
        const required = scopes(config?.requiredScopes ?? config?.RequiredScopes ?? defaults?.defaultScopes);
        const matches = (accounts.Results as Account[]).filter(a => UUIDsEqual(a.TypeID, type.ID));
        const connected = matches.find(a => a.Status === 'Connected' && required.every(s => scopes(a.GrantedScopes).includes(s)));
        const status = connected ? 'Connected' : matches.some(a => a.Status === 'Connected') ? 'Missing scopes' : matches[0]?.Status ?? 'Not connected';
        return { ...data, Account:{ TypeID:type.ID, Name:type.Name, Status:status, RequiredScopes:required, AccountID:connected?.ID } };
    }
}
