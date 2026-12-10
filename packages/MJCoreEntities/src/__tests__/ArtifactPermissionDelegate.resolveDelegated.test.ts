import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
    ArtifactPermissionEngine,
    BaseArtifactPermissionDelegate,
    type ArtifactDelegateContext,
    type DelegatePermissionDecision,
} from '../custom/ArtifactPermissionDelegate';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SYSTEM_USER_ID = '99999999-9999-4999-8999-999999999999';
const ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACTS_ENTITY_ID = '55555555-5555-4555-8555-555555555555';
const RECORD_ID = '33333333-3333-4333-8333-333333333333';

function makeUser(overrides: Partial<Record<string, unknown>> = {}): UserInfo {
    return new UserInfo(undefined, {
        ID: USER_ID,
        Name: 'Alice',
        Email: 'alice@example.com',
        IsActive: true,
        UserRoles: [],
        ...overrides,
    });
}

function registerSystemUserSource(systemUserId: string): () => void {
    const original = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
    const spy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key, ...args) => {
        if (baseClass === WellKnownUserSource) {
            return {
                IsSystemUser: (u: UserInfo | null | undefined) => Boolean(u && u.ID === systemUserId),
                GetSystemUser: async () => makeUser({ ID: systemUserId, Name: 'System', Email: 'system@example.com' }),
            } as unknown as WellKnownUserSource;
        }
        return original(baseClass, key, ...args);
    });
    WellKnownUserSource.ResetInstance();
    return () => {
        spy.mockRestore();
        WellKnownUserSource.ResetInstance();
    };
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

    it('uses registered custom delegate without artifact-owner bypass (including Edit=Defer)', async () => {
        // Edit='Defer' must NOT fall back to artifact-owner override because no artifact exists yet
        ArtifactPermissionEngine.Instance.RegisterDelegate('Projects', new CustomDelegate('Allow', 'Defer'));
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

    it('routes MJ: Artifacts through ParentArtifactPermissionDelegate', async () => {
        const entityInfo = { ID: ARTIFACTS_ENTITY_ID, Name: 'MJ: Artifacts' } as unknown as EntityInfo;
        const provider = {
            EntityByID: vi.fn((id: string) => (id === ARTIFACTS_ENTITY_ID ? entityInfo : undefined)),
        } as unknown as IMetadataProvider;
        const resolveSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions')
            .mockResolvedValue({
                ArtifactID: RECORD_ID,
                CanRead: true,
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                Source: 'ArtifactPermission',
                Reason: 'Read-only share on parent artifact.',
            });

        const user = makeUser();
        const perms = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ARTIFACTS_ENTITY_ID,
            RECORD_ID,
            user,
            { RequireRegisteredDelegate: true },
        );

        expect(resolveSpy).toHaveBeenCalledWith(provider, RECORD_ID, user);
        expect(perms.CanRead).toBe(true);
        expect(perms.CanEdit).toBe(false);
    });

    it('rejects unregistered host entities for non-System callers when RequireRegisteredDelegate is true, while allowing System callers', async () => {
        const restore = registerSystemUserSource(SYSTEM_USER_ID);
        try {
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
                    CanDelete: true,
                    CanShare: true,
                    Source: 'Delegate',
                    Reason: 'Allowed by default fallback.',
                });

            const nonSystemPerms = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
                provider,
                ENTITY_ID,
                RECORD_ID,
                makeUser(),
                { RequireRegisteredDelegate: true },
            );
            expect(nonSystemPerms.CanRead).toBe(false);
            expect(nonSystemPerms.CanEdit).toBe(false);
            expect(nonSystemPerms.Source).toBe('Denied');
            expect(nonSystemPerms.Reason).toContain('registered artifact permission delegate');
            expect(fallbackSpy).not.toHaveBeenCalled();

            const systemUser = makeUser({ ID: SYSTEM_USER_ID, Name: 'System' });
            const systemPerms = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
                provider,
                ENTITY_ID,
                RECORD_ID,
                systemUser,
                { RequireRegisteredDelegate: true },
            );
            expect(systemPerms.CanEdit).toBe(true);
            expect(fallbackSpy).toHaveBeenCalledWith(provider, ENTITY_ID, RECORD_ID, systemUser, '', false);
        } finally {
            restore();
        }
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

    it('fails closed when entity is unknown, user is invalid, user is inactive, or principal is magic-link scoped', async () => {
        const entityInfo = { ID: ENTITY_ID, Name: 'Projects' } as unknown as EntityInfo;
        const provider = {
            EntityByID: vi.fn((id: string) => (id === ENTITY_ID ? entityInfo : undefined)),
        } as unknown as IMetadataProvider;

        const unknownEntity = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            '99999999-0000-4000-8000-000000000000',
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

        const inactiveUser = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ENTITY_ID,
            RECORD_ID,
            makeUser({ IsActive: false }),
        );
        expect(inactiveUser.CanRead).toBe(false);
        expect(inactiveUser.CanEdit).toBe(false);
        expect(inactiveUser.Reason).toContain('Inactive');

        const magicLinkAnon = makeUser();
        magicLinkAnon.IsMagicLinkAnonymous = true;
        const anonRes = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ENTITY_ID,
            RECORD_ID,
            magicLinkAnon,
        );
        expect(anonRes.CanEdit).toBe(false);
        expect(anonRes.Reason).toContain('magic-link');

        const magicLinkScoped = makeUser();
        magicLinkScoped.MagicLinkScope = { InviteID: 'inv-1' } as unknown as UserInfo['MagicLinkScope'];
        const scopedRes = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
            provider,
            ENTITY_ID,
            RECORD_ID,
            magicLinkScoped,
        );
        expect(scopedRes.CanEdit).toBe(false);
        expect(scopedRes.Reason).toContain('magic-link');
    });
});
