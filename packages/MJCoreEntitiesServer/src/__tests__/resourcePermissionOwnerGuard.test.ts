import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
    CONVERSATIONS_RESOURCE_TYPE_ID,
    ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import {
    NOTETAKER_SESSIONS_RESOURCE_TYPE_ID,
    ResolveOwnerGuardedResourceTarget,
    TRANSCRIPTS_RESOURCE_TYPE_ID,
} from '../custom/MJResourcePermissionEntityServer.server';

describe('MJResourcePermissionEntityServer owner-only sharing guard (B2)', () => {
    it('resolves built-in owner-guarded resource types for Conversations, Transcripts, and Notetaker Sessions', () => {
        expect(ResolveOwnerGuardedResourceTarget(undefined, CONVERSATIONS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Conversations',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'UserID',
            Label: 'conversation',
            IsConversation: true,
        });
        expect(ResolveOwnerGuardedResourceTarget(undefined, TRANSCRIPTS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Transcripts',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'transcript',
            IsConversation: false,
        });
        expect(ResolveOwnerGuardedResourceTarget(undefined, NOTETAKER_SESSIONS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Notetaker Sessions',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'notetaker session',
            IsConversation: false,
        });
    });

    it('defaults to owner-only sharing for any ResourceType whose entity declares an OwnerUserID or UserID FK to MJ: Users', () => {
        const usersEntityId = '10000000-0000-4000-8000-000000000001';
        const customEntityId = '10000000-0000-4000-8000-000000000002';
        const publicEntityId = '10000000-0000-4000-8000-000000000003';
        const customRtId = '20000000-0000-4000-8000-000000000002';
        const publicRtId = '20000000-0000-4000-8000-000000000003';

        const usersEntity = new EntityInfo({ ID: usersEntityId, Name: 'MJ: Users' });
        const customEntity = new EntityInfo({
            ID: customEntityId,
            Name: 'Custom: Private Briefs',
            EntityFields: [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, IsVirtual: false },
                { ID: 'f2', Name: 'OwnerUserID', RelatedEntityID: usersEntityId, IsVirtual: false },
            ],
        });
        const publicEntity = new EntityInfo({
            ID: publicEntityId,
            Name: 'Custom: Shared Dashboards',
            EntityFields: [
                { ID: 'p1', Name: 'ID', IsPrimaryKey: true, IsVirtual: false },
                { ID: 'p2', Name: 'Name', IsVirtual: false },
            ],
        });

        const provider = {
            Entities: [usersEntity, customEntity, publicEntity],
            EntityByName: (name: string) => [usersEntity, customEntity, publicEntity].find(e => e.Name === name),
        } as unknown as IMetadataProvider;

        const spy = vi.spyOn(ResourcePermissionEngine.Instance, 'ResourceTypes', 'get').mockReturnValue([
            { ID: customRtId, Name: 'Private Briefs', DisplayName: 'Private Briefs', EntityID: customEntityId },
            { ID: publicRtId, Name: 'Shared Dashboards', DisplayName: 'Shared Dashboards', EntityID: publicEntityId },
        ] as unknown as typeof ResourcePermissionEngine.Instance.ResourceTypes);

        try {
            expect(ResolveOwnerGuardedResourceTarget(provider, customRtId)).toEqual({
                EntityName: 'Custom: Private Briefs',
                PrimaryKeyColumn: 'ID',
                OwnerColumn: 'OwnerUserID',
                Label: 'private briefs',
                IsConversation: false,
            });
            expect(ResolveOwnerGuardedResourceTarget(provider, publicRtId)).toBeNull();
        } finally {
            spy.mockRestore();
        }
    });
});
