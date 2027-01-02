import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    CheckRestrictedFileIdReuseForEntityRecordLink,
    ConsumeFileEntityRecordLinkActingUser,
    EvaluateRestrictedRenditionWideningForAudience,
    ExtractUuidFromFileRecordLinkKey,
    MJFileEntityRecordLinkEntity,
    RecordRestrictedEntitlementDenial,
    type ResolvedAudienceSnapshot
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsServerSystemUser, ResolveMetadataProvider } from './ArtifactSecurityHookHelpers';
import { VerifyCallerCanReadFile } from './fileAccessGuard';

const FILE_ENTITY_RECORD_LINKS_ENTITY_NAME = 'MJ: File Entity Record Links';
const ARTIFACT_RENDITIONS_ENTITY_NAME = 'MJ: Artifact Renditions';

const EMPTY_AUDIENCE: ResolvedAudienceSnapshot = {
    ReaderUserIDs: [],
    HasBroadOrDynamicAudience: false,
    BroadAudienceReasons: []
};

const SENSITIVE_LINK_FIELDS = ['FileID', 'EntityID', 'RecordID'] as const;
type SensitiveLinkFieldName = (typeof SENSITIVE_LINK_FIELDS)[number];

interface LinkFieldOldValueState {
    HasOldValue: boolean;
    OldValue: string | null | undefined;
    CurrentValue: string | null;
    Dirty: boolean;
}

interface PersistedLinkTarget {
    Ok: boolean;
    EntityID: string | null;
    RecordID: string | null;
    RecordUUID: string | null;
    Error?: string;
}

interface PersistedRenditionRestrictionRow {
    ID?: string;
    ContainsRestrictedData?: boolean;
    DataPolicyJSON?: string | null;
}

function readLinkFieldState(
    entity: MJFileEntityRecordLinkEntity,
    fieldName: SensitiveLinkFieldName
): LinkFieldOldValueState {
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : null;
    const rawCur = entity[fieldName];
    const curStr = typeof rawCur === 'string' && rawCur.trim().length > 0 ? rawCur.trim() : null;

    if (!field || field.OldValue === undefined) {
        return {
            HasOldValue: false,
            OldValue: undefined,
            CurrentValue: curStr,
            Dirty: true // Fail closed when field change tracking is unavailable
        };
    }

    const rawOld = field.OldValue;
    const oldStr = typeof rawOld === 'string' && rawOld.trim().length > 0 ? rawOld.trim() : null;
    const same =
        oldStr === curStr ||
        (oldStr !== null &&
            curStr !== null &&
            IsValidUUID(oldStr) &&
            IsValidUUID(curStr) &&
            UUIDsEqual(oldStr, curStr));

    return {
        HasOldValue: true,
        OldValue: oldStr,
        CurrentValue: curStr,
        Dirty: !same
    };
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    const cached = UserCache.Instance.GetSystemUser();
    if (cached) {
        return cached;
    }
    return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
}

/**
 * Server-side entity subclass for `MJ: File Entity Record Links`.
 *
 * Enforces restricted-data file governance whenever a file belonging to a
 * `ContainsRestrictedData = true` rendition (either as `ArtifactRendition.FileID` or as a linked
 * sidecar file such as captions, posters, waveform peaks, or masks) is linked, re-pointed, or
 * detached:
 * 1. On create or update of `FileID` / `EntityID` / `RecordID`, resolves the target artifact(s)
 *    for `MJ: Artifacts`, `MJ: Artifact Versions`, and `MJ: Artifact Renditions` targets and
 *    enforces {@link CheckRestrictedFileIdReuseForEntityRecordLink} against the calling user and
 *    every existing reader of the target artifact(s). Fails closed when a restricted file is
 *    linked to any other entity type whose audience cannot be resolved.
 * 2. Supports trusted system-user saves acting on behalf of a non-system user registered via
 *    {@link SetFileEntityRecordLinkActingUser}.
 * 3. On update or delete by a non-system caller, prevents detaching, re-pointing, or deleting a
 *    link attached to an existing `ContainsRestrictedData = true` rendition unless the caller
 *    satisfies that rendition's `DataPolicyJSON`.
 */
