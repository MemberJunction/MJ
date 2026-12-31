import { Resolver, Query, Mutation, Arg, Ctx, InputType, ObjectType, Field, Int, Float } from 'type-graphql';
import { IMetadataProvider, MarkClientSafeRefusal, UserInfo } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    DocumentLiveBlockEngine,
    MJArtifactVersionEntity,
    MJFileEntity,
} from '@memberjunction/core-entities';
import { FileStorageEngine } from '@memberjunction/storage';
import { ResolverBase } from '../generic/ResolverBase.js';
import { AppContext } from '../types.js';
import { GetReadWriteProvider } from '../util.js';
import { AssertNotImpersonationSession } from '../auth/impersonationGuard.js';
import { RefuseImpersonationSessions } from '../auth/scopeLimitedAccess.js';
import {
    ExecuteServerPublishMediaRendition,
    type ServerMediaPublishTargetKind,
} from './mediaRenditionPublishHelper.js';

@InputType()
export class PublishMediaRenditionInput {
    @Field(() => String)
    SourceArtifactID!: string;

    @Field(() => String)
    SourceArtifactVersionID!: string;

    @Field(() => String)
    SourceFileID!: string;

    @Field(() => String, { nullable: true })
    RenditionID?: string | null;

    @Field(() => String)
    RecipeKey!: string;

    @Field(() => String)
    TargetKind!: string;

    @Field(() => String)
    Format!: string;

    @Field(() => String)
    MimeType!: string;

    @Field(() => String)
    Title!: string;

    @Field(() => String, { nullable: true })
    Description?: string | null;

    @Field(() => String, { nullable: true })
    EnvironmentID?: string | null;

    @Field(() => Int, { nullable: true })
    Width?: number | null;

    @Field(() => Int, { nullable: true })
    Height?: number | null;

    @Field(() => Float, { nullable: true })
    DurationSeconds?: number | null;

    @Field(() => Float, { nullable: true })
    SizeBytes?: number | null;

    @Field(() => Float, { nullable: true })
    EstimatedCost?: number | null;

    @Field(() => Boolean, { nullable: true })
    ContainsRestrictedData?: boolean;

    @Field(() => String, { nullable: true })
    DataPolicyJSON?: string | null;

    @Field(() => String, { nullable: true })
    EvidenceJSON?: string | null;
}

@ObjectType()
export class PublishMediaRenditionResult {
    @Field(() => Boolean)
    Success!: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String)
    TargetKind!: string;

    @Field(() => String)
    Title!: string;

    @Field(() => String, { nullable: true })
    ChildArtifactID?: string;

    @Field(() => String, { nullable: true })
    ChildArtifactVersionID?: string;

    @Field(() => Int, { nullable: true })
    ChildVersionNumber?: number;

    @Field(() => String, { nullable: true })
    RenditionID?: string;

    @Field(() => String, { nullable: true })
    RecordLinkID?: string;

    @Field(() => Boolean, { nullable: true })
    WasRepublish?: boolean;
}

export const ARTIFACT_FILE_ACCESS_DENIED_MESSAGE = 'You do not have permission to view this artifact file.';

type ResolvedStorageFile = NonNullable<Awaited<ReturnType<FileStorageEngine['ResolveFileObject']>>>;

/**
 * Loads an `MJ: Files` record as `user` and resolves its underlying storage driver & object key
 * through `FileStorageEngine.ResolveFileObject` (`'Read'` permission check).
 */
