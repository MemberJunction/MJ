import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IMetadataProvider,
    Metadata,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';

const CHANNEL_MODE_RANK: Readonly<Record<MJAIAgentUserPolicyCommunicationChannelEntity['Mode'], number>> = {
    Disabled: 0,
    'Receive Only': 1,
    'Draft Only': 2,
    'Reply With Approval': 3,
    'Reply Autonomous': 4,
};

/**
 * Server-side governance guard for `MJ: AI Agent User Policy Communication Channels`.
 *
 * Security invariants:
 * 1. Non-Owner users may only create or modify channel rows belonging to their own parent
 *    `MJ: AI Agent User Policies` record.
 * 2. Executing agents (`AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`) can NEVER
 *    widen channel `Mode` (e.g. enabling `Receive Only`, `Reply With Approval`, or `Reply Autonomous`
 *    above `'Disabled'` on create or above `OldValue` on update).
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent User Policy Communication Channels')
export class MJAIAgentUserPolicyCommunicationChannelEntityServer extends MJAIAgentUserPolicyCommunicationChannelEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider =
                (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

            // 1. Block executing-agent widening of Mode (new rows cannot exceed 'Disabled'; updates cannot increase rank).
            const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
            if (activeAgentId && !isSystem) {
                const modeField =
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName('Mode') : undefined;
                const prevMode: MJAIAgentUserPolicyCommunicationChannelEntity['Mode'] = this.IsSaved
                    ? ((modeField?.OldValue as MJAIAgentUserPolicyCommunicationChannelEntity['Mode']) ?? 'Disabled')
                    : 'Disabled';
                const nextMode: MJAIAgentUserPolicyCommunicationChannelEntity['Mode'] = this.Mode ?? 'Disabled';
                if (CHANNEL_MODE_RANK[nextMode] > CHANNEL_MODE_RANK[prevMode]) {
                    this.recordSaveDenied(
                        `Executing agent '${activeAgentId}' cannot widen communication channel Mode from '${prevMode}' to '${nextMode}' without human approval.`
                    );
                    return false;
                }
            }

            // 2. Enforce parent policy ownership for non-system, non-Owner users.
            if (!isSystem && !isOwnerType && contextUser && provider && this.AgentUserPolicyID) {
                const parentPolicy = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
                    'MJ: AI Agent User Policies',
                    contextUser
                );
                const loaded = await parentPolicy.Load(this.AgentUserPolicyID);
                if (!loaded || !parentPolicy.UserID || !UUIDsEqual(parentPolicy.UserID, contextUser.ID)) {
                    this.recordSaveDenied(
                        'Communication channel policies are private to the owning user of the parent AI Agent User Policy.'
                    );
                    return false;
                }
            }
        }

        return super.Save(options);
    }

    private recordSaveDenied(message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = this.IsSaved ? 'update' : 'create';
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
