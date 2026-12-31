import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    UserInfo,
} from '@memberjunction/core';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJScheduledJobEntity, MJUserEntity } from '@memberjunction/core-entities';
import { CronExpressionHelper } from '@memberjunction/scheduling-engine';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

@RegisterClass(BaseEntity, 'MJ: Scheduled Jobs')
export class MJScheduledJobEntityServer extends MJScheduledJobEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!await this.validateOwnership()) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create',
                'A scheduled job requires a valid caller. Only the job owner or an Owner may edit it. Only an Owner may reassign it.');
        }
        this.recomputeNextRunAtIfScheduleChanged();
        return super.Save(options);
    }

    private async validateOwnership(): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        if (!caller?.IsActive || !IsValidUUID(caller.ID)) {
            return false;
        }

        const proposed = this.OwnerUserID;
        if (!this.IsSaved) {
            if (proposed == null) {
                this.OwnerUserID = caller.ID;
                return true;
            }
            return this.canAssign(caller, proposed);
        }

        const stored = this.GetFieldByName('OwnerUserID')?.OldValue as MJScheduledJobEntity['OwnerUserID'] | undefined;
        if (!caller.IsOwner) {
            return !!stored && UUIDsEqual(stored, caller.ID) && !!proposed && UUIDsEqual(proposed, caller.ID);
        }
        if (stored === undefined) {
            return false;
        }
        if (proposed === null) {
            if (this.Status === 'Active') {
                // When an Owner activates or saves an ownerless shipped job without specifying an owner,
                // assign the caller so the job does not remain ownerless and fail every run.
                if (stored === null) {
                    this.OwnerUserID = caller.ID;
                    return true;
                }
                // Never allow clearing OwnerUserID to null on an already-owned Active job.
                return false;
            }
            return stored === null || caller.IsOwner;
        }
        if (stored && UUIDsEqual(stored, proposed)) {
            return true;
        }
        return caller.IsOwner && this.canAssign(caller, proposed);
    }

    private async canAssign(caller: UserInfo, proposed: string): Promise<boolean> {
        if (!IsValidUUID(proposed)) {
            return false;
        }
        if (UUIDsEqual(proposed, caller.ID)) {
            return true;
        }

        const provider = this.ProviderToUse;
        if (!caller.IsOwner || !this.canLoadUser(provider)) {
            return false;
        }
        const owner = await provider.GetEntityObject<MJUserEntity>('MJ: Users', caller);
        return await owner.Load(proposed) && owner.IsActive === true && UUIDsEqual(owner.ID, proposed);
    }

    private canLoadUser(provider: IEntityDataProvider): provider is IEntityDataProvider & Pick<IMetadataProvider, 'GetEntityObject'> {
        return !!provider && 'GetEntityObject' in provider && typeof provider.GetEntityObject === 'function';
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        const stored = this.GetFieldByName('OwnerUserID')?.OldValue as MJScheduledJobEntity['OwnerUserID'];
        if (!caller?.IsActive || !IsValidUUID(caller.ID) || (!caller.IsOwner && !(stored && UUIDsEqual(stored, caller.ID)))) {
            return RecordOwnerOnlyRefusal(this, 'delete', 'Only the scheduled job owner or an Owner may delete it.');
        }
        return super.Delete(options);
    }

    /** Recompute NextRunAt from the new schedule when an existing job's cron or time zone changed. */
    private recomputeNextRunAtIfScheduleChanged(): void {
        if (!this.IsSaved || !this.scheduleChanged() || this.nextRunAtSetByCaller()) {
            return;
        }
        try {
            this.NextRunAt = CronExpressionHelper.GetNextRunTime(this.CronExpression, this.Timezone || 'UTC', new Date());
        } catch {
            // Invalid cron or time zone: keep the stored NextRunAt rather than guess.
        }
    }

    private scheduleChanged(): boolean {
        return ['CronExpression', 'Timezone'].some(fieldName => this.GetFieldByName(fieldName)?.Dirty === true);
    }

    private nextRunAtSetByCaller(): boolean {
        return this.NextRunAt != null && this.GetFieldByName('NextRunAt')?.Dirty === true;
    }
}
