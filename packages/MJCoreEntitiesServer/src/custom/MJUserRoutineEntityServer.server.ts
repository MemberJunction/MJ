import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { UserCache } from '@memberjunction/generic-database-provider';
import { DatabaseProviderBase } from '@memberjunction/core';
import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, RunView, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJActionEntity, MJUserRoutineEntity, MJUserRoutineRecipientEntity, MJUserRoutineRunEntity } from '@memberjunction/core-entities';
import { CronExpressionHelper, ComputeRoutineNextRunAt } from '@memberjunction/scheduling-engine';

/**
 * Server-side UserRoutine entity enforcing the scheduling + ownership invariants of the
 * User Routines feature (P1.5):
 *
 * 1. **NextRunAt maintenance** — on Save, when the schedule inputs changed (CronExpression /
 *    Timezone / StartAt dirty) or NextRunAt has never been computed, NextRunAt is recomputed
 *    via {@link ComputeRoutineNextRunAt} — the SAME cron helper the
 *    `UserRoutineDispatcherDriver` uses, including the StartAt floor. An **explicitly set**
 *    NextRunAt is always respected (the dispatcher's claim path advances it directly and
 *    must never be second-guessed here).
 * 2. **Validation** — `Validate()` rejects invalid cron expressions (and cron/timezone
 *    combinations that cannot produce a next occurrence) and any TargetType without a
 *    TargetID (the polymorphic reference has no FK, so this is the integrity backstop).
 * 3. **Ownership defense** — routines are private to their owner. Row-level security for
 *    these entities is not yet expressible via version-controlled metadata (RLS filter rows
 *    are migration-seeded reference data), so as defense-in-depth a non-Owner-type context
 *    user may only save routines they own. Owner-type users (including the system user the
 *    scheduler dispatches under) are exempt, which keeps the dispatcher's cross-user
 *    LastRunAt/NextRunAt bookkeeping working.
 * 4. **Owner attribution** — first save defaults `UserID` to the context user when unset
 *    (mirrors `MJAISkillEntityServer.CreatedByUserID`), so programmatic create paths
 *    (Create Record action, Remote Operations, scripts) attribute ownership correctly.
 */
