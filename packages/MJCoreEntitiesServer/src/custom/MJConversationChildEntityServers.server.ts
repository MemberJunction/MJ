import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    MJAgentChannelEntity,
    MJConversationArtifactEntity,
    MJConversationBranchEntityExtended,
    MJConversationDetailArtifactEntity,
    MJConversationDetailRatingEntity,
    MJConversationSkillEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { HydrateChildForeignKeyByRowIds } from './ConversationChildReadHelpers';
import { HydrateConversationRows, UserCanWriteConversation } from './ConversationReadSecurityHook';
import { EnforceConversationEntityRecordReadAccess } from './ConversationSingleRecordReadHelper';

function recordChildSaveDenied(entity: BaseEntity, message: string): false {
    const result = new BaseEntityResult();
    result.StartedAt = new Date();
    result.Success = false;
    result.Type = entity.IsSaved ? 'update' : 'create';
    result.Message = message;
    result.EndedAt = new Date();
    entity.RegisterResultHistoryEntry(result);
    return false;
}

async function resolveChildLookupUser(provider: IMetadataProvider, fallbackActor: UserInfo): Promise<UserInfo> {
    return (
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        fallbackActor
    );
}

export async function VerifyCallerCanReadArtifactVersion(
    provider: IMetadataProvider,
    actor: UserInfo,
    artifactVersionId: string
): Promise<string | null> {
    if (!IsValidUUID(artifactVersionId)) {
        return 'A valid ArtifactVersionID is required to link an artifact to a conversation.';
    }
    const lookupUser = await resolveChildLookupUser(provider, actor);
    const rv = RunView.FromMetadataProvider(provider);
    const versionParams: RunViewParams = {
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ID='${EscapeSQLString(artifactVersionId)}'`,
        Fields: ['ID', 'ArtifactID'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple',
    };
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(versionParams);
    const versionRes = await rv.RunView<{ ID?: string; ArtifactID?: string | null }>(versionParams, lookupUser);
    if (!versionRes.Success) {
        return 'Unable to verify read access to the referenced artifact version.';
    }
    const artifactId = versionRes.Results?.[0]?.ArtifactID?.trim();
    if (!artifactId || !IsValidUUID(artifactId)) {
        return 'Permission denied: referenced artifact version was not found or is not readable.';
    }
    const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, artifactId, actor);
    if (!perms?.CanRead) {
        return 'Permission denied: you do not have read access to the referenced artifact.';
    }
    const canReadVersion = await ArtifactPermissionEngine.Instance.CanReadArtifactVersion(
        provider,
        artifactId,
        artifactVersionId,
        actor,
        perms
    );
    if (!canReadVersion) {
        return 'Permission denied: you do not have read access to the referenced artifact version.';
    }
    return null;
}

@RegisterClass(BaseEntity, 'MJ: Agent Channels')
export class MJAgentChannelEntityServer extends MJAgentChannelEntity {
    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Agent Channels');
    }
}

@RegisterClass(BaseEntity, 'MJ: Conversation Detail Artifacts')
export class MJConversationDetailArtifactEntityServer extends MJConversationDetailArtifactEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Conversation Detail Artifacts');
    }

    /**
     * Enforces `F-43`: verifies non-system callers hold `CanRead` on the target `ArtifactVersionID`'s
     * parent `MJ: Artifacts` record before linking or re-pointing a conversation detail artifact row.
     */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.ProviderToUse as Partial<IMetadataProvider> | null | undefined;
        if (provider?.ProviderType === 'Database') {
            const actor = this.ContextCurrentUser;
            if (!actor) {
                return recordChildSaveDenied(
                    this,
                    'Authenticated user context is required to link an artifact version to a conversation.'
                );
            }
            if (!WellKnownUserSource.Instance.IsSystemUser(actor)) {
                if (IsSetByTransactionVariable(this, ['ID', 'ConversationDetailID', 'ArtifactVersionID'])) {
                    return recordChildSaveDenied(
                        this,
                        'Transaction variables cannot target identity fields on MJ: Conversation Detail Artifacts.'
                    );
                }
                const versionField =
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ArtifactVersionID') : null;
                const targetVersionId =
                    typeof this.ArtifactVersionID === 'string' ? this.ArtifactVersionID.trim() : '';
                const oldVersionId =
                    typeof versionField?.OldValue === 'string' && versionField.OldValue.trim().length > 0
                        ? versionField.OldValue.trim()
                        : null;
                const versionChanged =
                    !this.IsSaved ||
                    !versionField ||
                    versionField.OldValue === undefined ||
                    oldVersionId === null ||
                    !(IsValidUUID(oldVersionId) && IsValidUUID(targetVersionId) && UUIDsEqual(oldVersionId, targetVersionId));

                if (versionChanged) {
                    try {
                        const refusal = await VerifyCallerCanReadArtifactVersion(
                            provider as IMetadataProvider,
                            actor,
                            targetVersionId
                        );
                        if (refusal) {
                            return recordChildSaveDenied(this, refusal);
                        }
                    } catch (error) {
                        LogError(
                            `MJConversationDetailArtifactEntityServer: artifact read verification failed for ${this.ID}: ${
                                error instanceof Error ? error.message : String(error)
                            }`
                        );
                        return recordChildSaveDenied(
                            this,
                            'Unable to verify read access to the referenced artifact version.'
                        );
                    }
                }
            }
        }
        return super.Save(options);
    }
}

@RegisterClass(BaseEntity, 'MJ: Conversation Detail Ratings')
export class MJConversationDetailRatingEntityServer extends MJConversationDetailRatingEntity {
    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Conversation Detail Ratings');
    }
}

@RegisterClass(BaseEntity, 'MJ: Conversation Artifacts')
export class MJConversationArtifactEntityServer extends MJConversationArtifactEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Conversation Artifacts');
    }

    /**
     * Enforces `F-43`: verifies non-system callers hold write permission on `ConversationID` (and
     * `CanRead` on any referenced `ArtifactID` if present) before creating or updating a
     * `MJ: Conversation Artifacts` record.
     */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.ProviderToUse as Partial<IMetadataProvider> | null | undefined;
        if (provider?.ProviderType === 'Database') {
            const actor = this.ContextCurrentUser;
            if (!actor) {
                return recordChildSaveDenied(
                    this,
                    'Authenticated user context is required to save conversation artifacts.'
                );
            }
            if (!WellKnownUserSource.Instance.IsSystemUser(actor)) {
                if (IsSetByTransactionVariable(this, ['ID', 'ConversationID', 'ArtifactID'])) {
                    return recordChildSaveDenied(
                        this,
                        'Transaction variables cannot target identity fields on MJ: Conversation Artifacts.'
                    );
                }
                const mdProvider = provider as IMetadataProvider;
                try {
                    const targetConvId = this.ConversationID?.trim();
                    if (!targetConvId || !IsValidUUID(targetConvId)) {
                        return recordChildSaveDenied(
                            this,
                            'A valid ConversationID is required to save conversation artifacts.'
                        );
                    }
                    if (this.IsSaved) {
                        const rowId = this.ID?.trim();
                        if (!rowId || !IsValidUUID(rowId)) {
                            return recordChildSaveDenied(
                                this,
                                'Unable to verify existing conversation artifact record.'
                            );
                        }
                        const storedFk = await HydrateChildForeignKeyByRowIds(
                            mdProvider,
                            actor,
                            'MJ: Conversation Artifacts',
                            'ConversationID',
                            [rowId]
                        );
                        const storedConvId = storedFk.get(NormalizeUUID(rowId))?.trim();
                        if (!storedConvId || !IsValidUUID(storedConvId) || !UUIDsEqual(storedConvId, targetConvId)) {
                            return recordChildSaveDenied(
                                this,
                                'ConversationID cannot be changed on an existing conversation artifact.'
                            );
                        }
                    }
                    const parents = await HydrateConversationRows(mdProvider, actor, [targetConvId]);
                    const parent = parents.get(NormalizeUUID(targetConvId));
                    if (!parent || !(await UserCanWriteConversation(mdProvider, actor, parent))) {
                        return recordChildSaveDenied(
                            this,
                            'You do not have permission to modify artifacts for this conversation.'
                        );
                    }

                    const artifactField =
                        typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ArtifactID') : null;
                    const linkedArtifactId =
                        typeof artifactField?.Value === 'string' ? artifactField.Value.trim() : '';
                    if (linkedArtifactId.length > 0) {
                        if (!IsValidUUID(linkedArtifactId)) {
                            return recordChildSaveDenied(this, 'A valid ArtifactID is required.');
                        }
                        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                            mdProvider,
                            linkedArtifactId,
                            actor
                        );
                        if (!perms?.CanRead) {
                            return recordChildSaveDenied(
                                this,
                                'Permission denied: you do not have read access to the referenced artifact.'
                            );
                        }
                    }
                } catch (error) {
                    LogError(
                        `MJConversationArtifactEntityServer: write/read authorization failed for ${this.ID}: ${
                            error instanceof Error ? error.message : String(error)
                        }`
                    );
                    return recordChildSaveDenied(
                        this,
                        'Unable to verify permission to save conversation artifact.'
                    );
                }
            }
        }
        return super.Save(options);
    }
}

@RegisterClass(BaseEntity, 'MJ: Conversation Branches')
export class MJConversationBranchEntityServer extends MJConversationBranchEntityExtended {
    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Conversation Branches');
    }
}

@RegisterClass(BaseEntity, 'MJ: Conversation Skills')
export class MJConversationSkillEntityServer extends MJConversationSkillEntity {
    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Conversation Skills');
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = this.ProviderToUse as Partial<IMetadataProvider> | null | undefined;
        if (provider?.ProviderType === 'Database') {
            const actor = this.ContextCurrentUser;
            if (!actor) {
                this.recordSaveDenied('You do not have permission to modify skills for this conversation.');
                return false;
            }
            if (IsSetByTransactionVariable(this, ['ID', 'ConversationID'])) {
                this.recordSaveDenied('Conversation skill identity fields cannot be assigned via transaction variables.');
                return false;
            }
            if (!WellKnownUserSource.Instance.IsSystemUser(actor)) {
                try {
                    const targetConvId = this.ConversationID?.trim();
                    if (!targetConvId || !IsValidUUID(targetConvId)) {
                        this.recordSaveDenied('A valid ConversationID is required to modify conversation skills.');
                        return false;
                    }
                    const mdProvider = provider as IMetadataProvider;
                    if (this.IsSaved) {
                        const rowId = this.ID?.trim();
                        if (!rowId || !IsValidUUID(rowId)) {
                            this.recordSaveDenied('Unable to verify existing conversation skill record.');
                            return false;
                        }
                        const storedFk = await HydrateChildForeignKeyByRowIds(
                            mdProvider,
                            actor,
                            'MJ: Conversation Skills',
                            'ConversationID',
                            [rowId]
                        );
                        const storedConvId = storedFk.get(NormalizeUUID(rowId))?.trim();
                        if (!storedConvId || !IsValidUUID(storedConvId)) {
                            this.recordSaveDenied('You do not have permission to modify skills for this conversation.');
                            return false;
                        }
                        if (!UUIDsEqual(storedConvId, targetConvId)) {
                            this.recordSaveDenied('ConversationID cannot be changed on an existing conversation skill.');
                            return false;
                        }
                    }
                    const parents = await HydrateConversationRows(mdProvider, actor, [targetConvId]);
                    const parent = parents.get(NormalizeUUID(targetConvId));
                    if (!parent) {
                        this.recordSaveDenied('You do not have permission to modify skills for this conversation.');
                        return false;
                    }
                    const allowed = await UserCanWriteConversation(mdProvider, actor, parent);
                    if (!allowed) {
                        this.recordSaveDenied('You do not have permission to modify skills for this conversation.');
                        return false;
                    }
                } catch (error) {
                    LogError(
                        `MJConversationSkillEntityServer: write permission check failed for conversation skill ${this.ID}: ${
                            error instanceof Error ? error.message : String(error)
                        }`
                    );
                    this.recordSaveDenied('Unable to verify permission to modify skills for this conversation.');
                    return false;
                }
            }
        }
        return super.Save(options);
    }

    private recordSaveDenied(message: string): void {
        const result = new BaseEntityResult();
        result.StartedAt = new Date();
        result.Success = false;
        result.Type = this.IsSaved ? 'update' : 'create';
        result.Message = message;
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}
