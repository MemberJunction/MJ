import { BaseEntity, CompositeKey } from '@memberjunction/core';
import {
    MJAgentChannelEntity,
    MJConversationArtifactEntity,
    MJConversationBranchEntityExtended,
    MJConversationDetailArtifactEntity,
    MJConversationDetailRatingEntity,
    MJConversationSkillEntity,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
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
}
