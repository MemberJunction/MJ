import { Injectable } from '@angular/core';
import {
  type IMetadataProvider,
  LogError,
  RunView,
  type UserInfo,
} from '@memberjunction/core';
import {
  MJArtifactEntity,
  MJArtifactRenditionEntity,
  MJArtifactVersionEntity,
  MJEnvironmentEntityExtended,
  MJRecordLinkEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import {
  MEDIA_STUDIO_ARTIFACT_TYPE_IDS,
  type MediaStudioPublishMetadata,
  type MediaStudioPublishResult,
  type MediaStudioPublishTargetKind,
} from './media-studio.types';

/** Parameters accepted by {@link MediaStudioPublishService.PublishMediaCut}. */
export interface MediaStudioPublishRequest {
  Provider: IMetadataProvider;
  CurrentUser: UserInfo;
  SourceArtifactID: string;
  SourceArtifactVersionID: string;
  EnvironmentID?: string;
  Title: string;
  Description?: string;
  Metadata: MediaStudioPublishMetadata;
}

interface ExistingLinkRow {
  ID: string;
  TargetRecordID: string;
  Metadata: string | null;
}

interface ExistingVersionRow {
  ID: string;
  VersionNumber: number;
}

interface ExistingRenditionRow {
  ID: string;
  RecipeKey: string;
  InputDigest: string;
}

const PUBLISH_LINK_TYPE = 'PublishedOutput';

function computeDeterministicDigestHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b9;
  let h4 = 0x85ebca6b;
  let h5 = 0xc2b2ae35;
  let h6 = 0x27d4eb2f;
  let h7 = 0x165667b1;
  let h8 = 0xd3a2646c;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (code ^ (i * 31)), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((code << 5) ^ i), 0x27d4eb2f) >>> 0;
    h5 = Math.imul(h5 ^ (code + i * 7), 0x165667b1) >>> 0;
    h6 = Math.imul(h6 ^ (code ^ 0x55), 0xd3a2646c) >>> 0;
    h7 = Math.imul(h7 ^ ((code << 3) + i), 0x9e3779b9) >>> 0;
    h8 = Math.imul(h8 ^ (code + i * 13), 0x01000193) >>> 0;
  }
  return [h1, h2, h3, h4, h5, h6, h7, h8]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

function targetArtifactTypeIdForKind(kind: MediaStudioPublishTargetKind): string {
  switch (kind) {
    case 'Image':
      return MEDIA_STUDIO_ARTIFACT_TYPE_IDS.Image;
    case 'Audio':
      return MEDIA_STUDIO_ARTIFACT_TYPE_IDS.Audio;
    case 'Video':
    default:
      return MEDIA_STUDIO_ARTIFACT_TYPE_IDS.Video;
  }
}

function buildPublishFileName(title: string, format: string): string {
  const safeBase = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'published-media';
  const ext = (format || 'bin').trim().replace(/^\./, '').toLowerCase();
  return `${safeBase}.${ext}`;
}

/**
 * Governed 1-click Publish service for Image, Video, and Audio Media Productions.
 *
 * Creates (or versions when already linked via `MJ: Record Links`) a child `Image`, `Video`,
 * or `Audio` artifact with `ContentMode = 'File'` pointing to MJ Storage (`FileID`), records
 * or updates the corresponding `MJ: Artifact Renditions` row with `Status = 'Published'` and
 * restricted-data provenance (`ContainsRestrictedData`, `DataPolicyJSON`), and links the
 * production to its published output via `MJ: Record Links`.
 */
