import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    BaseArtifactPermissionDelegate,
    type ArtifactDelegateContext,
    type DelegatePermissionDecision,
} from '../custom/ArtifactPermissionDelegate';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const RECORD_ID = '33333333-3333-4333-8333-333333333333';

function makeUser(): UserInfo {
    return new UserInfo(undefined, { ID: USER_ID, Name: 'Alice', Email: 'alice@example.com', UserRoles: [] });
}

class CustomDelegate extends BaseArtifactPermissionDelegate {
    constructor(
        private readonly readDecision: DelegatePermissionDecision,
        private readonly editDecision: DelegatePermissionDecision,
    ) {
        super();
    }

    public override async CanRead(_ctx: ArtifactDelegateContext, _user: UserInfo): Promise<DelegatePermissionDecision> {
        return this.readDecision;
    }

    public override async CanEdit(_ctx: ArtifactDelegateContext, _user: UserInfo): Promise<DelegatePermissionDecision> {
        return this.editDecision;
    }
}

describe('ArtifactPermissionEngine.ResolveDelegatedRecordPermissions', () => {
    afterEach(() => {
        ArtifactPermissionEngine.Instance.UnregisterDelegate('Projects');
        ArtifactPermissionEngine.Instance.UnregisterDelegate(ENTITY_ID);
        vi.restoreAllMocks();
    });

    it('uses registered custom delegate without artifact-owner bypass', async () => {
        ArtifactPermissionEngine.Instance.RegisterDelegate('Projects', new CustomDelegate('Allow', 'Deny'));
        const entityInfo = { ID: ENTITY_ID, Name: 'Projects' } as unknown as EntityInfo;
        const provider = {
            EntityByID: vi.fn((id: string) => (id === ENTITY_ID ? entityInfo : undefined)),
        } as unknown as IMetadataProvider;

        const perms = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ENTITY_ID,
            RECORD_ID,
            makeUser(),
        );

        expect(perms.CanRead).toBe(true);
        expect(perms.CanEdit).toBe(false);
    });

    it('falls back to EvaluateDefaultEntityFallback with isOwner=false when no custom delegate is registered', async () => {
        const entityInfo = { ID: ENTITY_ID, Name: 'Projects' } as unknown as EntityInfo;
        const provider = {
            EntityByID: vi.fn((id: string) => (id === ENTITY_ID ? entityInfo : undefined)),
        } as unknown as IMetadataProvider;
        const fallbackSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'EvaluateDefaultEntityFallback')
            .mockResolvedValue({
                ArtifactID: '',
                CanRead: true,
                CanEdit: true,
                CanDelete: false,
                CanShare: true,
                Source: 'Delegate',
                Reason: 'Allowed by default fallback.',
            });

        const user = makeUser();
        const perms = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ENTITY_ID,
            RECORD_ID,
            user,
        );

        expect(perms.CanEdit).toBe(true);
        expect(fallbackSpy).toHaveBeenCalledWith(provider, ENTITY_ID, RECORD_ID, user, '', false);
    });

    it('fails closed when entity is unknown or user is invalid', async () => {
        const provider = {
            EntityByID: vi.fn(() => undefined),
        } as unknown as IMetadataProvider;

        const unknownEntity = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ENTITY_ID,
            RECORD_ID,
            makeUser(),
        );
        expect(unknownEntity.CanRead).toBe(false);
        expect(unknownEntity.CanEdit).toBe(false);
        expect(unknownEntity.Source).toBe('Denied');

        const missingUser = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ENTITY_ID,
            RECORD_ID,
            null,
        );
        expect(missingUser.CanEdit).toBe(false);
        expect(missingUser.Source).toBe('Denied');
    });
});
