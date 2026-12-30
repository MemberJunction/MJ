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
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

@RegisterClass(BaseEntity, 'MJ: Scheduled Jobs')
export class MJScheduledJobEntityServer extends MJScheduledJobEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!await this.validateOwnership()) {
            return RecordOwnerOnlyRefusal(
                this,
                this.IsSaved ? 'update' : 'create',
                'A scheduled job requires a valid caller. Only the job owner or an Owner may edit it. Only an Owner may reassign it.'
            );
        }
        this.recomputeNextRunAtIfScheduleChanged();
        return super.Save(options);
    }

    private recomputeNextRunAtIfScheduleChanged(): void {
        const scheduleChanged = !this.IsSaved ||
            this.GetFieldByName('CronExpression')?.Dirty === true ||
            this.GetFieldByName('Timezone')?.Dirty === true ||
            this.GetFieldByName('Status')?.Dirty === true;
        if (!scheduleChanged || this.Status !== 'Active' || !this.CronExpression) return;
        const nextRun = CronExpressionHelper.GetNextRunTime(this.CronExpression, this.Timezone || 'UTC');
        if (nextRun) {
            this.NextRunAt = nextRun;
        }
    }

    private async validateOwnership(): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        if (!caller?.IsActive || !IsValidUUID(caller.ID)) {
            return false;
        }

        const isOwner = CallerIsOwner(caller);
        const proposed = this.OwnerUserID;
        if (!this.IsSaved) {
            if (proposed == null) {
                this.OwnerUserID = caller.ID;
                return true;
            }
            return this.canAssign(caller, proposed);
        }

        const stored = this.GetFieldByName('OwnerUserID')?.OldValue as MJScheduledJobEntity['OwnerUserID'] | undefined;
        if (!isOwner) {
            return !!stored && UUIDsEqual(stored, caller.ID) && !!proposed && UUIDsEqual(proposed, caller.ID);
        }
        if (stored === undefined) {
            return false;
        }
        if (proposed === null) {
            return stored === null || isOwner;
        }
        if (stored && UUIDsEqual(stored, proposed)) {
            return true;
        }
        return isOwner && this.canAssign(caller, proposed);
    }

    private async canAssign(caller: UserInfo, proposed: string): Promise<boolean> {
        if (!IsValidUUID(proposed)) {
            return false;
        }
        if (UUIDsEqual(proposed, caller.ID)) {
            return true;
        }

        const provider = this.ProviderToUse;
        if (!CallerIsOwner(caller) || !this.canLoadUser(provider)) {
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
        if (!caller?.IsActive || !IsValidUUID(caller.ID) || (!CallerIsOwner(caller) && !(stored && UUIDsEqual(stored, caller.ID)))) {
            return RecordOwnerOnlyRefusal(this, 'delete', 'Only the scheduled job owner or an Owner may delete it.');
        }
        return super.Delete(options);
    }
}