@Injectable({
  providedIn: 'root',
})
export class MediaStudioPublishService {
  /**
   * Executes governed 1-click publish for the selected Media rendition.
   */
  public async PublishMediaCut(
    request: MediaStudioPublishRequest,
  ): Promise<MediaStudioPublishResult> {
    const cleanTitle = request.Title.trim() || request.Metadata.DefaultTitle;
    const targetKind = request.Metadata.TargetKind;

    if (!request.Metadata.SourceFileID) {
      return {
        Success: false,
        ErrorMessage:
          'No MJ Storage file is attached to this rendition yet. Generate or render an output before publishing.',
        TargetKind: targetKind,
        Title: cleanTitle,
      };
    }
    if (!request.SourceArtifactVersionID?.trim()) {
      return {
        Success: false,
        ErrorMessage:
          'Cannot publish before the Media production has a saved Artifact Version.',
        TargetKind: targetKind,
        Title: cleanTitle,
      };
    }

    try {
      const provider = request.Provider;
      const user = request.CurrentUser;
      const rv = RunView.FromMetadataProvider(provider);
      const artifactEntityInfo = provider.EntityByName('MJ: Artifacts');

      const existingLink = await this.findExistingPublishedChildLink(
        rv,
        user,
        artifactEntityInfo?.ID ?? null,
        request.SourceArtifactID,
        targetKind,
        request.Metadata.RecipeKey,
      );

      let childArtifactId = existingLink?.TargetRecordID ?? null;
      let nextVersionNumber = 1;

      if (childArtifactId) {
        nextVersionNumber = await this.resolveNextVersionNumber(rv, user, childArtifactId);
      } else {
        const createdArtifact = await this.createChildArtifact(request, cleanTitle);
        if (!createdArtifact.Success || !createdArtifact.ArtifactID) {
          return {
            Success: false,
            ErrorMessage: createdArtifact.ErrorMessage || 'Failed to create published artifact.',
            TargetKind: targetKind,
            Title: cleanTitle,
          };
        }
        childArtifactId = createdArtifact.ArtifactID;
      }

      const childVersion = await this.createChildFileVersion(
        request,
        childArtifactId,
        nextVersionNumber,
        cleanTitle,
      );
      if (!childVersion.Success || !childVersion.VersionID) {
        return {
          Success: false,
          ErrorMessage:
            childVersion.ErrorMessage || 'Failed to create published File artifact version.',
          TargetKind: targetKind,
          Title: cleanTitle,
        };
      }

      const renditionResult = await this.upsertPublishedRendition(
        request,
        rv,
        childVersion.VersionID,
      );
      if (!renditionResult.Success) {
        return {
          Success: false,
          ErrorMessage:
            renditionResult.ErrorMessage || 'Failed to record published rendition.',
          TargetKind: targetKind,
          Title: cleanTitle,
        };
      }

      let recordLinkId = existingLink?.ID;
      if (!existingLink && artifactEntityInfo?.ID) {
        const linkRes = await this.createRecordLink(
          request,
          artifactEntityInfo.ID,
          childArtifactId,
          childVersion.VersionID,
          renditionResult.RenditionID ?? null,
        );
        if (!linkRes.Success) {
          return {
            Success: false,
            ErrorMessage: linkRes.ErrorMessage || 'Failed to create MJ: Record Links entry.',
            TargetKind: targetKind,
            Title: cleanTitle,
          };
        }
        recordLinkId = linkRes.RecordLinkID;
      }

      return {
        Success: true,
        ChildArtifactID: childArtifactId,
        ChildArtifactVersionID: childVersion.VersionID,
        ChildVersionNumber: nextVersionNumber,
        RenditionID: renditionResult.RenditionID,
        RecordLinkID: recordLinkId,
        TargetKind: targetKind,
        Title: cleanTitle,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`MediaStudioPublishService.PublishMediaCut failed: ${msg}`);
      return {
        Success: false,
        ErrorMessage: msg,
        TargetKind: targetKind,
        Title: cleanTitle,
      };
    }
  }

