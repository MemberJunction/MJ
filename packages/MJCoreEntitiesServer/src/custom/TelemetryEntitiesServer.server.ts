import { BaseEntity, EntityPermissionType, RunView, WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import { RegisterClass, ValidationErrorInfo, ValidationErrorType, type ValidationResult } from '@memberjunction/global';
import {
    MJTelemetryAuditLogEntity,
    MJTelemetryConfigEntity,
    MJTelemetryOutboundQueueEntity,
    MJTelemetryWatermarkEntity,
} from '@memberjunction/core-entities';

const SYSTEM_WRITE_MESSAGE = "Only the server's own telemetry code writes these rows.";
const AUDIT_IMMUTABLE_MESSAGE = 'Telemetry audit log rows cannot be updated or deleted.';
const ONE_CONFIG_ROW_MESSAGE = 'Only one telemetry config row may exist.';

function isWrite(type: EntityPermissionType): boolean {
    return type === EntityPermissionType.Create || type === EntityPermissionType.Update || type === EntityPermissionType.Delete;
}

/** False, or throws the message when the caller asked for an error. */
function refuse(message: string, throwError: boolean): false {
    if (throwError) throw new Error(message);
    return false;
}

/**
 * The refusal of a write by a user other than the system user, or null when the write may go on
 * to the ordinary permission check.
 */
function systemUserWriteRefusal(type: EntityPermissionType, user: UserInfo | undefined, throwError: boolean): false | null {
    if (!isWrite(type) || WellKnownUserSource.Instance.IsSystemUser(user)) return null;
    return refuse(SYSTEM_WRITE_MESSAGE, throwError);
}

/**
 * Server subclass for `MJ: Telemetry Configs`. Only the server's own telemetry code writes these
 * rows, as the system user. There is one config row per install: a second insert is refused.
 */
@RegisterClass(BaseEntity, 'MJ: Telemetry Configs')
export class MJTelemetryConfigEntityServer extends MJTelemetryConfigEntity {
    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        return systemUserWriteRefusal(type, this.ActiveUser, throwError) ?? super.CheckPermissions(type, throwError);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!this.IsSaved && (await this.configRowExists())) {
            result.Success = false;
            result.Errors.push(new ValidationErrorInfo('ID', ONE_CONFIG_ROW_MESSAGE, null, ValidationErrorType.Failure));
        }
        return result;
    }

    /** True when a config row is already stored. Reads the database, not a cache. */
    private async configRowExists(): Promise<boolean> {
        const result = await new RunView(this.RunViewProviderToUse).RunView<{ ID: string }>({
            EntityName: 'MJ: Telemetry Configs',
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        }, this.ActiveUser);
        if (!result.Success) throw new Error(`Could not check for an existing telemetry config row: ${result.ErrorMessage}`);
        return result.Results.length > 0;
    }
}

/** Server subclass for `MJ: Telemetry Watermarks`. Only the server's own telemetry code writes these rows, as the system user. */
@RegisterClass(BaseEntity, 'MJ: Telemetry Watermarks')
export class MJTelemetryWatermarkEntityServer extends MJTelemetryWatermarkEntity {
    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        return systemUserWriteRefusal(type, this.ActiveUser, throwError) ?? super.CheckPermissions(type, throwError);
    }
}

/** Server subclass for `MJ: Telemetry Outbound Queues`. Only the server's own telemetry code writes these rows, as the system user. */
@RegisterClass(BaseEntity, 'MJ: Telemetry Outbound Queues')
export class MJTelemetryOutboundQueueEntityServer extends MJTelemetryOutboundQueueEntity {
    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        return systemUserWriteRefusal(type, this.ActiveUser, throwError) ?? super.CheckPermissions(type, throwError);
    }
}

/**
 * Server subclass for `MJ: Telemetry Audit Logs`. The audit log is insert-only: only the server's
 * own telemetry code inserts rows, as the system user, and no user can update or delete one.
 */
@RegisterClass(BaseEntity, 'MJ: Telemetry Audit Logs')
export class MJTelemetryAuditLogEntityServer extends MJTelemetryAuditLogEntity {
    public override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Update || type === EntityPermissionType.Delete) return refuse(AUDIT_IMMUTABLE_MESSAGE, throwError);
        return systemUserWriteRefusal(type, this.ActiveUser, throwError) ?? super.CheckPermissions(type, throwError);
    }
}
