import { RunView, UserInfo, WellKnownUserSource, type IMetadataProvider } from '@memberjunction/core';
import { ArtifactPermissionEngine, CheckRestrictedRenditionsForAnonymousRelease, type MJUserEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { SnapshotDenial } from './SnapshotDenial.js';

export function AssertPublishingIdentity(user: UserInfo | undefined, id: string): asserts user is UserInfo {
    if (!user || !IsValidUUID(id) || !UUIDsEqual(user.ID, id) || user.IsActive !== true ||
        user.Type?.trim().toLowerCase() !== 'user' || user.IsOwner || user.IsMagicLinkAnonymous || user.MagicLinkScope ||
        user.ImpersonationContext || user.APIKeyActingContext || user.APIKeyRowFilters?.length || user.WidgetGuestContext ||
        user.ReturningVisitorContext || user.TenantContext || WellKnownUserSource.Instance.IsSystemUser(user) ||
        UUIDsEqual(UserCache.Instance.GetSystemUser()?.ID, id)) {
        throw new SnapshotDenial('An active publishing user is required.');
    }
}

export async function ResolveSnapshotPublisher(provider: IMetadataProvider, id: string): Promise<UserInfo> {
    if (!IsValidUUID(id)) throw new Error('Invalid publisher.');
    const cache = UserCache.Instance;
    await cache.RefreshUsers?.([id]);
    let user = cache.UserByID?.(id) ?? cache.Users?.find(candidate => UUIDsEqual(candidate.ID, id));
    if (!user && !cache.Users?.length) {
        const system = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!system?.IsActive) throw new Error('Cannot resolve publisher.');
        const result = await RunView.FromMetadataProvider(provider).RunView<MJUserEntity>({
            EntityName: 'MJ: Users', ExtraFilter: "ID='" + EscapeSQLString(id) + "'", BypassCache: true,
            Fields: ['ID', 'IsActive', 'Name', 'Email', 'Type'], ResultType: 'simple'
        }, system);
        if (!result.Success) throw new Error('Publisher lookup failed.');
        const row = result.Results.length === 1 ? result.Results[0] : null;
        if (row) user = new UserInfo(provider, { ID: row.ID, Type: row.Type, IsActive: row.IsActive, Name: row.Name, Email: row.Email });
    }
    AssertPublishingIdentity(user, id);
    return user;
}

export function RequirePageAccess(provider: IMetadataProvider, user: UserInfo, createPage = false, createVersion = false): void {
    const pages = provider.EntityByName('MJ: Pages');
    const versions = provider.EntityByName('MJ: Page Versions');
    if (!pages || !versions) throw new Error('Page metadata unavailable.');
    const page = pages.GetUserPermisions(user);
    const version = versions.GetUserPermisions(user);
    if (!page?.CanRead || !page.CanUpdate || !version?.CanRead || !version.CanUpdate ||
        (createPage && !page.CanCreate) || (createVersion && !version.CanCreate)) throw new SnapshotDenial('Page publication denied.');
}

export async function AuthorizeArtifacts(provider: IMetadataProvider, ids: string[], user: UserInfo, release = true): Promise<void> {
    AssertPublishingIdentity(user, user.ID);
    if (!ids.length || ids.some(id => !IsValidUUID(id))) throw new Error('Invalid artifact reference.');
    const permissions = await ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(provider, ids, user, 0, undefined, undefined, true);
    if (ids.some(id => !permissions.get(id)?.CanRead || (release && !permissions.get(id)?.CanShare))) {
        throw new SnapshotDenial('Artifact publication denied.');
    }
    if (!release) return;
    const decision = await CheckRestrictedRenditionsForAnonymousRelease(provider, ids, user, 'public MJ Page embed');
    if (decision.Indeterminate) throw new Error('Anonymous release verification unavailable.');
    if (!decision.Allowed) throw new SnapshotDenial('Anonymous release denied.');
}
