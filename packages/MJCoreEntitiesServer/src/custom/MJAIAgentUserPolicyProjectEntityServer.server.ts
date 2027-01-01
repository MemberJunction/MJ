import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJAIAgentUserPolicyEntity,
    MJAIAgentUserPolicyProjectEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';

function isMetadataProvider(candidate: unknown): candidate is IMetadataProvider {
    return Boolean(
        candidate &&
            typeof candidate === 'object' &&
            'Entities' in candidate &&
            'GetEntityObject' in candidate,
    );
}

/**
 * Server-side governance guard for `MJ: AI Agent User Policy Projects`.
 *
 * Security invariants:
 * 1. Fails closed if `contextUser` or `provider` is unavailable (never skips authorization).
 * 2. Non-Owner users may only create, update, or delete rows belonging to their own
 *    parent `MJ: AI Agent User Policies` record (checking BOTH old and new policy IDs).
 * 3. Executing agents (`AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`)
 *    cannot modify or delete their own project-scope allow/exclude lists without human approval.
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent User Policy Projects')
export class MJAIAgentUserPolicyProjectEntityServer extends MJAIAgentUserPolicyProjectEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider = this.resolveMetadataProvider();
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

            const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
            if (activeAgentId && !isSystem) {
                this.recordDenied(
                    this.IsSaved ? 'update' : 'create',
                    `Executing agent '${activeAgentId}' cannot modify AI Agent User Policy project scope entries without human approval.`,
                );
                return false;
            }

            if (!isSystem) {
                if (!contextUser || !provider) {
                    this.recordDenied(
                        this.IsSaved ? 'update' : 'create',
                        'Authenticated user context and metadata provider are required to modify agent project scope entries.',
                    );
                    return false;
                }
                if (!isOwnerType) {
                    const policyIds = this.collectPolicyIdsToVerify();
                    if (policyIds.length === 0) {
                        this.recordDenied(
                            this.IsSaved ? 'update' : 'create',
                            'A valid AIAgentUserPolicyID is required.',
                        );
                        return false;
                    }
                    for (const policyId of policyIds) {
                        const owns = await this.verifyPolicyOwnership(provider, policyId, contextUser);
                        if (!owns) {
                            this.recordDenied(
                                this.IsSaved ? 'update' : 'create',
                                'Agent project scope policies are private to the owning user of the parent AI Agent User Policy.',
                            );
                            return false;
                        }
                    }
                }
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider = this.resolveMetadataProvider();
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

            const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
            if (activeAgentId && !isSystem) {
                this.recordDenied(
                    'delete',
                    `Executing agent '${activeAgentId}' cannot delete AI Agent User Policy project scope entries without human approval.`,
                );
                return false;
            }

            if (!isSystem) {
                if (!contextUser || !provider) {
                    this.recordDenied(
                        'delete',
                        'Authenticated user context and metadata provider are required to delete agent project scope entries.',
                    );
                    return false;
                }
                if (!isOwnerType) {
                    const policyIds = this.collectPolicyIdsToVerify();
                    if (policyIds.length === 0) {
                        this.recordDenied(
                            'delete',
                            'Agent project scope policies are private to the owning user of the parent AI Agent User Policy.',
                        );
                        return false;
                    }
                    for (const policyId of policyIds) {
                        const owns = await this.verifyPolicyOwnership(provider, policyId, contextUser);
                        if (!owns) {
                            this.recordDenied(
                                'delete',
                                'Agent project scope policies are private to the owning user of the parent AI Agent User Policy.',
                            );
                            return false;
                        }
                    }
                }
            }
        }

        return super.Delete(options);
    }

    private resolveMetadataProvider(): IMetadataProvider | null {
        const candidate: unknown = this.ProviderToUse;
        return isMetadataProvider(candidate) ? candidate : null;
    }

    private collectPolicyIdsToVerify(): string[] {
        const ids: string[] = [];
        const add = (val: unknown) => {
            if (typeof val === 'string' && val.trim().length > 0 && !ids.some((existing) => UUIDsEqual(existing, val))) {
                ids.push(val.trim());
            }
        };
        if (this.IsSaved && typeof this.GetFieldByName === 'function') {
            add(this.GetFieldByName('AIAgentUserPolicyID')?.OldValue);
        }
        add(this.AIAgentUserPolicyID);
        return ids;
    }

    private async verifyPolicyOwnership(
        provider: IMetadataProvider,
        policyId: string,
        contextUser: UserInfo,
    ): Promise<boolean> {
        const policy = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
            'MJ: AI Agent User Policies',
            contextUser,
        );
        const loaded = await policy.Load(policyId);
        if (!loaded) {
            return false;
        }
        return UUIDsEqual(policy.UserID, contextUser.ID);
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