@RegisterClass(BaseEntity, 'MJ: File Entity Record Links')
export class MJFileEntityRecordLinkEntityServer extends MJFileEntityRecordLinkEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const delegatedActor = ConsumeFileEntityRecordLinkActingUser(this);

        const isNew = !this.IsSaved;
        const action: 'create' | 'update' = isNew ? 'create' : 'update';
        const contextUser = this.ContextCurrentUser;
        const effectiveActor = delegatedActor ?? contextUser;
        const provider = ResolveMetadataProvider(this.ProviderToUse, effectiveActor);

        if (provider?.ProviderType !== 'Database') {
            return super.Save(options);
        }

        if (IsServerSystemUser(effectiveActor)) {
            return super.Save(options);
        }

        const keyFieldDirty =
            isNew || SENSITIVE_LINK_FIELDS.some((fieldName) => readLinkFieldState(this, fieldName).Dirty);

        if (!isNew && keyFieldDirty) {
            const detachAllowed = await this.enforcePriorRestrictedRenditionLinkPolicy(
                provider,
                effectiveActor,
                'update',
                'detaching or re-pointing a file linked to a restricted rendition'
            );
            if (!detachAllowed) {
                return false;
            }
        }

        if (keyFieldDirty) {
            const rawFileId = typeof this.FileID === 'string' ? this.FileID.trim() : '';
            if (rawFileId.length > 0) {
                const fileReadCheck = await VerifyCallerCanReadFile(provider, rawFileId, effectiveActor);
                if (!fileReadCheck.Allowed) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJFileEntityRecordLinkEntityServer',
                        effectiveActor,
                        fileReadCheck.Reason ??
                            'Permission denied: caller does not have read access to the referenced FileID.',
                        action
                    );
                }
            }

            const reuseGuard = await CheckRestrictedFileIdReuseForEntityRecordLink(provider, {
                FileID: this.FileID,
                TargetEntityID: this.EntityID,
                TargetEntityName: this.Entity,
                TargetRecordID: this.RecordID,
                TargetRecordUUID: this.RecordUUID,
                Actor: effectiveActor
            });
            if (!reuseGuard.Allowed) {
                return RecordRestrictedEntitlementDenial(
                    this,
                    'MJFileEntityRecordLinkEntityServer',
                    effectiveActor,
                    reuseGuard.Reason ??
                        'Caller is not entitled to link a restricted rendition FileID to this record.',
                    action
                );
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const actor = this.ContextCurrentUser;
        const provider = ResolveMetadataProvider(this.ProviderToUse, actor);

        if (provider?.ProviderType !== 'Database' || IsServerSystemUser(actor)) {
            return super.Delete(options);
        }

        const deleteAllowed = await this.enforcePriorRestrictedRenditionLinkPolicy(
            provider,
            actor,
            'delete',
            'deleting a file link on a restricted rendition'
        );
        if (!deleteAllowed) {
            return false;
        }

        return super.Delete(options);
    }

    private async enforcePriorRestrictedRenditionLinkPolicy(
        provider: IMetadataProvider,
        actor: UserInfo | null | undefined,
        action: 'update' | 'delete',
        operationDescription: string
    ): Promise<boolean> {
        const renditionsEntity = provider.EntityByName(ARTIFACT_RENDITIONS_ENTITY_NAME);
        if (!renditionsEntity) {
            return true;
        }

        const persistedTarget = await this.resolvePersistedLinkTarget(provider);
        if (!persistedTarget.Ok) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJFileEntityRecordLinkEntityServer',
                actor,
                persistedTarget.Error ??
                    `Unable to verify prior file link governance before ${operationDescription}.`,
                action
            );
        }

        if (
            !persistedTarget.EntityID ||
            !IsValidUUID(persistedTarget.EntityID) ||
            !UUIDsEqual(persistedTarget.EntityID, renditionsEntity.ID)
        ) {
            return true;
        }

        const priorRenditionId = ExtractUuidFromFileRecordLinkKey(
            persistedTarget.RecordUUID,
            persistedTarget.RecordID,
            renditionsEntity
        );
        if (!priorRenditionId) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJFileEntityRecordLinkEntityServer',
                actor,
                `Cannot resolve prior rendition UUID before ${operationDescription}.`,
                action
            );
        }

        const systemUser = await resolveSystemUser(provider);
        if (!systemUser) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJFileEntityRecordLinkEntityServer',
                actor,
                `Cannot verify prior restricted rendition policy before ${operationDescription} because the system user is unavailable.`,
                action
            );
        }

        const rv = RunView.FromMetadataProvider(provider);
        const params: RunViewParams = {
            EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
            ExtraFilter: `ID = '${EscapeSQLString(priorRenditionId)}'`,
            Fields: ['ID', 'ContainsRestrictedData', 'DataPolicyJSON'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple'
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<PersistedRenditionRestrictionRow>(params, systemUser);
        if (!res.Success) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJFileEntityRecordLinkEntityServer',
                actor,
                `Cannot verify prior restricted rendition policy before ${operationDescription}: ${
                    res.ErrorMessage ?? 'query failed'
                }.`,
                action
            );
        }

        const priorRendition = res.Results?.[0];
        if (!priorRendition || !priorRendition.ContainsRestrictedData) {
            return true;
        }

        if (!actor) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJFileEntityRecordLinkEntityServer',
                actor,
                `Authenticated user context is required when ${operationDescription}.`,
                action
            );
        }

        const decision = EvaluateRestrictedRenditionWideningForAudience(
            typeof priorRendition.DataPolicyJSON === 'string' ? priorRendition.DataPolicyJSON : null,
            actor,
            provider,
            EMPTY_AUDIENCE,
            operationDescription
        );
        if (!decision.Allowed) {
            return RecordRestrictedEntitlementDenial(
                this,
                'MJFileEntityRecordLinkEntityServer',
                actor,
                decision.Reason ??
                    'Caller is not entitled to detach, re-point, or delete a file linked to a restricted rendition.',
                action
            );
        }

        return true;
    }

    private async resolvePersistedLinkTarget(provider: IMetadataProvider): Promise<PersistedLinkTarget> {
        const entityIdField = readLinkFieldState(this, 'EntityID');
        const recordIdField = readLinkFieldState(this, 'RecordID');

        if (entityIdField.HasOldValue && recordIdField.HasOldValue) {
            return {
                Ok: true,
                EntityID: entityIdField.OldValue ?? null,
                RecordID: recordIdField.OldValue ?? null,
                RecordUUID: null
            };
        }

        if (this.ID && IsValidUUID(this.ID)) {
            const systemUser = await resolveSystemUser(provider);
            if (!systemUser) {
                return {
                    Ok: false,
                    EntityID: null,
                    RecordID: null,
                    RecordUUID: null,
                    Error: 'Cannot verify persisted file link target because the system user is unavailable.'
                };
            }
            const rv = RunView.FromMetadataProvider(provider);
            const lookupParams: RunViewParams = {
                EntityName: FILE_ENTITY_RECORD_LINKS_ENTITY_NAME,
                ExtraFilter: `ID = '${EscapeSQLString(this.ID.trim())}'`,
                Fields: ['ID', 'EntityID', 'RecordID', 'RecordUUID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            };
            ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(lookupParams);
            const res = await rv.RunView<{
                EntityID?: string | null;
                RecordID?: string | null;
                RecordUUID?: string | null;
            }>(lookupParams, systemUser);
            if (!res.Success) {
                return {
                    Ok: false,
                    EntityID: null,
                    RecordID: null,
                    RecordUUID: null,
                    Error: `Cannot verify persisted file link target: ${res.ErrorMessage ?? 'query failed'}.`
                };
            }
            const persisted = res.Results?.[0];
            if (persisted) {
                return {
                    Ok: true,
                    EntityID: typeof persisted.EntityID === 'string' ? persisted.EntityID.trim() : null,
                    RecordID: typeof persisted.RecordID === 'string' ? persisted.RecordID.trim() : null,
                    RecordUUID: typeof persisted.RecordUUID === 'string' ? persisted.RecordUUID.trim() : null
                };
            }
        }

        return {
            Ok: true,
            EntityID: entityIdField.HasOldValue ? (entityIdField.OldValue ?? null) : entityIdField.CurrentValue,
            RecordID: recordIdField.HasOldValue ? (recordIdField.OldValue ?? null) : recordIdField.CurrentValue,
            RecordUUID: typeof this.RecordUUID === 'string' ? this.RecordUUID.trim() : null
        };
    }
}

export function LoadMJFileEntityRecordLinkEntityServer(): void {
    // Module registration helper
}
