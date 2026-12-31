import { Resolver, Query, Arg, Ctx } from 'type-graphql';
import { IMetadataProvider, LogError, MarkClientSafeRefusal, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { MJArtifactVersionEntity, MJFileEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import { ResolverBase } from '../generic/ResolverBase.js';
import { AppContext } from '../types.js';
import { GetReadWriteProvider } from '../util.js';

export const ARTIFACT_FILE_ACCESS_DENIED_MESSAGE = 'You do not have permission to view this artifact file.';

interface GrantFlags {
    CanRead?: boolean;
    CanEdit?: boolean;
    CanDelete?: boolean;
    CanShare?: boolean;
}

const GRANT_FIELDS = ['CanRead', 'CanEdit', 'CanDelete', 'CanShare'];

function anyGrant(rows: GrantFlags[]): boolean {
    return rows.some((r) => Boolean(r.CanRead || r.CanEdit || r.CanDelete || r.CanShare));
}

function inList(ids: string[]): string {
    return ids.map((id) => `'${EscapeSQLString(id)}'`).join(',');
}

/** Runs one lookup as `user`; a failed lookup throws so the caller is refused. */
async function lookup<T>(rv: RunView, params: RunViewParams, user: UserInfo): Promise<T[]> {
    const result = await rv.RunView<T>({ ...params, ResultType: 'simple', IgnoreMaxRows: true }, user);
    if (!result.Success) {
        throw new Error(`${params.EntityName} lookup failed: ${result.ErrorMessage}`);
    }
    return result.Results ?? [];
}

/**
 * Whether `user` may read artifact `artifactId`: the artifact owner, a direct `MJ: Artifact Permissions`
 * grant, or ownership of / a `MJ: Collection Permissions` grant on a collection holding one of its versions.
 * Every lookup runs as the caller.
 */
async function callerCanReadArtifact(provider: IMetadataProvider, artifactId: string, user: UserInfo): Promise<boolean> {
    const rv = RunView.FromMetadataProvider(provider);
    const id = EscapeSQLString(artifactId);
    const userId = EscapeSQLString(user.ID);

    const artifacts = await lookup<{ UserID: string }>(rv, { EntityName: 'MJ: Artifacts', ExtraFilter: `ID='${id}'`, Fields: ['ID', 'UserID'] }, user);
    if (artifacts.length === 0) {
        return false;
    }
    if (UUIDsEqual(artifacts[0].UserID, user.ID)) {
        return true;
    }

    const direct = await lookup<GrantFlags>(rv, { EntityName: 'MJ: Artifact Permissions', ExtraFilter: `ArtifactID='${id}' AND UserID='${userId}'`, Fields: GRANT_FIELDS }, user);
    if (anyGrant(direct)) {
        return true;
    }

    const versions = await lookup<{ ID: string }>(rv, { EntityName: 'MJ: Artifact Versions', ExtraFilter: `ArtifactID='${id}'`, Fields: ['ID'] }, user);
    if (versions.length === 0) {
        return false;
    }
    const memberships = await lookup<{ CollectionID: string }>(rv, { EntityName: 'MJ: Collection Artifacts', ExtraFilter: `ArtifactVersionID IN (${inList(versions.map((v) => v.ID))})`, Fields: ['CollectionID'] }, user);
    const collectionIds = Array.from(new Set(memberships.map((m) => m.CollectionID)));
    if (collectionIds.length === 0) {
        return false;
    }

    const collections = await lookup<{ OwnerID: string | null }>(rv, { EntityName: 'MJ: Collections', ExtraFilter: `ID IN (${inList(collectionIds)})`, Fields: ['ID', 'OwnerID'] }, user);
    if (collections.some((c) => UUIDsEqual(c.OwnerID, user.ID))) {
        return true;
    }
    const collectionGrants = await lookup<GrantFlags>(rv, { EntityName: 'MJ: Collection Permissions', ExtraFilter: `CollectionID IN (${inList(collectionIds)}) AND UserID='${userId}'`, Fields: GRANT_FIELDS }, user);
    return anyGrant(collectionGrants);
}

/** Throws the access-denied error unless `user` may read the artifact; a failed lookup also denies. */
async function assertCallerCanReadArtifact(provider: IMetadataProvider, artifactId: string, user: UserInfo): Promise<void> {
    let allowed = false;
    try {
        allowed = await callerCanReadArtifact(provider, artifactId, user);
    } catch (e) {
        LogError(`ArtifactFileDownloadUrl: artifact read check failed for artifact ${artifactId}: ${(e as Error).message}`);
    }
    if (!allowed) {
        throw MarkClientSafeRefusal(new Error(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE));
    }
}

/**
 * GraphQL resolver that produces a short-lived download URL for an artifact version
 * stored as a binary file (ContentMode = 'File').
 *
 * Separating this from the generated FileResolver keeps the artifact-specific
 * logic in one place and avoids mixing concerns in the large FileResolver class.
 */
@Resolver()
export class ArtifactFileResolver extends ResolverBase {

    @Query(() => String, { description: 'Returns a pre-authenticated download URL for an artifact version whose ContentMode is "File".' })
    async ArtifactFileDownloadUrl(
        @Arg('artifactVersionId', () => String) artifactVersionId: string,
        @Ctx() context: AppContext,
    ): Promise<string> {
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user) {
            throw new Error('Unauthorized');
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            throw MarkClientSafeRefusal(new Error(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE));
        }

        const p = GetReadWriteProvider(context.providers);

        // Load the artifact version
        const artifactVersion = await p.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
        const loaded = await artifactVersion.Load(artifactVersionId);
        if (!loaded) {
            throw MarkClientSafeRefusal(new Error(`Artifact version ${artifactVersionId} not found`));
        }

        // Gate 1: the caller must be able to read the parent artifact
        await assertCallerCanReadArtifact(p, artifactVersion.ArtifactID, user);

        if (artifactVersion.ContentMode !== 'File') {
            throw new Error(`Artifact version ${artifactVersionId} is not a file artifact (ContentMode=${artifactVersion.ContentMode})`);
        }

        if (!artifactVersion.FileID) {
            throw new Error(`Artifact version ${artifactVersionId} has no associated file`);
        }

        // Gate 2: the storage gate in buildDownloadUrl
        return this.buildDownloadUrl(artifactVersion.FileID, user, p);
    }

    /**
     * Load the File (as the caller) and generate a signed URL — after the storage gate: the caller must be able to read
     * the account the file's provider resolves to and every `MJ: Files` row that tracks its object
     * (`FileStorageEngine.ResolveFileObject`), so an artifact cannot sign an object in an account the caller is refused.
     */
    private async buildDownloadUrl(
        fileId: string,
        user: ReturnType<ResolverBase['GetUserFromPayload']>,
        provider: IMetadataProvider,
    ): Promise<string> {
        const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', user);
        const fileLoaded = await fileEntity.Load(fileId);
        if (!fileLoaded) {
            throw new Error(`File record ${fileId} not found`);
        }

        // Resolve the storage account for this file's provider, gated for the caller (throws on refusal)
        const resolved = await FileStorageEngine.Instance.ResolveFileObject(fileEntity, user!, 'Read', provider);
        if (!resolved) {
            throw new Error(`No FileStorageAccount found for ProviderID ${fileEntity.ProviderID}. Cannot generate download URL.`);
        }
        return resolved.Driver.CreatePreAuthDownloadUrl(resolved.ObjectKey);
    }
}
