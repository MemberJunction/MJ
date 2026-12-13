import {
    BaseEntity,
    IEntityDataProvider,
    IMetadataProvider,
    RegisterEntitySingleRecordReadChecker,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import type { MJConversationEntity } from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import {
    ClassifyConversationEntity,
    CONVERSATION_READ_PROTECTED_ENTITIES,
    HydrateChildForeignKeyByRowIds,
    HydrateDetailConversationIds,
    ReadGenericRowField,
} from './ConversationChildReadHelpers';
import {
    FetchRatedDetailIds,
    HydrateConversationRows,
    UserCanReadConversation,
    type ConversationSecurityRow,
} from './ConversationReadSecurityHook';
import { UserHasFeedbackReviewerRole } from './ConversationSqlPredicateBuilder';

export interface ConversationEntityRecordInput {
    ID?: string | null;
    ConversationID?: string | null;
    ConversationDetailID?: string | null;
    UserID?: string | null;
    ParentID?: string | null;
    ProjectID?: string | null;
    AdditionalData?: string | null;
    AnchorType?: MJConversationEntity['AnchorType'] | null;
    LinkedEntityID?: string | null;
    LinkedRecordID?: string | null;
    AnchorKey?: string | null;
    AnchorMetadata?: string | null;
    AnchorMetadataObject?: MJConversationEntity['AnchorMetadataObject'] | null;
    TypeID?: string | null;
    ExternalID?: string | null;
}

/**
 * Evaluates whether `user` may read a single record of any conversation-family or child entity.
 * Used by single-record `Load()` / `InnerLoad()` overrides and GraphQL `ResolverBase` mapping.
 */
export async function UserCanReadConversationEntityRecord(
    provider: IMetadataProvider,
    user: UserInfo,
    entityName: string,
    record: ConversationEntityRecordInput
): Promise<boolean> {
    const kind = ClassifyConversationEntity(provider, entityName);
    if (kind === 'none') {
        return true;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(user)) {
        return true;
    }

    const entityLower = entityName.trim().toLowerCase();
    const isFeedbackReviewer = UserHasFeedbackReviewerRole(user);

    // Feedback Reviewer (D4): granted read access to all ConversationDetailRating rows
    if (isFeedbackReviewer && entityLower === 'mj: conversation detail ratings') {
        return true;
    }

    if (kind === 'family') {
        const id = record.ID?.trim();
        if (!id) {
            return false;
        }
        let candidate: ConversationSecurityRow = {
            ID: id,
            UserID: record.UserID,
            ParentID: record.ParentID,
            ProjectID: record.ProjectID,
            AdditionalData: record.AdditionalData,
            AnchorType: record.AnchorType,
            LinkedEntityID: record.LinkedEntityID,
            LinkedRecordID: record.LinkedRecordID,
            AnchorKey: record.AnchorKey,
            AnchorMetadata: record.AnchorMetadata,
            AnchorMetadataObject: record.AnchorMetadataObject,
            TypeID: record.TypeID,
            ExternalID: record.ExternalID,
        };
        const hasCompleteSecurityFields =
            record.UserID !== undefined &&
            record.ParentID !== undefined &&
            record.ProjectID !== undefined &&
            record.AdditionalData !== undefined &&
            record.AnchorType !== undefined &&
            record.LinkedEntityID !== undefined &&
            record.LinkedRecordID !== undefined &&
            record.AnchorKey !== undefined &&
            record.AnchorMetadata !== undefined &&
            record.TypeID !== undefined &&
            record.ExternalID !== undefined;
        if (!hasCompleteSecurityFields) {
            if (!IsValidUUID(id)) {
                return false;
            }
            const hydrated = await HydrateConversationRows(provider, user, [id]);
            const found = hydrated.get(NormalizeUUID(id));
            if (!found) {
                return false;
            }
            candidate = found;
        }
        return UserCanReadConversation(
            provider,
            user,
            candidate,
            undefined,
            entityLower === 'mj: conversations'
        );
    }

    // Feedback Reviewer (D4) on MJ: Conversation Details: allow single-record Load() on rated
    // details belonging to non-anchored, non-channel conversations (unrated siblings remain denied).
    if (isFeedbackReviewer && entityLower === 'mj: conversation details' && record.ID && IsValidUUID(record.ID)) {
        const ratedIds = await FetchRatedDetailIds(provider, user, [record.ID]);
        if (ratedIds.has(NormalizeUUID(record.ID))) {
            return true;
        }
    }

    let conversationId: string | null = record.ConversationID?.trim() || null;
    if (kind === 'detail-child') {
        let detailId: string | null = record.ConversationDetailID?.trim() || null;
        if (!detailId && record.ID && IsValidUUID(record.ID)) {
            const fkMap = await HydrateChildForeignKeyByRowIds(
                provider,
                user,
                entityName,
                'ConversationDetailID',
                [record.ID]
            );
            detailId = fkMap.get(NormalizeUUID(record.ID)) ?? null;
        }
        if (!detailId || !IsValidUUID(detailId)) {
            return false;
        }
        const detailToConv = await HydrateDetailConversationIds(provider, user, [detailId]);
        conversationId = detailToConv.get(NormalizeUUID(detailId)) ?? null;
    } else if (!conversationId && record.ID && IsValidUUID(record.ID)) {
        const fkMap = await HydrateChildForeignKeyByRowIds(
            provider,
            user,
            entityName,
            'ConversationID',
            [record.ID]
        );
        conversationId = fkMap.get(NormalizeUUID(record.ID)) ?? null;
    }

    if (!conversationId || !IsValidUUID(conversationId)) {
        return false;
    }
    const parents = await HydrateConversationRows(provider, user, [conversationId]);
    const parent = parents.get(NormalizeUUID(conversationId));
    if (!parent) {
        return false;
    }
    return UserCanReadConversation(provider, user, parent);
}

function asMetadataProvider(provider: IEntityDataProvider | null | undefined): IMetadataProvider | undefined {
    if (!provider || !('ProviderType' in provider)) {
        return undefined;
    }
    return provider as Partial<IMetadataProvider> as IMetadataProvider;
}

/**
 * Shared post-`InnerLoad` read authorization check for conversation-family and child entity
 * server subclasses. Resets the entity via `NewRecord()` and returns `false` when the actor
 * is not authorized to read the loaded record.
 */
export async function EnforceConversationEntityRecordReadAccess(
    entity: BaseEntity,
    entityName: string
): Promise<boolean> {
    const provider = asMetadataProvider(entity.ProviderToUse);
    if (provider?.ProviderType !== 'Database') {
        return true;
    }
    const actor = entity.ContextCurrentUser;
    if (actor && WellKnownUserSource.Instance.IsSystemUser(actor)) {
        return true;
    }
    const id = ReadGenericRowField(entity, 'ID');
    if (!actor || !id) {
        entity.NewRecord();
        return false;
    }
    const record: ConversationEntityRecordInput = {
        ID: id,
        ConversationID: ReadGenericRowField(entity, 'ConversationID'),
        ConversationDetailID: ReadGenericRowField(entity, 'ConversationDetailID'),
        UserID: ReadGenericRowField(entity, 'UserID'),
        ParentID: ReadGenericRowField(entity, 'ParentID'),
        ProjectID: ReadGenericRowField(entity, 'ProjectID'),
        AdditionalData: ReadGenericRowField(entity, 'AdditionalData'),
        AnchorType: ReadGenericRowField(entity, 'AnchorType') as MJConversationEntity['AnchorType'] | null,
        LinkedEntityID: ReadGenericRowField(entity, 'LinkedEntityID'),
        LinkedRecordID: ReadGenericRowField(entity, 'LinkedRecordID'),
        AnchorKey: ReadGenericRowField(entity, 'AnchorKey'),
        AnchorMetadata: ReadGenericRowField(entity, 'AnchorMetadata'),
        TypeID: ReadGenericRowField(entity, 'TypeID'),
        ExternalID: ReadGenericRowField(entity, 'ExternalID'),
    };
    const allowed = await UserCanReadConversationEntityRecord(provider, actor, entityName, record);
    if (!allowed) {
        entity.NewRecord();
        return false;
    }
    return true;
}

/**
 * Registers `UserCanReadConversationEntityRecord` as the process-global single-record read
 * authorization checker for all conversation-family and child entities. Idempotent.
 */
export function EnsureConversationSingleRecordReadCheckersRegistered(): void {
    for (const entityName of CONVERSATION_READ_PROTECTED_ENTITIES) {
        RegisterEntitySingleRecordReadChecker(entityName, (provider, user, targetEntity, record) =>
            UserCanReadConversationEntityRecord(
                provider,
                user,
                targetEntity,
                record as ConversationEntityRecordInput
            )
        );
    }
}

EnsureConversationSingleRecordReadCheckersRegistered();
