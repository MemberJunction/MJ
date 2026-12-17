import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    Metadata,
    UserInfo,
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

const AGENT_IMMUTABLE_ON_UPDATE_FIELDS = [
    'AgentUserPolicyID',
    'CommunicationBaseMessageTypeID',
    'CommunicationProviderID',
    'SettingsJSON',
] as const;

/**
 * Server-side governance guard for `MJ: AI Agent User Policy Communication Channels`.
 *
 * Security invariants:
 * 1. Non-Owner users may only create, modify, or delete channel rows belonging to their own
 *    parent `MJ: AI Agent User Policies` record (checking BOTH old and new `AgentUserPolicyID`
 *    on update so no caller can hijack another user's row by re-pointing it).
 * 2. Executing agents (`AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`) can NEVER
 *    widen channel `Mode`, mutate key/settings columns (`AgentUserPolicyID`,
 *    `CommunicationBaseMessageTypeID`, `CommunicationProviderID`, `SettingsJSON`), or delete
 *    existing channel rows (which would fall back to potentially wider legacy columns).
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

            // 1. Block executing-agent widening of Mode, re-keying, or SettingsJSON mutation.
            const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
            if (activeAgentId && !isSystem) {
                const modeField =
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName('Mode') : undefined;
                const prevMode: MJAIAgentUserPolicyCommunicationChannelEntity['Mode'] = this.IsSaved
                    ? ((modeField?.OldValue as MJAIAgentUserPolicyCommunicationChannelEntity['Mode']) ?? 'Disabled')
                    : 'Disabled';
                const nextMode: MJAIAgentUserPolicyCommunicationChannelEntity['Mode'] = this.Mode ?? 'Disabled';
                if (CHANNEL_MODE_RANK[nextMode] > CHANNEL_MODE_RANK[prevMode]) {
                    this.recordDenied(
                        this.IsSaved ? 'update' : 'create',
                        `Executing agent '${activeAgentId}' cannot widen communication channel Mode from '${prevMode}' to '${nextMode}' without human approval.`
                    );
                    return false;
                }
                if (this.IsSaved) {
                    for (const fieldName of AGENT_IMMUTABLE_ON_UPDATE_FIELDS) {
                        const f =
                            typeof this.GetFieldByName === 'function'
                                ? this.GetFieldByName(fieldName)
                                : undefined;
                        if (f?.Dirty) {
                            this.recordDenied(
                                'update',
                                `Executing agent '${activeAgentId}' cannot modify '${fieldName}' on communication channel policy rows.`
                            );
                            return false;
                        }
                    }
                } else if (this.SettingsJSON != null && this.SettingsJSON.trim().length > 0) {
                    this.recordDenied(
                        'create',
                        `Executing agent '${activeAgentId}' cannot set custom SettingsJSON on communication channel policy rows.`
                    );
                    return false;
                }
            }

            // 2. Enforce parent policy ownership for non-system, non-Owner users on BOTH old and new policy IDs.
            if (!isSystem && !isOwnerType && contextUser && provider) {
                const policyIdsToVerify = this.collectPolicyIdsToVerify();
                for (const policyId of policyIdsToVerify) {
                    const owns = await this.verifyPolicyOwnership(provider, policyId, contextUser);
                    if (!owns) {
                        this.recordDenied(
                            this.IsSaved ? 'update' : 'create',
                            'Communication channel policies are private to the owning user of the parent AI Agent User Policy.'
                        );
                        return false;
                    }
                }
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider =
            (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
        const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
        const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

        // Executing agents may never delete channel rows (deleting a restrictive row could fall back to legacy columns).
        const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
        if (activeAgentId && !isSystem) {
            this.recordDenied(
                'delete',
                `Executing agent '${activeAgentId}' cannot delete communication channel policy rows without human approval.`
            );
            return false;
        }

        if (!isSystem && !isOwnerType && contextUser && provider) {
            const policyIdsToVerify = this.collectPolicyIdsToVerify();
            if (policyIdsToVerify.length === 0) {
                this.recordDenied(
                    'delete',
                    'Communication channel policies are private to the owning user of the parent AI Agent User Policy.'
                );
                return false;
            }
            for (const policyId of policyIdsToVerify) {
                const owns = await this.verifyPolicyOwnership(provider, policyId, contextUser);
                if (!owns) {
                    this.recordDenied(
                        'delete',
                        'Communication channel policies are private to the owning user of the parent AI Agent User Policy.'
                    );
                    return false;
                }
            }
        }

        return super.Delete(options);
    }

    private collectPolicyIdsToVerify(): string[] {
        const ids: string[] = [];
        const add = (val: unknown) => {
            if (typeof val === 'string' && val.trim().length > 0 && !ids.some((existing) => UUIDsEqual(existing, val))) {
                ids.push(val.trim());
            }
        };
        if (this.IsSaved && typeof this.GetFieldByName === 'function') {
            add(this.GetFieldByName('AgentUserPolicyID')?.OldValue);
        }
        add(this.AgentUserPolicyID);
        return ids;
    }

    private async verifyPolicyOwnership(
        provider: IMetadataProvider,
        policyId: string,
        contextUser: UserInfo
    ): Promise<boolean> {
        const parentPolicy = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
            'MJ: AI Agent User Policies',
            contextUser
        );
        const loaded = await parentPolicy.Load(policyId);
        return Boolean(loaded && parentPolicy.UserID && UUIDsEqual(parentPolicy.UserID, contextUser.ID));
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = type;
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