export async function ResolveArtifactStorageFile(
    fileId: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedStorageFile> {
    const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', user);
    const fileLoaded = await fileEntity.Load(fileId);
    if (!fileLoaded) {
        throw new Error(`File record ${fileId} not found`);
    }

    // Resolve the storage account for this file's provider, gated for the caller (throws on refusal)
    const resolved = await FileStorageEngine.Instance.ResolveFileObject(fileEntity, user, 'Read', provider);
    if (!resolved) {
        throw new Error(`No FileStorageAccount found for ProviderID ${fileEntity.ProviderID}. Cannot resolve file object.`);
    }
    return resolved;
}

/**
 * Loads raw file bytes for a `ContentMode = 'File'` artifact's backing `MJ: Files` row as `user`.
 * Used by `DocumentLiveBlockEngine.LoadArtifactFileBytes` for live `Embed` / `=MJ.IMPORTRANGE` blocks.
 */
export async function LoadArtifactFileStorageBytes(
    fileId: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<Uint8Array | ArrayBuffer | null> {
    const resolved = await ResolveArtifactStorageFile(fileId, user, provider);
    return resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
}

/**
 * Registers the server-side storage bytes loader with `DocumentLiveBlockEngine.Instance` so
 * live `Embed` / `=MJ.IMPORTRANGE` blocks targeting `ContentMode = 'File'` artifacts work in MJServer.
 */
export function RegisterServerArtifactFileBytesLoader(): void {
    DocumentLiveBlockEngine.Instance.RegisterArtifactFileBytesLoader(LoadArtifactFileStorageBytes);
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

    @RefuseImpersonationSessions()
    @Query(() => String, { description: 'Returns a pre-authenticated download URL for an artifact version whose ContentMode is "File".' })
    async ArtifactFileDownloadUrl(
        @Arg('artifactVersionId', () => String) artifactVersionId: string,
        @Ctx() context: AppContext,
    ): Promise<string> {
        AssertNotImpersonationSession(context.userPayload, 'ArtifactFileDownloadUrl');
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

        // Gate 1: Verify the caller has read permission on the parent MJ: Artifacts record
        // and enforce API key scope authorization on the artifact resource.
        const artifactPermissions = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            p,
            artifactVersion.ArtifactID,
            user,
        );
        if (!artifactPermissions.CanRead) {
            throw MarkClientSafeRefusal(new Error(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE));
        }
        await this.CheckAPIKeyScopeAuthorization('artifact:read', artifactVersion.ArtifactID, context.userPayload);

        if (artifactVersion.ContentMode !== 'File') {
            throw new Error(`Artifact version ${artifactVersionId} is not a file artifact (ContentMode=${artifactVersion.ContentMode})`);
        }

        if (!artifactVersion.FileID) {
            throw new Error(`Artifact version ${artifactVersionId} has no associated file`);
        }

        // Gate 2: Resolve the underlying MJ: Files object through the storage account & tracked-file gate.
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
        if (!user) {
            throw new Error('Unauthorized');
        }
        const resolved = await ResolveArtifactStorageFile(fileId, user, provider);
        return resolved.Driver.CreatePreAuthDownloadUrl(resolved.ObjectKey);
    }

    /**
     * Governed 1-click publish for a Media Production rendition (H3).
     * Verifies caller edit permission on the source artifact and persists `MJ: Artifact Renditions`
     * under the server system user with `RequestedByUserID` set to the caller so UI-only users
     * can publish without granting broad client create/update permissions on `MJ: Artifact Renditions`.
     */
    @Mutation(() => PublishMediaRenditionResult)
    async PublishMediaRendition(
        @Arg('input', () => PublishMediaRenditionInput) input: PublishMediaRenditionInput,
        @Ctx() context: AppContext,
    ): Promise<PublishMediaRenditionResult> {
        AssertNotImpersonationSession(context.userPayload, 'PublishMediaRendition');
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user) {
            throw new Error('Unauthorized');
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            throw MarkClientSafeRefusal(new Error(ARTIFACT_FILE_ACCESS_DENIED_MESSAGE));
        }
        await this.CheckAPIKeyScopeAuthorization('artifact:edit', input.SourceArtifactID, context.userPayload);
        const provider = GetReadWriteProvider(context.providers);
        return ExecuteServerPublishMediaRendition(
            {
                ...input,
                TargetKind: (input.TargetKind === 'Video' || input.TargetKind === 'Audio'
                    ? input.TargetKind
                    : 'Image') as ServerMediaPublishTargetKind,
            },
            user,
            provider,
        );
    }

}
