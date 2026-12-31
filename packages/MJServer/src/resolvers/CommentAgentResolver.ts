import { randomUUID } from 'node:crypto';
import { Arg, Ctx, Field, Mutation, ObjectType, PubSub, PubSubEngine, Resolver } from 'type-graphql';
import type { ChatMessage } from '@memberjunction/ai';
import {
    AgentRunner,
    GetArtifactAgentPresenceHook,
    GetArtifactLiveContentReaderHook,
    ResolvePresenceDomain,
    type ArtifactAgentPresenceEvent,
    type ArtifactAgentPresencePhase,
    type ArtifactAgentTargetLocation
} from '@memberjunction/ai-agents';
import type {
    ExecuteAgentResult,
    InputArtifact,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended
} from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    CompositeKey,
    EntityInfo,
    IMetadataProvider,
    LogError,
    Metadata,
    ProjectEntityValuesForUser,
    RunView,
    UserInfo
} from '@memberjunction/core';
import {
    ArtifactMetadataEngine,
    ArtifactPermissionEngine,
    DocumentLiveBlockEngine,
    MJArtifactVersionEntity,
    MJConversationDetailEntityExtended,
    MJConversationEntity
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { StartLivenessPulse } from '../generic/FireAndForgetHeartbeat.js';
import { StatusUpdateOwnerID } from '../generic/PushStatusResolver.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { AppContext, UserPayload } from '../types.js';
import { AgentRunStatusPublisher } from './AgentRunStatusPublisher.js';

export type CommentAgentMode = 'suggest' | 'edit' | 'comment';

/** Conversation anchor types supported by `InvokeAgentInCommentThread`. Derived from the generated ORM entity. */
export type CommentAnchorType = NonNullable<MJConversationEntity['AnchorType']>;

interface ConversationLinkRow {
    ID: string;
    LinkedEntityID?: string | null;
    LinkedRecordID?: string | null;
    AnchorType?: MJConversationEntity['AnchorType'];
    AnchorMetadata?: string | null;
}

interface ResolvedTargetContext {
    Kind: 'artifact' | 'record';
    EntityInfo: EntityInfo;
    RecordID: string;
    ArtifactID?: string;
    ArtifactName?: string;
    ArtifactTypeName?: string;
    ArtifactToolLibraryClass?: string;
    ArtifactCanEdit?: boolean;
    ProjectedRecordData?: Record<string, unknown>;
}

interface CommentAgentReplyPayload {
    reply?: string;
    message?: string;
}

type CommentAgentExecutionOutput = CommentAgentReplyPayload | string;

interface BackgroundExecutionParams {
    Provider: IMetadataProvider;
    User: UserInfo;
    UserPayload: UserPayload;
    PubSub: PubSubEngine;
    SessionID: string;
    ConversationID: string;
    Agent: MJAIAgentEntityExtended;
    Mode: CommentAgentMode;
    CommentBody: string;
    Target: ResolvedTargetContext;
    AnchorType?: MJConversationEntity['AnchorType'];
    AnchorKey?: string;
    QuotedText?: string;
    RawAnchorMetadata?: string | null;
}

@ObjectType()
export class InvokeAgentInCommentThreadPayload {
    @Field(() => Boolean)
    public Success!: boolean;

    @Field(() => String, { nullable: true })
    public SessionID?: string;

    @Field(() => String, { nullable: true })
    public ConversationID?: string;

    @Field(() => String, { nullable: true })
    public AgentID?: string;

    @Field(() => String, { nullable: true })
    public AgentName?: string;

    @Field(() => String)
    public Status!: 'Started' | 'Error';

    @Field(() => String, { nullable: true })
    public ErrorMessage?: string;
}

/**
 * Unified fire-and-forget GraphQL mutation for invoking an AI agent inside any anchored comment thread
 * (Documents, Spreadsheets, Slide Decks, and Entity Records).
 *
 * Security and authorization run synchronously BEFORE returning `Status: 'Started'`.
 * During background execution, live progress streams exclusively over PubSub (`AgentRunStatusPublisher`)
 * and collaboration presence hooks — ZERO intermediate status messages are written to `MJ: Conversation Details`.
 * When execution finishes, exactly ONE concise `Role = 'AI'` reply row is saved with `MarkServerAuthoredReply()`.
 */
@Resolver()
export class CommentAgentResolver extends ResolverBase {
    private resolveProvider(context: AppContext): IMetadataProvider {
        const readWrite = context.providers?.find((p) => p.type === 'Read-Write')?.provider;
        const anyProv = context.providers?.[0]?.provider;
        return (readWrite ?? anyProv ?? Metadata.Provider) as IMetadataProvider;
    }

    @RefuseScopeLimitedPrincipals()
    @Mutation(() => InvokeAgentInCommentThreadPayload)
    public async InvokeAgentInCommentThread(
        @Arg('conversationId', () => String) conversationId: string,
        @Arg('commentBody', () => String) commentBody: string,
        @Ctx() context: AppContext,
        @PubSub() pubSub: PubSubEngine,
        @Arg('agentId', () => String, { nullable: true }) agentId?: string,
        @Arg('agentHandle', () => String, { nullable: true }) agentHandle?: string,
        @Arg('agentMode', () => String, { defaultValue: 'suggest', nullable: true }) agentMode?: string,
        @Arg('linkedEntityName', () => String, { nullable: true }) linkedEntityName?: string,
        @Arg('linkedRecordId', () => String, { nullable: true }) linkedRecordId?: string,
        @Arg('anchorType', () => String, { nullable: true }) anchorType?: string,
        @Arg('anchorKey', () => String, { nullable: true }) anchorKey?: string,
        @Arg('quotedText', () => String, { nullable: true }) quotedText?: string,
        @Arg('sessionId', () => String, { nullable: true }) sessionId?: string
    ): Promise<InvokeAgentInCommentThreadPayload> {
        const user = this.GetUserFromPayload(context.userPayload) ?? context.userPayload?.userRecord;
        if (!user) {
            return this.errorPayload('Authentication required.', conversationId);
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return this.errorPayload('Magic Link sessions cannot invoke agents in comment threads.', conversationId);
        }

        const normalizedConversationId = (conversationId ?? '').trim();
        const normalizedBody = (commentBody ?? '').trim();
        if (!normalizedConversationId || !normalizedBody) {
            return this.errorPayload('conversationId and commentBody are required.', normalizedConversationId || undefined);
        }

        const normalizedMode = this.normalizeMode(agentMode);
        const provider = this.resolveProvider(context);
        if (!provider) {
            return this.errorPayload('Metadata provider is unavailable.', normalizedConversationId);
        }

        const conversation = await this.loadConversationAsUser(provider, user, normalizedConversationId);
        if (!conversation) {
            return this.errorPayload('Comment thread not found or access denied.', normalizedConversationId);
        }

        const targetResult = await this.resolveAndAuthorizeTarget({
            provider,
            user,
            userPayload: context.userPayload,
            conversation,
            mode: normalizedMode,
            fallbackEntityName: linkedEntityName,
            fallbackRecordId: linkedRecordId
        });
        if (!targetResult.Target) {
            return this.errorPayload(targetResult.ErrorMessage || 'Access denied.', normalizedConversationId);
        }

        const agentResult = await this.resolveAndAuthorizeAgent({
            provider,
            user,
            userPayload: context.userPayload,
            agentId,
            agentHandle
        });
        if (!agentResult.Agent) {
            return this.errorPayload(agentResult.ErrorMessage || 'Agent not found or access denied.', normalizedConversationId);
        }

        const effectiveSessionId = (sessionId ?? '').trim() || randomUUID();
        const statusUserPayload: UserPayload = {
            ...context.userPayload,
            userRecord: user,
            sessionId: effectiveSessionId
        };

        void this.runCommentAgentInBackground({
            Provider: provider,
            User: user,
            UserPayload: statusUserPayload,
            PubSub: pubSub,
            SessionID: effectiveSessionId,
            ConversationID: conversation.ID,
            Agent: agentResult.Agent,
            Mode: normalizedMode,
            CommentBody: normalizedBody,
            Target: targetResult.Target,
            AnchorType: this.normalizeAnchorType(anchorType) ?? conversation.AnchorType,
            AnchorKey: (anchorKey ?? '').trim() || undefined,
            QuotedText: (quotedText ?? '').trim() || undefined,
            RawAnchorMetadata: conversation.AnchorMetadata
        }).catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            LogError(`CommentAgentResolver.InvokeAgentInCommentThread background task failed: ${message}`);
        });

        return {
            Success: true,
            SessionID: effectiveSessionId,
            ConversationID: conversation.ID,
            AgentID: agentResult.Agent.ID,
            AgentName: agentResult.Agent.Name,
            Status: 'Started'
        };
    }

    private normalizeMode(rawMode?: string | null): CommentAgentMode {
        const lower = (rawMode ?? '').trim().toLowerCase();
        if (lower === 'edit') {
            return 'edit';
        }
        if (lower === 'comment') {
            return 'comment';
        }
        return 'suggest';
    }

    private normalizeAnchorType(raw?: string | null): MJConversationEntity['AnchorType'] {
        const trimmed = (raw ?? '').trim();
        switch (trimmed) {
            case 'DocBlock':
            case 'SheetRange':
            case 'SlideRegion':
            case 'Record':
            case 'Field':
            case 'Section':
            case 'Group':
            case 'Contribution':
                return trimmed;
            default:
                return null;
        }
    }

    private errorPayload(errorMessage: string, conversationId?: string): InvokeAgentInCommentThreadPayload {
        return {
            Success: false,
            ConversationID: conversationId || undefined,
            Status: 'Error',
            ErrorMessage: errorMessage
        };
    }

    private async loadConversationAsUser(
        provider: IMetadataProvider,
        user: UserInfo,
        conversationId: string
    ): Promise<ConversationLinkRow | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<ConversationLinkRow>(
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ID='${EscapeSQLString(conversationId)}'`,
                Fields: ['ID', 'LinkedEntityID', 'LinkedRecordID', 'AnchorType', 'AnchorMetadata'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            },
            user
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return null;
        }
        return res.Results.find((r) => UUIDsEqual(r.ID, conversationId)) ?? null;
    }

    private async resolveAndAuthorizeTarget(params: {
        provider: IMetadataProvider;
        user: UserInfo;
        userPayload: UserPayload;
        conversation: ConversationLinkRow;
        mode: CommentAgentMode;
        fallbackEntityName?: string;
        fallbackRecordId?: string;
    }): Promise<{ Target: ResolvedTargetContext | null; ErrorMessage?: string }> {
        const entityInfo = this.resolveLinkedEntityInfo(
            params.provider,
            params.conversation.LinkedEntityID,
            params.fallbackEntityName
        );
        const recordId = (params.conversation.LinkedRecordID ?? params.fallbackRecordId ?? '').trim();
        if (!entityInfo || !recordId) {
            return {
                Target: null,
                ErrorMessage: 'Comment thread is not bound to a valid entity record or artifact.'
            };
        }

        if (entityInfo.Name === 'MJ: Artifacts' || entityInfo.Name === 'MJ: Conversation Artifacts') {
            return await this.authorizeArtifactTarget({
                provider: params.provider,
                user: params.user,
                userPayload: params.userPayload,
                entityInfo,
                recordId,
                mode: params.mode
            });
        }

        return await this.authorizeRecordTarget({
            provider: params.provider,
            user: params.user,
            entityInfo,
            recordId,
            mode: params.mode
        });
    }

    private resolveLinkedEntityInfo(
        provider: IMetadataProvider,
        linkedEntityId?: string | null,
        fallbackEntityName?: string
    ): EntityInfo | undefined {
        if (linkedEntityId && typeof provider.EntityByID === 'function') {
            const byId = provider.EntityByID(linkedEntityId);
            if (byId) {
                return byId;
            }
        }
        const trimmedName = (fallbackEntityName ?? '').trim();
        if (trimmedName && typeof provider.EntityByName === 'function') {
            return provider.EntityByName(trimmedName);
        }
        return undefined;
    }

    private async authorizeArtifactTarget(params: {
        provider: IMetadataProvider;
        user: UserInfo;
        userPayload: UserPayload;
        entityInfo: EntityInfo;
        recordId: string;
        mode: CommentAgentMode;
    }): Promise<{ Target: ResolvedTargetContext | null; ErrorMessage?: string }> {
        let artifactId = params.recordId;
        if (params.entityInfo.Name === 'MJ: Conversation Artifacts') {
            const rv = RunView.FromMetadataProvider(params.provider);
            const caRes = await rv.RunView<{ ID: string; ArtifactID?: string | null }>(
                {
                    EntityName: 'MJ: Conversation Artifacts',
                    ExtraFilter: `ID='${EscapeSQLString(params.recordId)}'`,
                    Fields: ['ID', 'ArtifactID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                params.user
            );
            const resolved = caRes.Success ? caRes.Results?.[0]?.ArtifactID : null;
            if (!resolved) {
                return { Target: null, ErrorMessage: 'Linked conversation artifact not found or access denied.' };
            }
            artifactId = resolved;
        }

        const requiredScope = params.mode === 'edit' ? 'artifact:edit' : 'artifact:comment';
        try {
            await this.CheckAPIKeyScopeAuthorization(requiredScope, artifactId, params.userPayload);
        } catch (scopeErr) {
            return {
                Target: null,
                ErrorMessage: scopeErr instanceof Error ? scopeErr.message : 'API key scope denied.'
            };
        }

        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            params.provider,
            artifactId,
            params.user
        );
        if (params.mode === 'edit' && !perms.CanEdit) {
            return {
                Target: null,
                ErrorMessage: `Permission denied: User lacks CanEdit permission on artifact '${artifactId}'.`
            };
        }
        if (!perms.CanRead) {
            return {
                Target: null,
                ErrorMessage: `Permission denied: User lacks CanRead permission on artifact '${artifactId}'.`
            };
        }

        const artifactMeta = await this.loadArtifactSummary(params.provider, params.user, artifactId);
        return {
            Target: {
                Kind: 'artifact',
                EntityInfo: params.entityInfo,
                RecordID: params.recordId,
                ArtifactID: artifactId,
                ArtifactName: artifactMeta.Name,
                ArtifactTypeName: artifactMeta.TypeName,
                ArtifactToolLibraryClass: artifactMeta.ToolLibraryClass,
                ArtifactCanEdit: perms.CanEdit
            }
        };
    }

    private async loadArtifactSummary(
        provider: IMetadataProvider,
        user: UserInfo,
        artifactId: string
    ): Promise<{ Name: string; TypeName: string; ToolLibraryClass?: string }> {
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const artRes = await rv.RunView<{ ID: string; Name?: string | null; TypeID?: string | null; Type?: string | null }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${EscapeSQLString(artifactId)}'`,
                    Fields: ['ID', 'Name', 'TypeID', 'Type'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                user
            );
            const row = artRes.Success ? artRes.Results?.[0] : undefined;
            const name = row?.Name?.trim() || 'Artifact';
            let typeName = row?.Type?.trim() || 'Markdown Document';
            let toolLibraryClass: string | undefined;

            if (row?.TypeID) {
                try {
                    await ArtifactMetadataEngine.Instance.Config(false, user, provider);
                    const artType = ArtifactMetadataEngine.Instance.ArtifactTypes?.find((t) =>
                        UUIDsEqual(t.ID, row.TypeID)
                    );
                    if (artType) {
                        typeName = artType.Name || typeName;
                        const maybeToolClass = (artType as { ToolLibraryClass?: string | null }).ToolLibraryClass;
                        if (typeof maybeToolClass === 'string' && maybeToolClass.trim().length > 0) {
                            toolLibraryClass = maybeToolClass.trim();
                        }
                    }
                } catch {
                    // Use row.Type fallback if artifact metadata catalog cannot load.
                }
            }
            return { Name: name, TypeName: typeName, ToolLibraryClass: toolLibraryClass };
        } catch {
            return { Name: 'Artifact', TypeName: 'Markdown Document' };
        }
    }

    private async authorizeRecordTarget(params: {
        provider: IMetadataProvider;
        user: UserInfo;
        entityInfo: EntityInfo;
        recordId: string;
        mode: CommentAgentMode;
    }): Promise<{ Target: ResolvedTargetContext | null; ErrorMessage?: string }> {
        const userPerms = params.entityInfo.GetUserPermisions(params.user);
        if (!userPerms.CanRead) {
            return {
                Target: null,
                ErrorMessage: `Permission denied: User lacks read permission on '${params.entityInfo.Name}'.`
            };
        }
        if (params.mode === 'edit' && !userPerms.CanUpdate) {
            return {
                Target: null,
                ErrorMessage: `Permission denied: User lacks update permission on '${params.entityInfo.Name}'.`
            };
        }

        const key = CompositeKey.FromURLSegment(params.entityInfo, params.recordId);
        if (key.KeyValuePairs.length === 0) {
            return {
                Target: null,
                ErrorMessage: `Invalid primary key for entity '${params.entityInfo.Name}'.`
            };
        }

        const rv = RunView.FromMetadataProvider(params.provider);
        const recRes = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: params.entityInfo.Name,
                ExtraFilter: key.ToWhereClause(),
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            },
            params.user
        );
        if (!recRes.Success || !recRes.Results || recRes.Results.length === 0) {
            return {
                Target: null,
                ErrorMessage: `Linked record not found or access denied on '${params.entityInfo.Name}'.`
            };
        }

        const projected =
            ProjectEntityValuesForUser(params.provider, params.entityInfo, recRes.Results[0], params.user) ?? {};
        return {
            Target: {
                Kind: 'record',
                EntityInfo: params.entityInfo,
                RecordID: params.recordId,
                ProjectedRecordData: projected
            }
        };
    }

    private async resolveAndAuthorizeAgent(params: {
        provider: IMetadataProvider;
        user: UserInfo;
        userPayload: UserPayload;
        agentId?: string;
        agentHandle?: string;
    }): Promise<{ Agent: MJAIAgentEntityExtended | null; ErrorMessage?: string }> {
        const cleanId = (params.agentId ?? '').trim();
        const cleanHandle = (params.agentHandle ?? '').trim().replace(/^@+/, '').trim();
        if (!cleanId && !cleanHandle) {
            return { Agent: null, ErrorMessage: 'Either agentId or agentHandle is required.' };
        }

        const aiEngine = AIEngineBase.GetProviderInstance<AIEngineBase>(
            params.provider,
            AIEngineBase
        ) as AIEngineBase;
        try {
            await aiEngine.Config(false, params.user, params.provider);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CommentAgentResolver.resolveAndAuthorizeAgent failed loading AIEngine: ${msg}`);
            return { Agent: null, ErrorMessage: `Unable to load AI agent catalog: ${msg}` };
        }

        const agents = aiEngine.Agents ?? [];
        const matched = cleanId
            ? agents.find((a) => IsValidUUID(cleanId) && UUIDsEqual(a.ID, cleanId))
            : this.findAgentByHandle(agents, cleanHandle);
        if (!matched) {
            return {
                Agent: null,
                ErrorMessage: cleanId
                    ? `AI agent '${cleanId}' was not found.`
                    : `No AI agent matching '@${cleanHandle}' was found.`
            };
        }
        if (matched.Status !== 'Active') {
            return {
                Agent: null,
                ErrorMessage: `AI agent '${matched.Name}' is not active (Status: ${matched.Status}).`
            };
        }

        try {
            await this.CheckAPIKeyScopeAuthorization('agent:execute', matched.ID, params.userPayload);
        } catch (scopeErr) {
            return {
                Agent: null,
                ErrorMessage: scopeErr instanceof Error ? scopeErr.message : 'API key scope denied for agent execution.'
            };
        }

        if (typeof aiEngine.CanUserRunAgent === 'function') {
            const canRun = await aiEngine.CanUserRunAgent(matched.ID, params.user);
            if (!canRun) {
                return {
                    Agent: null,
                    ErrorMessage: `User does not have permission to run AI agent '${matched.Name}'.`
                };
            }
        }

        return { Agent: matched };
    }

    private findAgentByHandle(
        agents: MJAIAgentEntityExtended[],
        handle: string
    ): MJAIAgentEntityExtended | undefined {
        const lower = handle.toLowerCase();
        const exact = agents.filter((a) => (a.Name ?? '').trim().toLowerCase() === lower);
        if (exact.length > 0) {
            return exact.find((a) => a.Status === 'Active') ?? exact[0];
        }
        const collapsed = lower.replace(/[\s_-]+/g, '');
        const fuzzy = agents.filter(
            (a) => (a.Name ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '') === collapsed
        );
        return fuzzy.find((a) => a.Status === 'Active') ?? fuzzy[0];
    }

    private async runCommentAgentInBackground(params: BackgroundExecutionParams): Promise<void> {
        const runRef: { current: MJAIAgentRunEntityExtended | null } = { current: null };
        const statusPublisher = new AgentRunStatusPublisher(params.PubSub, params.UserPayload, params.SessionID);
        const pulse = StartLivenessPulse({
            pubSub: params.PubSub,
            sessionId: params.SessionID,
            ownerUserId: StatusUpdateOwnerID(params.UserPayload),
            resolver: 'CommentAgentResolver',
            readStatus: () =>
                runRef.current
                    ? { runId: runRef.current.ID, status: runRef.current.Status }
                    : undefined
        });

        const presenceKey = `comment:${params.SessionID}`;
        const location =
            params.Target.Kind === 'artifact' ? this.buildPresenceLocation(params) : undefined;
        let settledEmitted = false;

        try {
            if (params.Target.Kind === 'artifact' && params.Target.ArtifactID) {
                await this.emitPresenceEvent(params, presenceKey, 'enter', 'Entering thread', location);
                await this.emitPresenceEvent(params, presenceKey, 'working', 'Reviewing comment', location);
            }

            const inputArtifacts =
                params.Target.Kind === 'artifact' && params.Target.ArtifactID
                    ? await this.hydrateInputArtifacts(params)
                    : undefined;

            const agentRunner = new AgentRunner(params.Provider);
            const messages = this.buildPromptMessages(params);
            const agentResult = await agentRunner.RunAgent<CommentAgentExecutionOutput>({
                agent: params.Agent,
                conversationMessages: messages,
                contextUser: params.User,
                ...(inputArtifacts ? { inputArtifacts } : {}),
                onProgress: (progress) => {
                    const runCandidate = progress.metadata?.agentRun as MJAIAgentRunEntityExtended | undefined;
                    if (runCandidate) {
                        runRef.current = runCandidate;
                    }
                    statusPublisher.OnProgress(progress);
                    if (params.Target.Kind === 'artifact' && params.Target.ArtifactID) {
                        void this.emitPresenceEvent(
                            params,
                            presenceKey,
                            'working',
                            progress.message || 'Working on comment',
                            location
                        );
                    }
                }
            });

            if (params.Target.Kind === 'artifact' && params.Target.ArtifactID) {
                await this.emitPresenceEvent(params, presenceKey, 'settled', 'Done', location);
                settledEmitted = true;
            }

            const finalReply = this.extractFinalReply(agentResult, params.Agent.Name);
            const savedDetailId = await this.saveSingleFinalReply({
                provider: params.Provider,
                user: params.User,
                conversationId: params.ConversationID,
                agentId: params.Agent.ID,
                replyMessage: finalReply
            });

            statusPublisher.PublishFinal(agentResult, savedDetailId);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CommentAgentResolver background run failed for session '${params.SessionID}': ${msg}`);
            if (params.Target.Kind === 'artifact' && params.Target.ArtifactID && !settledEmitted) {
                await this.emitPresenceEvent(params, presenceKey, 'settled', 'Failed', location);
                settledEmitted = true;
            }
            statusPublisher.PublishFailure(undefined, msg);
        } finally {
            if (params.Target.Kind === 'artifact' && params.Target.ArtifactID) {
                if (!settledEmitted) {
                    await this.emitPresenceEvent(params, presenceKey, 'settled', 'Done', location);
                }
                await this.emitPresenceEvent(params, presenceKey, 'exit', undefined, location);
            }
            statusPublisher.Dispose();
            pulse.Stop();
        }
    }

    private parseAnchorFields(rawAnchorMetadata?: string | null): {
        BlockID?: string;
        SheetID?: string;
        Range?: string;
        SlideID?: string;
        RegionID?: string;
    } {
        if (!rawAnchorMetadata || !rawAnchorMetadata.trim()) {
            return {};
        }
        const structured = DocumentLiveBlockEngine.Instance.ParseArtifactCommentAnchor(rawAnchorMetadata);
        let rawJson: {
            BlockID?: string;
            blockId?: string;
            SheetID?: string;
            sheetId?: string;
            Range?: string;
            range?: string;
            SlideID?: string;
            slideId?: string;
            RegionID?: string;
            regionId?: string;
        } = {};
        try {
            const parsed = JSON.parse(rawAnchorMetadata) as typeof rawJson;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                rawJson = parsed;
            }
        } catch {
            // Non-JSON metadata; rely on structured parser output only.
        }
        const pick = (a?: string, b?: string, c?: string): string | undefined => {
            for (const candidate of [a, b, c]) {
                if (typeof candidate === 'string' && candidate.trim().length > 0) {
                    return candidate.trim();
                }
            }
            return undefined;
        };
        return {
            BlockID: pick(structured?.BlockID, rawJson.BlockID, rawJson.blockId),
            SheetID: pick(structured?.SheetID, rawJson.SheetID, rawJson.sheetId),
            Range: pick(structured?.Range, rawJson.Range, rawJson.range),
            SlideID: pick(structured?.SlideID, rawJson.SlideID, rawJson.slideId),
            RegionID: pick(structured?.RegionID, rawJson.RegionID, rawJson.regionId)
        };
    }

    private buildPresenceLocation(params: BackgroundExecutionParams): ArtifactAgentTargetLocation {
        const domain = ResolvePresenceDomain(params.Target.ArtifactTypeName);
        const parsed = this.parseAnchorFields(params.RawAnchorMetadata);
        const location: ArtifactAgentTargetLocation = { Domain: domain };
        const anchorKey = params.AnchorKey?.trim();

        if (domain === 'document' || params.AnchorType === 'DocBlock') {
            location.BlockID = parsed.BlockID ?? anchorKey;
        } else if (domain === 'spreadsheet' || params.AnchorType === 'SheetRange') {
            location.SheetID = parsed.SheetID;
            location.Range = parsed.Range ?? anchorKey;
        } else if (domain === 'slides' || params.AnchorType === 'SlideRegion') {
            location.SlideID = parsed.SlideID;
            location.ElementID = parsed.RegionID ?? anchorKey;
        }
        return location;
    }

    private async emitPresenceEvent(
        params: BackgroundExecutionParams,
        agentPresenceKey: string,
        phase: ArtifactAgentPresencePhase,
        actionSummary: string | undefined,
        location: ArtifactAgentTargetLocation | undefined
    ): Promise<void> {
        const hook = GetArtifactAgentPresenceHook();
        if (!hook || !params.Target.ArtifactID) {
            return;
        }
        const event: ArtifactAgentPresenceEvent = {
            ArtifactID: params.Target.ArtifactID,
            Phase: phase,
            AgentPresenceKey: agentPresenceKey,
            AgentName: params.Agent.Name,
            ActingForUserID: params.User.ID,
            ActingForUserName: params.User.Name || params.User.Email || 'User',
            ActingForUserEmail: params.User.Email || undefined,
            ActionSummary: actionSummary,
            Location: location,
            TimestampMs: Date.now()
        };
        try {
            await hook(event);
        } catch (err) {
            LogError(
                `CommentAgentResolver.emitPresenceEvent failed (${phase}): ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
    }

    private async hydrateInputArtifacts(params: BackgroundExecutionParams): Promise<InputArtifact[] | undefined> {
        const artifactId = params.Target.ArtifactID;
        if (!artifactId) {
            return undefined;
        }

        let content = '';
        let versionId: string | undefined;
        let versionNumber: number | undefined;

        const liveReader = GetArtifactLiveContentReaderHook();
        if (liveReader) {
            const snapshot = await liveReader(artifactId, params.User);
            if (snapshot) {
                content = snapshot.Content;
                versionId = snapshot.VersionID ?? undefined;
                versionNumber = snapshot.VersionNumber;
            }
        }

        if (!content) {
            const rv = RunView.FromMetadataProvider(params.Provider);
            const verRes = await rv.RunView<MJArtifactVersionEntity>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
                    OrderBy: 'VersionNumber DESC',
                    MaxRows: 1,
                    ResultType: 'entity_object'
                },
                params.User
            );
            const latest = verRes.Success ? verRes.Results?.[0] : undefined;
            if (latest) {
                content = latest.Content ?? '';
                versionId = latest.ID;
                versionNumber = latest.VersionNumber;
            }
        }

        return [
            {
                name: params.Target.ArtifactName || 'Artifact',
                typeName: params.Target.ArtifactTypeName || 'Markdown Document',
                content,
                artifactId,
                versionId,
                versionNumber,
                toolLibraryClass: params.Target.ArtifactToolLibraryClass,
                deliveryMode: 'ToolsOnly',
                forceToolsOnly: true
            }
        ];
    }

    private buildPromptMessages(params: BackgroundExecutionParams): ChatMessage[] {
        const parts: string[] = [
            `Comment Thread Mode: ${params.Mode}`,
            params.AnchorType ? `Anchor Type: ${params.AnchorType}` : '',
            params.AnchorKey ? `Anchor Key: ${params.AnchorKey}` : '',
            params.QuotedText ? `Quoted Text:\n"""\n${params.QuotedText}\n"""` : ''
        ];

        if (params.Target.Kind === 'artifact') {
            parts.push(
                params.Mode === 'suggest'
                    ? 'Use the artifact tool library (including propose_suggestion) to propose changes rather than mutating the artifact directly.'
                    : params.Mode === 'edit'
                      ? 'Apply the requested change using the artifact tool library and summarize your edit concisely.'
                      : 'Answer the comment concisely using the artifact context and tools without modifying content.'
            );
        } else {
            const safeRecordJson = JSON.stringify(params.Target.ProjectedRecordData ?? {});
            parts.push(
                params.Mode === 'suggest'
                    ? 'When proposing record field changes, use the Suggest Field Change tool (MJ: Field Suggestions) and never mutate entity fields silently.'
                    : params.Mode === 'edit'
                      ? 'Address the requested edit on the linked record and report what was updated.'
                      : 'Respond concisely to the comment about the linked record without modifying fields.'
            );
            parts.push(`Linked Entity: ${params.Target.EntityInfo.Name} (${params.Target.RecordID})`);
            parts.push(`Accessible Record Data (FLS-projected):\n${safeRecordJson}`);
        }

        parts.push(`User Comment:\n${params.CommentBody}`);
        return [
            {
                role: 'user',
                content: parts.filter((p) => p.length > 0).join('\n\n')
            }
        ];
    }

    private extractFinalReply(agentResult: ExecuteAgentResult<CommentAgentExecutionOutput>, agentName: string): string {
        if (!agentResult?.success) {
            return (
                agentResult?.errorMessage ||
                agentResult?.agentRun?.ErrorMessage ||
                `Agent '${agentName}' could not complete the request.`
            );
        }

        const fromPayload = this.extractReplyTextFromValue(agentResult.payload);
        if (fromPayload) {
            return fromPayload;
        }
        const fromRunMessage = (agentResult.agentRun?.Message ?? '').trim();
        if (fromRunMessage.length > 0) {
            return fromRunMessage;
        }
        return `Done.`;
    }

    private extractReplyTextFromValue(value: CommentAgentExecutionOutput | null | undefined): string | null {
        if (typeof value === 'string') {
            const trimmed = value.trim();
            return trimmed.length > 0 ? trimmed : null;
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            if (typeof value.reply === 'string' && value.reply.trim().length > 0) {
                return value.reply.trim();
            }
            if (typeof value.message === 'string' && value.message.trim().length > 0) {
                return value.message.trim();
            }
        }
        return null;
    }

    private async saveSingleFinalReply(params: {
        provider: IMetadataProvider;
        user: UserInfo;
        conversationId: string;
        agentId: string;
        replyMessage: string;
    }): Promise<string | undefined> {
        const trimmed = params.replyMessage.trim();
        if (!trimmed) {
            return undefined;
        }
        const detail = await params.provider.GetEntityObject<MJConversationDetailEntityExtended>(
            'MJ: Conversation Details',
            params.user
        );
        detail.NewRecord();
        detail.ConversationID = params.conversationId;
        detail.Role = 'AI';
        detail.AgentID = params.agentId;
        detail.UserID = params.user.ID;
        detail.Message = trimmed;
        detail.Status = 'Complete';
        // Mark server-authored so the A19 conversation detail write gate accepts this AI reply row.
        detail.MarkServerAuthoredReply?.();
        const saved = await detail.Save();
        if (!saved) {
            LogError(
                `CommentAgentResolver.saveSingleFinalReply failed on conversation '${params.conversationId}': ${
                    detail.LatestResult?.CompleteMessage ?? 'Save() returned false'
                }`
            );
            return undefined;
        }
        return detail.ID;
    }
}
