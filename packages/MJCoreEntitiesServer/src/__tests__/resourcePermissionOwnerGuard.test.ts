import { describe, expect, it } from 'vitest';
import { CONVERSATIONS_RESOURCE_TYPE_ID } from '@memberjunction/core-entities';
import {
    NOTETAKER_SESSIONS_RESOURCE_TYPE_ID,
    ResolveOwnerGuardedResourceTarget,
    TRANSCRIPTS_RESOURCE_TYPE_ID,
} from '../custom/MJResourcePermissionEntityServer.server';

describe('MJResourcePermissionEntityServer owner-only sharing guard (B2)', () => {
    it('resolves strict owner-only guard strictly for Conversations, Transcripts, and Notetaker Sessions', () => {
        expect(ResolveOwnerGuardedResourceTarget(CONVERSATIONS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Conversations',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'UserID',
            Label: 'conversation',
            IsConversation: true,
        });
        expect(ResolveOwnerGuardedResourceTarget(TRANSCRIPTS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Transcripts',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'transcript',
            IsConversation: false,
        });
        expect(ResolveOwnerGuardedResourceTarget(NOTETAKER_SESSIONS_RESOURCE_TYPE_ID)).toEqual({
            EntityName: 'MJ: Notetaker Sessions',
            PrimaryKeyColumn: 'ID',
            OwnerColumn: 'OwnerUserID',
            Label: 'notetaker session',
            IsConversation: false,
        });
    });

    it('returns null for other resource types so existing sharing rules (Dashboards, Views, Lists, Projects, etc.) stay unchanged', () => {
        expect(ResolveOwnerGuardedResourceTarget('10000000-0000-4000-8000-000000000001')).toBeNull();
        expect(ResolveOwnerGuardedResourceTarget(null)).toBeNull();
        expect(ResolveOwnerGuardedResourceTarget(undefined)).toBeNull();
        expect(ResolveOwnerGuardedResourceTarget('')).toBeNull();
    });
});
