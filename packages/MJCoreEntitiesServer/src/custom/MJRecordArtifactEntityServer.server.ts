import {
    BaseEntity,
    BaseEntityResult,
    RunView,
    WellKnownUserSource,
    type EntityDeleteOptions,
    type EntitySaveOptions,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { MJRecordArtifactEntity } from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass } from '@memberjunction/global';
import { AsyncLocalStorage } from 'node:async_hooks';

const privilege = new AsyncLocalStorage<{ Target: BaseEntity; Active: boolean }>();

/** A server-only capability scoped to one entity instance and one awaited operation. */
export async function RunWithWorkflowDraftRolePrivilege<T>(target: BaseEntity, work: () => Promise<T>): Promise<T> {
    const scope = { Target: target, Active: true };
    return privilege.run(scope, async () => {
        try {
            return await work();
        } finally {
            scope.Active = false;
        }
    });
}

export function HasWorkflowDraftRolePrivilege(target: BaseEntity): boolean {
    const scope = privilege.getStore();
    return !!scope?.Active && scope.Target === target;
}

export function IsWorkflowDraftRole(role: string): boolean {
    return typeof role === 'string' && role.normalize('NFKC').trim().toLowerCase() === 'workflow draft';
}

/** Fail closed on failed lookups. Pinning also overrides trusted agent and compaction writes. */
export async function IsWorkflowReceipt(id: string, provider: IMetadataProvider, user: UserInfo): Promise<boolean> {
    if (!provider || !user || !IsValidUUID(id)) return true;
    // fls-guard: only a boolean pin check leaves this method. Caller RLS can hide
    // the link, but must never make a protected workflow receipt mutable.
    const system = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!system) return true;
    const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJRecordArtifactEntity, 'ID'>>(
        {
            EntityName: 'MJ: Record Artifacts',
            ExtraFilter: "Role='Workflow Draft' AND PinnedArtifactVersionID=@id",
            Parameters: { id },
            Fields: ['ID'],
            ResultType: 'simple',
            MaxRows: 1,
            SkipTotalRowCount: true,
            BypassCache: true,
        },
        system
    );
    return !result.Success || result.Results.length > 0;
}

@RegisterClass(BaseEntity, 'MJ: Record Artifacts')
export class MJRecordArtifactEntityServer extends MJRecordArtifactEntity {
    /** Called by the provider-bound workflow operation through its server interface. */
    public RunWithWorkflowDraftRolePrivilege<T>(work: () => Promise<T>): Promise<T> {
        return RunWithWorkflowDraftRolePrivilege(this, work);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (await this.denied()) return this.rejectWrite(this.IsSaved ? 'update' : 'create');
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (await this.denied(true)) return this.rejectWrite('delete');
        return super.Delete(options);
    }

    private async denied(deleting = false): Promise<boolean> {
        if (HasWorkflowDraftRolePrivilege(this)) return false;
        if (IsWorkflowDraftRole(this.Role) || IsWorkflowDraftRole(this.GetFieldByName('Role')?.OldValue)) return true;
        if (!deleting && !this.IsSaved) return false;
        const user = this.ContextCurrentUser;
        if (!user || !IsValidUUID(this.ID)) return true;
        // Re-read the stored role even on a key-only delete or a partial update.
        const result = await new RunView(this.RunViewProviderToUse).RunView<Pick<MJRecordArtifactEntity, 'Role'>>(
            {
                EntityName: 'MJ: Record Artifacts',
                ExtraFilter: 'ID=@id',
                Parameters: { id: this.ID },
                Fields: ['Role'],
                ResultType: 'simple',
                BypassCache: true,
            },
            user
        );
        return !result.Success || result.Results.length !== 1 || IsWorkflowDraftRole(result.Results[0].Role);
    }

    private rejectWrite(type: 'create' | 'update' | 'delete'): false {
        const failure = new BaseEntityResult();
        failure.Type = type;
        failure.Success = false;
        failure.Message = 'Workflow Draft links are reserved for workflow operations.';
        this.ResultHistory.push(failure);
        return false;
    }
}
