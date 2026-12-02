import { BaseEntity, BaseEntityResult, CompositeKey, EntitySaveOptions, IMetadataProvider, LogError, WellKnownUserSource } from '@memberjunction/core';
import {
    MJAgentChannelEntity,
    MJConversationArtifactEntity,
    MJConversationBranchEntityExtended,
    MJConversationDetailArtifactEntity,
    MJConversationDetailRatingEntity,
    MJConversationSkillEntity,
} from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { HydrateChildForeignKeyByRowIds } from './ConversationChildReadHelpers';
import { HydrateConversationRows, UserCanWriteConversation } from './ConversationReadSecurityHook';
import { EnforceConversationEntityRecordReadAccess } from './ConversationSingleRecordReadHelper';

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
    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Conversation Detail Artifacts');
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
    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        return this.InnerLoad(CompositeKey.FromID(ID), EntityRelationshipsToLoad);
    }

    public override async InnerLoad(compositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        if (!(await super.InnerLoad(compositeKey, EntityRelationshipsToLoad))) {
            return false;
        }
        return EnforceConversationEntityRecordReadAccess(this, 'MJ: Conversation Artifacts');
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
            if (!WellKnownUserSource.Instance.IsSystemUser(actor)) {
                try {
                    if (IsSetByTransactionVariable(this, ['ID', 'ConversationID'])) {
                        this.recordSaveDenied('Conversation skill identity fields cannot be assigned via transaction variables.');
                        return false;
                    }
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