  private async findExistingPublishedChildLink(
    rv: RunView,
    user: UserInfo,
    artifactEntityId: string | null,
    sourceArtifactId: string,
    targetKind: MediaStudioPublishTargetKind,
    recipeKey: string,
  ): Promise<ExistingLinkRow | null> {
    if (!artifactEntityId || !sourceArtifactId) {
      return null;
    }
    const filter = [
      `SourceEntityID='${EscapeSQLString(artifactEntityId)}'`,
      `TargetEntityID='${EscapeSQLString(artifactEntityId)}'`,
      `SourceRecordID='${EscapeSQLString(sourceArtifactId)}'`,
      `LinkType='${PUBLISH_LINK_TYPE}'`,
    ].join(' AND ');

    const res = await rv.RunView<ExistingLinkRow>(
      {
        EntityName: 'MJ: Record Links',
        ExtraFilter: filter,
        Fields: ['ID', 'TargetRecordID', 'Metadata'],
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
      return null;
    }

    for (const row of res.Results) {
      if (!row?.TargetRecordID) {
        continue;
      }
      if (!row.Metadata) {
        continue;
      }
      try {
        const meta = JSON.parse(row.Metadata) as { MediaKind?: string; RecipeKey?: string };
        if (meta.MediaKind === targetKind && (!meta.RecipeKey || meta.RecipeKey === recipeKey)) {
          return row;
        }
      } catch {
        // Ignore malformed metadata JSON
      }
    }
    return null;
  }

  private async resolveNextVersionNumber(
    rv: RunView,
    user: UserInfo,
    artifactId: string,
  ): Promise<number> {
    const res = await rv.RunView<ExistingVersionRow>(
      {
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
        OrderBy: 'VersionNumber DESC',
        Fields: ['ID', 'VersionNumber'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
      const latest = res.Results[0]?.VersionNumber;
      if (typeof latest === 'number' && Number.isFinite(latest) && latest > 0) {
        return latest + 1;
      }
    }
    return 1;
  }

  private async createChildArtifact(
    request: MediaStudioPublishRequest,
    cleanTitle: string,
  ): Promise<{ Success: boolean; ArtifactID?: string; ErrorMessage?: string }> {
    const entity = await request.Provider.GetEntityObject<MJArtifactEntity>(
      'MJ: Artifacts',
      request.CurrentUser,
    );
    entity.NewRecord();
    entity.Name = cleanTitle;
    entity.Description =
      request.Description?.trim() ||
      `Published ${request.Metadata.TargetKind} cut for ${request.Metadata.Audience}`;
    entity.TypeID = targetArtifactTypeIdForKind(request.Metadata.TargetKind);
    entity.EnvironmentID =
      request.EnvironmentID?.trim() || MJEnvironmentEntityExtended.DefaultEnvironmentID;
    entity.UserID = request.CurrentUser.ID;
    entity.Visibility = 'Always';

    const saved = await entity.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage:
          entity.LatestResult?.CompleteMessage || 'Failed to save child MJ: Artifacts record.',
      };
    }
    return { Success: true, ArtifactID: entity.ID };
  }

  private async createChildFileVersion(
    request: MediaStudioPublishRequest,
    childArtifactId: string,
    versionNumber: number,
    cleanTitle: string,
  ): Promise<{ Success: boolean; VersionID?: string; ErrorMessage?: string }> {
    const version = await request.Provider.GetEntityObject<MJArtifactVersionEntity>(
      'MJ: Artifact Versions',
      request.CurrentUser,
    );
    version.NewRecord();
    version.ArtifactID = childArtifactId;
    version.VersionNumber = versionNumber;
    version.Name = cleanTitle;
    version.Description =
      request.Description?.trim() ||
      `Published from Media Production (${request.Metadata.RecipeKey})`;
    version.UserID = request.CurrentUser.ID;
    version.ContentMode = 'File';
    version.FileID = request.Metadata.SourceFileID;
    version.MimeType = request.Metadata.MimeType;
    version.FileName = buildPublishFileName(cleanTitle, request.Metadata.Format);
    if (request.Metadata.SizeBytes != null) {
      version.ContentSizeBytes = request.Metadata.SizeBytes;
    }

    const saved = await version.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage:
          version.LatestResult?.CompleteMessage ||
          'Failed to save published MJ: Artifact Versions record.',
      };
    }
    return { Success: true, VersionID: version.ID };
  }

  private async upsertPublishedRendition(
    request: MediaStudioPublishRequest,
    rv: RunView,
    outputArtifactVersionId: string,
  ): Promise<{ Success: boolean; RenditionID?: string; ErrorMessage?: string }> {
    const meta = request.Metadata;
    const digestInput = JSON.stringify([
      request.SourceArtifactVersionID,
      meta.RecipeKey,
      meta.SourceFileID,
      meta.Format,
      meta.AsOfDate ?? '',
    ]);
    const inputDigest = computeDeterministicDigestHex(digestInput);

    let existingId = meta.RenditionID;
    if (!existingId && request.SourceArtifactVersionID) {
      const checkRes = await rv.RunView<ExistingRenditionRow>(
        {
          EntityName: 'MJ: Artifact Renditions',
          ExtraFilter: [
            `SourceArtifactVersionID='${EscapeSQLString(request.SourceArtifactVersionID)}'`,
            `RecipeKey='${EscapeSQLString(meta.RecipeKey)}'`,
            `InputDigest='${EscapeSQLString(inputDigest)}'`,
          ].join(' AND '),
          Fields: ['ID', 'RecipeKey', 'InputDigest'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        request.CurrentUser,
      );
      if (checkRes.Success && checkRes.Results?.length) {
        existingId = checkRes.Results[0].ID;
      }
    }

    const rendition = await request.Provider.GetEntityObject<MJArtifactRenditionEntity>(
      'MJ: Artifact Renditions',
      request.CurrentUser,
    );

    let loadedExisting = false;
    if (existingId) {
      loadedExisting = await rendition.Load(existingId);
    }

    if (!loadedExisting) {
      rendition.NewRecord();
      rendition.SourceArtifactVersionID = request.SourceArtifactVersionID;
      rendition.RecipeKey = meta.RecipeKey;
      rendition.InputDigest = inputDigest;
      rendition.RequestedByUserID = request.CurrentUser.ID;
      rendition.MediaKind = meta.TargetKind;
      rendition.Format = meta.Format;
    }

    rendition.FileID = meta.SourceFileID;
    rendition.OutputArtifactVersionID = outputArtifactVersionId;
    rendition.Status = 'Published';
    if (meta.Width != null) {
      rendition.Width = meta.Width;
    }
    if (meta.Height != null) {
      rendition.Height = meta.Height;
    }
    if (meta.DurationSeconds != null) {
      rendition.DurationSeconds = Number(meta.DurationSeconds.toFixed(3));
    }
    if (meta.SizeBytes != null) {
      rendition.SizeBytes = meta.SizeBytes;
    }
    if (meta.EstimatedCost != null) {
      rendition.EstimatedCost = meta.EstimatedCost;
    }
    rendition.ContainsRestrictedData = meta.ContainsRestrictedData;
    rendition.DataPolicyJSON = JSON.stringify({
      Audience: meta.Audience,
      Sources: meta.Sources,
      AsOfDate: meta.AsOfDate,
      ContainsRestrictedData: meta.ContainsRestrictedData,
    });
    rendition.CompletedAt = new Date();

    const saved = await rendition.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage:
          rendition.LatestResult?.CompleteMessage ||
          'Failed to save MJ: Artifact Renditions record.',
      };
    }

    return {
      Success: true,
      RenditionID: rendition.ID || existingId || undefined,
    };
  }

  private async createRecordLink(
    request: MediaStudioPublishRequest,
    artifactEntityId: string,
    childArtifactId: string,
    childVersionId: string,
    renditionId: string | null,
  ): Promise<{ Success: boolean; RecordLinkID?: string; ErrorMessage?: string }> {
    const link = await request.Provider.GetEntityObject<MJRecordLinkEntity>(
      'MJ: Record Links',
      request.CurrentUser,
    );
    link.NewRecord();
    link.SourceEntityID = artifactEntityId;
    link.SourceRecordID = request.SourceArtifactID;
    link.TargetEntityID = artifactEntityId;
    link.TargetRecordID = childArtifactId;
    link.LinkType = PUBLISH_LINK_TYPE;
    link.Sequence = 1;
    link.Metadata = JSON.stringify({
      MediaKind: request.Metadata.TargetKind,
      RecipeKey: request.Metadata.RecipeKey,
      SourceVersionID: request.SourceArtifactVersionID,
      OutputVersionID: childVersionId,
      RenditionID: renditionId,
    });

    const saved = await link.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage:
          link.LatestResult?.CompleteMessage || 'Failed to save MJ: Record Links record.',
      };
    }
    return { Success: true, RecordLinkID: link.ID };
  }
}