@RegisterClass(BaseEntity, 'MJ: User Routines')
export class MJUserRoutineEntityServer extends MJUserRoutineEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.IsSaved && !this.UserID && this.ContextCurrentUser) {
            this.UserID = this.ContextCurrentUser.ID;
        }
        this.applyNextRunAtIfNeeded();
        return super.Save(options);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (this.TargetType !== 'Action' || !result.Success) return result;
        if (this.IsSaved && !['TargetType', 'TargetID', 'UserID'].some(name => this.GetFieldByName(name)?.Dirty)) return result;
        if (!await this.ownerCanRunAction()) {
            result.Errors.push(new ValidationErrorInfo('TargetID', 'The routine owner cannot run this action.',
                this.TargetID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    private async ownerCanRunAction(): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        const id = this.UserID || (!this.IsSaved && caller?.ID);
        const provider = this.ProviderToUse;
        if (!id || !caller || !this.TargetID || !(provider instanceof DatabaseProviderBase)) return false;
        try {
            const owner = UUIDsEqual(caller.ID, id) ? caller : await UserCache.Instance.FindUser({ ID: id });
            if (!owner || !UUIDsEqual(owner.ID, id) || owner.IsActive === false) return false;
            const reader = UserCache.Instance.GetSystemUser();
            if (!reader) return false;
            const action = await provider.GetEntityObject<MJActionEntity>('MJ: Actions', reader);
            return await action.Load(this.TargetID) && action.Status === 'Active' &&
                !await CheckActionRunAuthorization([action.ID], owner, provider, reader);
        } catch {
            return false;
        }
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.validateSchedule(result);
        this.validateTarget(result);
        this.validateOwnership(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    /**
     * FK cleanup before delete (see BASE_ENTITY_SERVER_PATTERNS): recipients and run
     * bookkeeping rows hang off the routine via RoutineID, so they're removed first —
     * otherwise deleting any routine that has ever run fails on the FK. The underlying
     * Agent Run / Prompt Run / Action Execution Log records the runs LINK to are
     * independent and remain — that's where the real telemetry/audit lives.
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const deps = await this.deleteDependents();
        if (!deps) {
            return false;
        }
        return super.Delete(options);
    }

    /** Deletes recipient + run rows for this routine. Returns false (with LatestResult intact on the failing row) on the first failure. */
    private async deleteDependents(): Promise<boolean> {
        const rv = new RunView(this.RunViewProviderToUse);
        const [recipients, runs] = await rv.RunViews(
            [
                { EntityName: 'MJ: User Routine Recipients', ExtraFilter: `RoutineID='${this.ID}'`, ResultType: 'entity_object' },
                { EntityName: 'MJ: User Routine Runs', ExtraFilter: `RoutineID='${this.ID}'`, ResultType: 'entity_object' },
            ],
            this.ContextCurrentUser,
        );
        const rows: BaseEntity[] = [
            ...((recipients.Success ? recipients.Results : []) as MJUserRoutineRecipientEntity[]),
            ...((runs.Success ? runs.Results : []) as MJUserRoutineRunEntity[]),
        ];
        for (const row of rows) {
            if (!(await row.Delete())) {
                return false;
            }
        }
        return true;
    }

    /**
     * Recompute NextRunAt when the schedule changed or it was never computed — unless the
     * caller explicitly set NextRunAt on this save (dirty), which always wins (the
     * dispatcher's optimistic claim advances NextRunAt directly).
     */
    private applyNextRunAtIfNeeded(): void {
        // Only a dirty NON-NULL NextRunAt is an explicit claim/advance ("run now", the
        // dispatcher's optimistic claim) and wins. A null can never be a claim — and the
        // GraphQL create path marks every client-provided field dirty, including a
        // client's untouched null, so a null-dirty NextRunAt must not suppress the
        // initial computation (it previously left new UI-created routines unscheduled
        // until the dispatcher's seeding sweep).
        //
        // On an unsaved record a non-null NextRunAt is always the caller's explicit time. Field Dirty
        // cannot tell us so there: after NewRecord() a field's first write also becomes its OldValue,
        // so a one-shot built with a default cron that is then cleared reads as "schedule changed,
        // NextRunAt not dirty" and would be recomputed to null (no cron, no StartAt), after which the
        // dispatcher's post-run roll-up disables it.
        const explicitlySet = this.NextRunAt != null
            && (!this.IsSaved || this.GetFieldByName('NextRunAt')?.Dirty === true);
        if (explicitlySet) {
            return;
        }
        const scheduleChanged = ['CronExpression', 'Timezone', 'StartAt', 'ScheduleMode']
            .some(fieldName => this.GetFieldByName(fieldName)?.Dirty === true);
        if (this.NextRunAt != null && !scheduleChanged) {
            return;
        }
        try {
            this.NextRunAt = ComputeRoutineNextRunAt(
                this.CronExpression,
                this.Timezone,
                new Date(),
                this.StartAt,
                this.ScheduleMode ?? 'Recurring'
            );
        } catch {
            // Invalid cron/timezone — leave NextRunAt untouched; Validate() reports the
            // problem and fails the save with a meaningful message.
        }
    }

    /** Reject invalid cron expressions and cron/timezone combinations that cannot compute a next occurrence. */
    private validateSchedule(result: ValidationResult): void {
        const mode: MJUserRoutineEntity['ScheduleMode'] = this.ScheduleMode ?? 'Recurring';
        const hasCron = this.CronExpression != null && this.CronExpression.trim().length > 0;

        if (!hasCron) {
            if (mode === 'OneShot' || (mode === 'Adaptive' && this.RoutineType === 'AgentWake')) {
                return;
            }
            result.Errors.push(new ValidationErrorInfo(
                'CronExpression',
                `CronExpression is required when ScheduleMode is '${mode}'.`,
                this.CronExpression,
                ValidationErrorType.Failure
            ));
            return;
        }

        const cronResult = CronExpressionHelper.ValidateExpression(this.CronExpression!);
        if (!cronResult.Success) {
            result.Errors.push(...cronResult.Errors);
            return;
        }
        try {
            ComputeRoutineNextRunAt(this.CronExpression, this.Timezone, new Date(), this.StartAt, mode);
        } catch (error) {
            result.Errors.push(new ValidationErrorInfo(
                'CronExpression',
                `Cannot compute a next run time from CronExpression '${this.CronExpression}' with Timezone '${this.Timezone}': ` +
                `${error instanceof Error ? error.message : String(error)}`,
                this.CronExpression,
                ValidationErrorType.Failure
            ));
        }
    }

    /** The polymorphic TargetID has no FK — require it whenever a TargetType is set. */
    private validateTarget(result: ValidationResult): void {
        if (this.TargetType && !this.TargetID) {
            result.Errors.push(new ValidationErrorInfo(
                'TargetID',
                `TargetID is required — a routine with TargetType '${this.TargetType}' must reference a ${this.TargetType} record.`,
                this.TargetID,
                ValidationErrorType.Failure
            ));
        }
    }

    /**
     * Defense-in-depth ownership gate: a non-Owner-type context user may only save routines
     * they own, and only with themselves as the owner. Both the PRE-save owner and the new
     * UserID must be the caller. Owner-type users — admins and the scheduler's system user —
     * are exempt.
     */
    private validateOwnership(result: ValidationResult): void {
        const user = this.ContextCurrentUser;
        if (!user || user.Type?.trim().toLowerCase() === 'owner') {
            return;
        }
        const preSaveOwnerId = (this.GetFieldByName('UserID')?.OldValue as string | null | undefined) ?? this.UserID;
        const ownerIds = [preSaveOwnerId, this.UserID];
        if (ownerIds.some(ownerId => ownerId && !UUIDsEqual(ownerId, user.ID))) {
            result.Errors.push(new ValidationErrorInfo(
                'UserID',
                'Routines are private to their owner — you can only modify routines you own.',
                this.UserID,
                ValidationErrorType.Failure
            ));
        }
    }
}
