import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IMetadataProvider, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type { ArtifactDelegateContext } from '@memberjunction/core-entities';
import { NotetakerArtifactPermissionDelegate } from '../custom/NotetakerArtifactPermissionDelegate.server';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const PARTICIPANT_ID = '22222222-2222-4222-8222-222222222222';
const OUTSIDER_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';

function makeUser(id: string): UserInfo {
    return new UserInfo(null, { ID: id, Name: id, Type: 'User', UserRoles: [] });
}

function buildContext(opts: {
    sessionFound?: boolean;
    ownerUserId?: string;
    visibilityScope?: 'Private' | 'Participants' | 'Shared';
    participantCanRead?: boolean;
}): ArtifactDelegateContext {
    const provider = {
        GetEntityObject: vi.fn().mockResolvedValue({
            ID: SESSION_ID,
            OwnerUserID: opts.ownerUserId ?? OWNER_ID,
            VisibilityScope: opts.visibilityScope ?? 'Private',
            Load: vi.fn().mockResolvedValue(opts.sessionFound !== false),
        }),
        RunView: vi.fn().mockResolvedValue({
            Success: true,
            Results: opts.participantCanRead ? [{ ID: 'p-1' }] : [],
        }),
    } as Partial<IMetadataProvider> as IMetadataProvider;

    return {
        ArtifactID: '55555555-5555-4555-8555-555555555555',
        ArtifactOwnerUserID: OWNER_ID,
        DelegateEntityID: '66666666-6666-4666-8666-666666666666',
        DelegateEntityName: 'MJ: Notetaker Sessions',
        DelegateRecordID: SESSION_ID,
        Provider: provider,
    };
}

describe('NotetakerArtifactPermissionDelegate', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser(OWNER_ID));
    });

    it('grants owner full Read/Edit/Delete/Share and hard-denies non-owners on Private sessions', async () => {
        const delegate = new NotetakerArtifactPermissionDelegate();
        const ctx = buildContext({ visibilityScope: 'Private', participantCanRead: true });

        expect(await delegate.CanRead(ctx, makeUser(OWNER_ID))).toBe(true);
        expect(await delegate.CanEdit(ctx, makeUser(OWNER_ID))).toBe(true);
        expect(await delegate.CanDelete(ctx, makeUser(OWNER_ID))).toBe(true);
        expect(await delegate.CanShare(ctx, makeUser(OWNER_ID))).toBe(true);

        expect(await delegate.CanRead(ctx, makeUser(PARTICIPANT_ID))).toBe(false);
        expect(await delegate.CanEdit(ctx, makeUser(PARTICIPANT_ID))).toBe(false);
    });

    it('grants CanRead only to CanRead=1 participants on Participants sessions and denies edits', async () => {
        const delegate = new NotetakerArtifactPermissionDelegate();
        const ctxReadable = buildContext({ visibilityScope: 'Participants', participantCanRead: true });
        expect(await delegate.CanRead(ctxReadable, makeUser(PARTICIPANT_ID))).toBe(true);
        expect(await delegate.CanEdit(ctxReadable, makeUser(PARTICIPANT_ID))).toBe(false);

        const ctxNotReadable = buildContext({ visibilityScope: 'Participants', participantCanRead: false });
        expect(await delegate.CanRead(ctxNotReadable, makeUser(OUTSIDER_ID))).toBe(false);
    });

    it('defers non-participant CanRead on Shared sessions and fails closed when session is missing', async () => {
        const delegate = new NotetakerArtifactPermissionDelegate();
        const ctxShared = buildContext({ visibilityScope: 'Shared', participantCanRead: false });
        expect(await delegate.CanRead(ctxShared, makeUser(OUTSIDER_ID))).toBe('Defer');
        expect(await delegate.CanEdit(ctxShared, makeUser(OUTSIDER_ID))).toBe(false);

        const ctxMissing = buildContext({ sessionFound: false });
        expect(await delegate.CanRead(ctxMissing, makeUser(OWNER_ID))).toBe(false);
    });
});
