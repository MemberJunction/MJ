import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJEntityActionEntityExtended } from '@memberjunction/actions-base';

/** Why a non-Owner's save that sets or changes `RunAsUserID` is refused. */
export const RUN_AS_USER_OWNER_ONLY_MESSAGE =
    'Only an Owner may set or change the user an entity action runs as (RunAsUserID). The binding runs ' +
    "with that user's grants on every record event it fires for, so choosing it grants those permissions " +
    'to the binding.';

/**
 * Server-side `MJ: Entity Actions` entity: only an Owner may set or change `RunAsUserID`.
 *
 * **Why.** A record event (`Validate`, `Before*`, `After*`) fires its bindings as `RunAsUserID` when
 * one is set (`EntityActionInvocationSingleRecord.ResolveRunAsUser`). Naming that user is therefore
 * the same as granting the binding that user's roles, on every save of every record it is bound to.
 * The `Developer` and `Integration` roles can write this entity, so without a guard either could
 * point a binding at a principal holding grants they do not, and borrow them through any save.
 *
 * **Who counts as an administrator.** MJ's admin-only checks read `User.Type = 'Owner'`
 * (`MJUserEntityServer`, `MJUserRoleEntityServer`), and this follows them. The other end holds too:
 * `WellKnownUserSource.GetServicePrincipal` never resolves the system user or an Owner, so a binding
 * cannot run as a superuser either way.
 *
 * **Every write path.** `Validate()` runs inside `BaseEntity.Save()`, so the rule covers GraphQL,
 * Remote Operations, the Create/Update Record actions, `mj sync push` and scripts. `Save()` is also
 * overridden because `EntitySaveOptions.ReplayOnly` force-passes validation without calling
 * `Validate()`; a non-Owner's ReplayOnly save that touches `RunAsUserID` is refused outright, as
 * `MJUserEntityServer` refuses one on `MJ: Users`.
 *
 * Saves that leave `RunAsUserID` alone — editing a binding's status, filters, params or run mode —
 * are unaffected for every caller. A caller-less save is left to `BaseEntity.CheckPermissions`,
 * which refuses it before `Validate()` runs.
 *
 * Extends {@link MJEntityActionEntityExtended} rather than the generated class so the engine's
 * `Filters`/`Invocations`/`Params` accessors remain; ClassFactory picks this class on the server
 * because it registers after actions-base loads.
 */
@RegisterClass(BaseEntity, 'MJ: Entity Actions')
export class MJEntityActionEntityServer extends MJEntityActionEntityExtended {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        if (this.RunAsUserIDChanging() && !this.callerIsOwner()) {
            result.Errors.push(
                new ValidationErrorInfo('RunAsUserID', RUN_AS_USER_OWNER_ONLY_MESSAGE, this.RunAsUserID, ValidationErrorType.Failure),
            );
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly && this.RunAsUserIDChanging() && !this.callerIsOwner()) {
            return this.refuseSave();
        }
        return super.Save(options);
    }

    /**
     * Whether this save sets or changes `RunAsUserID`: a new binding that names one, or a saved
     * binding whose value differs from the one it was loaded with. Clearing it counts too — that
     * changes which user the binding runs as.
     */
    protected RunAsUserIDChanging(): boolean {
        if (!this.IsSaved) {
            return this.RunAsUserID != null;
        }
        return this.GetFieldByName('RunAsUserID')?.Dirty ?? false;
    }

    private refuseSave(): boolean {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = this.IsSaved ? 'update' : 'create';
        result.Message = `${RUN_AS_USER_OWNER_ONLY_MESSAGE} ReplayOnly bypasses validation, where this rule is enforced.`;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }

    /**
     * True when the caller is an Owner, or when there is no caller (`CheckPermissions` refuses that
     * save before `Validate()` runs). `Type` is NCHAR, so it arrives space-padded.
     */
    private callerIsOwner(): boolean {
        const caller: UserInfo | null = this.ActiveUser;
        if (!caller) {
            return true;
        }
        return caller.Type?.trim().toLowerCase() === 'owner';
    }
}
