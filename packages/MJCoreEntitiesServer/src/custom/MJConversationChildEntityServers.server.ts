import { BaseEntity, BaseEntityResult, CompositeKey, EntitySaveOptions, IMetadataProvider, WellKnownUserSource } from '@memberjunction/core';
import {
    MJAgentChannelEntity,
    MJConversationArtifactEntity,
    MJConversationBranchEntityExtended,
    MJConversationDetailArtifactEntity,
    MJConversationDetailRatingEntity,
    MJConversationSkillEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    EnforceConversationEntityRecordReadAccess,
    UserCanReadConversationEntityRecord,
} from './ConversationSingleRecordReadHelper';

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
                const mdProvider = provider as IMetadataProvider;
                const targetAllowed = await UserCanReadConversationEntityRecord(
                    mdProvider,
                    actor,
                    'MJ: Conversation Skills',
                    { ConversationID: this.ConversationID },
                    { allowSupportRead: false }
                );
                if (!targetAllowed) {
                    this.recordSaveDenied('You do not have permission to modify skills for this conversation.');
                    return false;
                }
                if (this.IsSaved && this.ID) {
                    const existingAllowed = await UserCanReadConversationEntityRecord(
                        mdProvider,
                        actor,
                        'MJ: Conversation Skills',
                        { ID: this.ID },
                        { allowSupportRead: false }
                    );
                    if (!existingAllowed) {
                        this.recordSaveDenied('You do not have permission to modify skills for this conversation.');
                        return false;
                    }
                    const oldConvField = this.GetFieldByName('ConversationID');
                    const oldConvId = typeof oldConvField?.OldValue === 'string' ? oldConvField.OldValue : null;
                    if (oldConvId && !UUIDsEqual(oldConvId, this.ConversationID)) {
                        const oldAllowed = await UserCanReadConversationEntityRecord(
                            mdProvider,
                            actor,
                            'MJ: Conversation Skills',
                            { ConversationID: oldConvId },
                            { allowSupportRead: false }
                        );
                        if (!oldAllowed) {
                            this.recordSaveDenied('You do not have permission to modify skills for this conversation.');
                            return false;
                        }
                    }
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
