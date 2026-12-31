/**
 * @fileoverview Server-enforced `AgentTurnHandler` Remote Operation (`MyAgents.RunScopedSetupTurn`).
 *
 * Security invariants:
 * - Always resolves and executes platform `Agent Manager` server-side using the request-scoped provider.
 * - Requires `SetServerCapabilityEnvelope` on `MJ: Conversations` (fails closed if absent — zero raw fallback).
 * - Pins the setup-only `CapabilityEnvelope` onto `MJ: Conversations.CapabilityEnvelopeJSON` BEFORE running.
 * - Loads authoritative prior conversation details and supplies the full message history + current user message
 *   to `AgentRunner.RunAgentInConversation`.
 * - Extracts `DraftProposal` EXCLUSIVELY from verified `Draft Agent Setup Change` step outputs (never free-form
 *   prose regex) and binds `TargetAgentID` to the verified own agent.
 *
 * @module @memberjunction/ai-agents
 */

import {
    ACTION_DRAFT_AGENT_SETUP_CHANGE_ID,
    AGENT_MANAGER_AGENT_ID,
    BuildMyAgentsSetupCapabilityEnvelope,
    MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY,
    TryParseAgentSetupDraftProposal,
    type AgentSetupDraftProposal,
    type MJAIAgentEntityExtended,
    type MyAgentsScopedSetupTurnInput,
    type MyAgentsScopedSetupTurnOutput,
} from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    BaseEngine,
    BaseRemotableOperation,
    RemoteOperationError,
    RunView,
    type IMetadataProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import type { MJConversationEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { AgentRunner } from '../AgentRunner';

const MAX_SETUP_HISTORY_MESSAGES = 40; // Bounds setup-panel history loaded per turn

interface ServerCapabilityEnvelopeConversation extends MJConversationEntity {
    SetServerCapabilityEnvelope?: (json: string | null) => void;
}

interface ActionStepLike {
    readonly StepType?: string | null;
    readonly TargetID?: string | null;
    readonly Success?: boolean | null;
    readonly OutputData?: string | null;
    readonly StepName?: string | null;
}

/**
 * Extracts a validated draft-only setup proposal (`Persisted: false`) exclusively from an
 * authoritative, successful `Draft Agent Setup Change` action execution step — never from
 * free-form assistant prose, display names, or unverified payload fields.
 */
export function ExtractVerifiedDraftProposalFromSteps(
    steps: ReadonlyArray<ActionStepLike> | null | undefined,
    verifiedSelectedAgentId: string | null,
): AgentSetupDraftProposal | null {
    if (!Array.isArray(steps) || steps.length === 0) return null;
    // Walk newest-first so the latest verified draft action wins
    for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i];
        if (!step || step.Success !== true) continue;
        const isDraftStep =
            step.StepType === 'Actions' &&
            typeof step.TargetID === 'string' &&
            UUIDsEqual(step.TargetID, ACTION_DRAFT_AGENT_SETUP_CHANGE_ID);
        if (!isDraftStep || !step.OutputData) continue;

        let parsed: AgentSetupDraftProposal | null = TryParseAgentSetupDraftProposal(step.OutputData);
        if (!parsed) {
            try {
                const obj = JSON.parse(step.OutputData) as Record<string, unknown>;
                parsed =
                    TryParseAgentSetupDraftProposal(obj['DraftProposalJSON']) ??
                    TryParseAgentSetupDraftProposal(obj['Message']) ??
                    TryParseAgentSetupDraftProposal(obj['result']);
            } catch {
                parsed = null;
            }
        }
        if (!parsed) continue;
        if (verifiedSelectedAgentId && !UUIDsEqual(parsed.TargetAgentID, verifiedSelectedAgentId)) {
            continue; // Reject proposal targeting a different agent than the verified selection
        }
        return parsed;
    }
    return null;
}

@RegisterClass(BaseRemotableOperation, MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY)
export class MyAgentsScopedSetupTurnServerOperation extends BaseRemotableOperation<
    MyAgentsScopedSetupTurnInput,
    MyAgentsScopedSetupTurnOutput
> {
    public readonly OperationKey = MY_AGENTS_RUN_SCOPED_SETUP_TURN_OP_KEY;
    public override readonly RequiredScope = 'entity:update';

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(
        _input: MyAgentsScopedSetupTurnInput,
        user: UserInfo,
    ): Promise<boolean> {
        return Boolean(user?.ID && user.IsActive !== false);
    }

    protected override async InternalExecute(
        input: MyAgentsScopedSetupTurnInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<MyAgentsScopedSetupTurnOutput> {
        if (!user?.ID) {
            throw new RemoteOperationError('UNAUTHORIZED', 'Authenticated user context is required.');
        }
        const convId = input?.ConversationID?.trim();
        if (!convId || !IsValidUUID(convId)) {
            throw new RemoteOperationError('INVALID_INPUT', 'Valid ConversationID is required.');
        }
        const messageText = input?.MessageText?.trim();
        if (!messageText) {
            throw new RemoteOperationError('INVALID_INPUT', 'MessageText is required.');
        }

        const rv = RunView.FromMetadataProvider(provider);

        // Verify SelectedAgentID (if provided) belongs strictly to ContextUser.ID (even for Admins)
        let verifiedSelectedAgentId: string | null = null;
        if (input.SelectedAgentID?.trim()) {
            const candidate = input.SelectedAgentID.trim();
            if (!IsValidUUID(candidate)) {
                throw new RemoteOperationError('INVALID_INPUT', 'SelectedAgentID must be a valid UUID.');
            }
            const agentRes = await rv.RunView<{ ID: string; OwnerUserID?: string | null }>(
                {
                    EntityName: 'MJ: AI Agents',
                    Fields: ['ID', 'OwnerUserID'],
                    ExtraFilter: `ID = '${EscapeSQLString(candidate)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            if (!agentRes.Success) {
                throw new RemoteOperationError('LOAD_FAILED', 'Unable to verify selected agent ownership.');
            }
            const row = agentRes.Results?.[0] ?? null;
            if (!row?.OwnerUserID || !UUIDsEqual(row.OwnerUserID, user.ID)) {
                throw new RemoteOperationError(
                    'OWN_AGENT_ONLY_DENIED',
                    'SelectedAgentID must belong to the signed-in user.',
                );
            }
            verifiedSelectedAgentId = row.ID;
        }

        // Pin immutable setup-only CapabilityEnvelope via server-managed setter BEFORE running the turn
        const envelope = BuildMyAgentsSetupCapabilityEnvelope();
        const envelopeJson = JSON.stringify(envelope);

        const convEntity = await provider.GetEntityObject<ServerCapabilityEnvelopeConversation>(
            'MJ: Conversations',
            user,
        );
        const loaded = await convEntity.Load(convId);
        if (!loaded || !UUIDsEqual(convEntity.UserID, user.ID)) {
            throw new RemoteOperationError('NOT_FOUND', 'Conversation not found or not owned by caller.');
        }
        if (typeof convEntity.SetServerCapabilityEnvelope !== 'function') {
            throw new RemoteOperationError(
                'SERVER_ENVELOPE_UNSUPPORTED',
                'Server-managed conversation CapabilityEnvelope pinning is required.',
            );
        }
        convEntity.SetServerCapabilityEnvelope(envelopeJson);
        const saved = await convEntity.Save();
        if (!saved) {
            throw new RemoteOperationError(
                'SAVE_FAILED',
                convEntity.LatestResult?.CompleteMessage ??
                    'Failed to pin setup-only capability envelope on conversation.',
            );
        }

        // Load prior authorized conversation history and append current user message
        const historyRes = await rv.RunView<{ Role?: string | null; Message?: string | null }>(
            {
                EntityName: 'MJ: Conversation Details',
                Fields: ['Role', 'Message'],
                ExtraFilter: `ConversationID = '${EscapeSQLString(convId)}'`,
                OrderBy: '__mj_CreatedAt ASC',
                MaxRows: MAX_SETUP_HISTORY_MESSAGES,
                ResultType: 'simple',
            },
            user,
        );
        const conversationMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
        if (historyRes.Success && historyRes.Results) {
            for (const row of historyRes.Results) {
                const msg = row.Message?.trim();
                if (!msg) continue;
                const role = row.Role?.toLowerCase() === 'ai' || row.Role?.toLowerCase() === 'assistant' ? 'assistant' : 'user';
                conversationMessages.push({ role, content: msg });
            }
        }
        conversationMessages.push({ role: 'user', content: messageText });

        // Resolve platform Agent Manager via provider-scoped AIEngine
        const agentManager = await this.resolveAgentManager(provider, user);
        if (!agentManager) {
            throw new RemoteOperationError(
                'AGENT_NOT_FOUND',
                'Platform Agent Manager agent is not configured in metadata.',
            );
        }

        const runner = new AgentRunner(provider);
        const runOutcome = await runner.RunAgentInConversation(
            {
                agent: agentManager,
                conversationMessages,
                contextUser: user,
                provider,
                CapabilityEnvelope: envelope,
                data: {
                    SetupContextSurface: 'MyAgentsSetupPanel',
                    SelectedAgentID: verifiedSelectedAgentId,
                    ActivePage: input.ActivePage?.trim() || 'My Agents',
                },
            },
            {
                conversationId: convId,
                userMessage: messageText,
                createArtifacts: false,
            },
        );

        const finalMessage =
            runOutcome.agentResult.agentRun?.Message ??
            (typeof runOutcome.agentResult.payload === 'string' ? runOutcome.agentResult.payload : null) ??
            null;

        // Extract DraftProposal EXCLUSIVELY from authoritative Draft Agent Setup Change step outputs
        const runSteps = (runOutcome.agentResult.agentRun as unknown as { Steps?: ReadonlyArray<ActionStepLike> })?.Steps;
        let draftProposal = ExtractVerifiedDraftProposalFromSteps(runSteps, verifiedSelectedAgentId);
        // Re-verify TargetAgentID strictly belongs to user.ID even if verifiedSelectedAgentId was omitted
        if (draftProposal && !verifiedSelectedAgentId) {
            const targetCheck = await rv.RunView<{ OwnerUserID?: string | null }>(
                {
                    EntityName: 'MJ: AI Agents',
                    Fields: ['OwnerUserID'],
                    ExtraFilter: `ID = '${EscapeSQLString(draftProposal.TargetAgentID)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            const ownerId = targetCheck.Success ? targetCheck.Results?.[0]?.OwnerUserID : null;
            if (!ownerId || !UUIDsEqual(ownerId, user.ID)) {
                draftProposal = null;
            }
        }

        return {
            Success: runOutcome.agentResult.success,
            ConversationID: runOutcome.conversationId,
            AgentRunID: runOutcome.agentResult.agentRun?.ID ?? null,
            ConversationDetailID: runOutcome.agentResponseDetailId ?? null,
            AssistantMessage: finalMessage,
            DraftProposal: runOutcome.agentResult.success ? draftProposal : null,
            ErrorMessage: runOutcome.agentResult.success
                ? null
                : (runOutcome.agentResult.agentRun?.ErrorMessage ?? 'Scoped setup turn failed.'),
        };
    }

    private async resolveAgentManager(
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<MJAIAgentEntityExtended | null> {
        const hasScopedEngine =
            typeof AIEngineBase.GetProviderInstance === 'function' &&
            AIEngineBase.GetProviderInstance !== BaseEngine.GetProviderInstance;
        const engine = hasScopedEngine
            ? (AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase)
            : AIEngineBase.Instance;
        await engine.Config(false, user, provider);
        return engine.Agents.find((a) => UUIDsEqual(a.ID, AGENT_MANAGER_AGENT_ID)) ?? null;
    }
}
