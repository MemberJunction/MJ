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
  ParseRenditionDataPolicy,
  type RenditionDataPolicy,
  type RestrictedFieldRequirement,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, SafeJSONParse } from '@memberjunction/global';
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

/** Parameters accepted by {@link MediaStudioPublishService.LoadPersistedRenditionGovernance}. */
export interface LoadPersistedRenditionGovernanceRequest {
  Provider: IMetadataProvider;
  CurrentUser: UserInfo;
  SourceArtifactVersionID?: string | null;
  RenditionID?: string | null;
  RecipeKey?: string | null;
  SourceFileID?: string | null;
}

/** Persisted restricted-data governance state loaded from `MJ: Artifact Renditions`. */
export interface PersistedRenditionGovernanceResult {
  Success: boolean;
  ContainsRestrictedData: boolean;
  DataPolicyJSON: string | null;
  RenditionID: string | null;
  ErrorMessage?: string;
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
  RecipeKey?: string;
  InputDigest?: string;
  FileID?: string | null;
  ContainsRestrictedData?: boolean;
  DataPolicyJSON?: string | null;
}

interface PriorRenditionSnapshot {
  FileID: string | null;
  OutputArtifactVersionID: string | null;
  Status: MJArtifactRenditionEntity['Status'];
  ContainsRestrictedData: boolean;
  DataPolicyJSON: string | null;
  EvidenceJSON: string | null;
  CompletedAt: Date | null;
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
  const safeBase =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'published-media';
  const ext = (format || 'bin').trim().replace(/^\./, '').toLowerCase();
  return `${safeBase}.${ext}`;
}

function mergeRestrictedFieldRequirements(
  existing: readonly RestrictedFieldRequirement[] | undefined,
  incoming: readonly RestrictedFieldRequirement[] | undefined,
): RestrictedFieldRequirement[] {
  const byEntityKey = new Map<
    string,
    { EntityName: string; WholeEntity: boolean; Fields: Map<string, string> }
  >();

  const addList = (list: readonly RestrictedFieldRequirement[] | undefined): void => {
    if (!Array.isArray(list)) {
      return;
    }
    for (const item of list) {
      const entityName = (item?.EntityName ?? '').trim();
      if (!entityName) {
        continue;
      }
      const entityKey = entityName.toLowerCase();
      let entry = byEntityKey.get(entityKey);
      if (!entry) {
        entry = { EntityName: entityName, WholeEntity: false, Fields: new Map<string, string>() };
        byEntityKey.set(entityKey, entry);
      }
      const validFields = Array.isArray(item.Fields)
        ? item.Fields.map((f: string) => (typeof f === 'string' ? f.trim() : '')).filter(Boolean)
        : [];
      if (validFields.length === 0) {
        entry.WholeEntity = true;
        entry.Fields.clear();
      } else if (!entry.WholeEntity) {
        for (const f of validFields) {
          const fKey = f.toLowerCase();
          if (!entry.Fields.has(fKey)) {
            entry.Fields.set(fKey, f);
          }
        }
      }
    }
  };

  addList(existing);
  addList(incoming);

  return Array.from(byEntityKey.values())
    .sort((a, b) => a.EntityName.localeCompare(b.EntityName))
    .map((entry) => ({
      EntityName: entry.EntityName,
      ...(!entry.WholeEntity && entry.Fields.size > 0
        ? { Fields: Array.from(entry.Fields.values()) }
        : {}),
    }));
}

/** Options for fail-closed principal scoping in {@link BuildMergedRenditionDataPolicyJSON}. */
export interface BuildMergedRenditionDataPolicyOptions {
  HasUnmappedRestrictedSources?: boolean;
  PublisherUserID?: string | null;
}

function buildPublisherScopedEntitledUserIds(publisherUserId: string | null | undefined): string[] {
  const trimmed = typeof publisherUserId === 'string' ? publisherUserId.trim() : '';
  return trimmed && IsValidUUID(trimmed) ? [trimmed] : [];
}

function hasExplicitPrincipalConstraint(policy: RenditionDataPolicy | null | undefined): boolean {
  if (!policy) {
    return false;
  }
  return (
    policy.EntitledUserIDs !== undefined ||
    policy.EntitledRoleIDs !== undefined ||
    policy.EntitledRoleNames !== undefined
  );
}

function hasEffectiveEntitlementRule(policy: RenditionDataPolicy): boolean {
  const hasFields = Array.isArray(policy.RestrictedFields) && policy.RestrictedFields.length > 0;
  const hasPrincipals = hasExplicitPrincipalConstraint(policy);
  const hasExplicitPublisherDecision =
    policy.PublisherPolicy?.AllowWidening === true ||
    policy.PublisherPolicy?.AllowWidening === false;
  return hasFields || hasPrincipals || hasExplicitPublisherDecision;
}

/**
 * Produces a valid `RenditionDataPolicy` JSON string accepted by {@link ParseRenditionDataPolicy}.
 * Preserves any valid existing policy on the rendition, merges newly discovered `RestrictedFields`
 * without ever writing disallowed keys, adds a fail-closed publisher-scoped `EntitledUserIDs`
 * constraint whenever any restricted source could not be exhaustively mapped to `RestrictedFields`,
 * and never writes an empty `{}` policy for restricted renditions.
 */
export function BuildMergedRenditionDataPolicyJSON(
  existingRawPolicyJson: string | null | undefined,
  incomingRestrictedFields: readonly RestrictedFieldRequirement[] | undefined,
  containsRestrictedData: boolean,
  options: BuildMergedRenditionDataPolicyOptions = {},
): string | null {
  const existingPolicy = ParseRenditionDataPolicy(existingRawPolicyJson);
  const mergedFields = mergeRestrictedFieldRequirements(
    existingPolicy?.RestrictedFields,
    incomingRestrictedFields,
  );
  const publisherScopedIds = buildPublisherScopedEntitledUserIds(options.PublisherUserID);
  const hasUnmapped = Boolean(options.HasUnmappedRestrictedSources);

  if (existingPolicy !== null) {
    const merged: RenditionDataPolicy = {
      ...existingPolicy,
      ...(mergedFields.length > 0 ? { RestrictedFields: mergedFields } : {}),
    };
    if (containsRestrictedData) {
      if (hasUnmapped && !hasExplicitPrincipalConstraint(merged)) {
        merged.EntitledUserIDs = publisherScopedIds;
      }
      if (!hasEffectiveEntitlementRule(merged)) {
        merged.EntitledUserIDs = publisherScopedIds;
      }
    }
    return JSON.stringify(merged);
  }

  if (!containsRestrictedData) {
    return null;
  }

  const nextPolicy: RenditionDataPolicy = {
    ...(mergedFields.length > 0 ? { RestrictedFields: mergedFields } : {}),
  };
  if (hasUnmapped || mergedFields.length === 0) {
    nextPolicy.EntitledUserIDs = publisherScopedIds;
  }
  return JSON.stringify(nextPolicy);
}

/**
 * Merges publish governance provenance (`Audience`, `Sources`, `AsOfDate`, `ContainsRestrictedData`)
 * into `ArtifactRendition.EvidenceJSON` while preserving any existing render/review evidence keys.
 */
export function BuildMergedRenditionEvidenceJSON(
  existingRawEvidenceJson: string | null | undefined,
  meta: MediaStudioPublishMetadata,
  effectiveContainsRestrictedData: boolean,
): string {
  const parsedExisting =
    typeof existingRawEvidenceJson === 'string' && existingRawEvidenceJson.trim().length > 0
      ? SafeJSONParse<Record<string, unknown>>(existingRawEvidenceJson)
      : null;
  const base =
    parsedExisting && typeof parsedExisting === 'object' && !Array.isArray(parsedExisting)
      ? { ...parsedExisting }
      : {};

  return JSON.stringify({
    ...base,
    Audience: meta.Audience,
    Sources: meta.Sources,
    AsOfDate: meta.AsOfDate,
    ContainsRestrictedData: effectiveContainsRestrictedData,
  });
}

/**
 * Governed 1-click Publish service for Image, Video, and Audio Media Productions.
 *
 * Creates (or versions when already linked via `MJ: Record Links`) a child `Image`, `Video`,
 * or `Audio` artifact with `ContentMode = 'File'` pointing to MJ Storage (`FileID`), records
 * or updates the corresponding `MJ: Artifact Renditions` row with `Status = 'Published'` and
 * valid `RenditionDataPolicy` / `EvidenceJSON` provenance, and links the production to its
 * published output via `MJ: Record Links` with deterministic rollback on downstream failure.
 */
@Injectable({
  providedIn: 'root',
})
export class MediaStudioPublishService {
  /**
   * Loads any persisted `ContainsRestrictedData` flag and `DataPolicyJSON` from existing
   * `MJ: Artifact Renditions` rows before displaying the publish governance disclosure.
   */
  public async LoadPersistedRenditionGovernance(
    request: LoadPersistedRenditionGovernanceRequest,
  ): Promise<PersistedRenditionGovernanceResult> {
    if (!request.Provider || !request.CurrentUser) {
      return {
        Success: false,
        ContainsRestrictedData: false,
        DataPolicyJSON: null,
        RenditionID: request.RenditionID ?? null,
        ErrorMessage: 'Unable to verify rendition governance: no active user session.',
      };
    }

    const clauses: string[] = [];
    if (request.RenditionID?.trim()) {
      clauses.push(`ID='${EscapeSQLString(request.RenditionID.trim())}'`);
    }
    if (request.SourceArtifactVersionID?.trim() && request.RecipeKey?.trim()) {
      clauses.push(
        `(SourceArtifactVersionID='${EscapeSQLString(request.SourceArtifactVersionID.trim())}' AND RecipeKey='${EscapeSQLString(request.RecipeKey.trim())}')`,
      );
    }
    if (request.SourceArtifactVersionID?.trim() && request.SourceFileID?.trim()) {
      clauses.push(
        `(SourceArtifactVersionID='${EscapeSQLString(request.SourceArtifactVersionID.trim())}' AND FileID='${EscapeSQLString(request.SourceFileID.trim())}')`,
      );
    }
    if (clauses.length === 0) {
      return {
        Success: true,
        ContainsRestrictedData: false,
        DataPolicyJSON: null,
        RenditionID: null,
      };
    }

    try {
      const rv = RunView.FromMetadataProvider(request.Provider);
      const res = await rv.RunView<ExistingRenditionRow>(
        {
          EntityName: 'MJ: Artifact Renditions',
          ExtraFilter: clauses.join(' OR '),
          Fields: ['ID', 'ContainsRestrictedData', 'DataPolicyJSON', 'FileID', 'RecipeKey'],
          ResultType: 'simple',
        },
        request.CurrentUser,
      );
      if (!res.Success) {
        return {
          Success: false,
          ContainsRestrictedData: false,
          DataPolicyJSON: null,
          RenditionID: request.RenditionID ?? null,
          ErrorMessage:
            res.ErrorMessage || 'Failed to load persisted rendition governance metadata.',
        };
      }
      const rows = Array.isArray(res.Results) ? res.Results : [];
      const anyRestricted = rows.some((r) => Boolean(r?.ContainsRestrictedData));
      const matchedRow =
        rows.find((r) => Boolean(r?.ContainsRestrictedData) && Boolean(r?.DataPolicyJSON)) ??
        rows.find((r) => Boolean(r?.ContainsRestrictedData)) ??
        rows[0] ??
        null;
      return {
        Success: true,
        ContainsRestrictedData: anyRestricted,
        DataPolicyJSON: matchedRow?.DataPolicyJSON ?? null,
        RenditionID: matchedRow?.ID ?? request.RenditionID ?? null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`MediaStudioPublishService.LoadPersistedRenditionGovernance failed: ${msg}`);
      return {
        Success: false,
        ContainsRestrictedData: false,
        DataPolicyJSON: null,
        RenditionID: request.RenditionID ?? null,
        ErrorMessage: msg,
      };
    }
  }

  /**
   * Executes governed 1-click publish for the selected Media rendition.
   */
  public async PublishMediaCut(
    request: MediaStudioPublishRequest,
  ): Promise<MediaStudioPublishResult> {
    const cleanTitle = request.Title.trim() || request.Metadata.DefaultTitle;
    const targetKind = request.Metadata.TargetKind;

    const validationError = this.validatePublishRequest(request);
    if (validationError) {
      return {
        Success: false,
        ErrorMessage: validationError,
        TargetKind: targetKind,
        Title: cleanTitle,
      };
    }

    const provider = request.Provider;
    const user = request.CurrentUser;

    // H3: In browser/GraphQL sessions, route publish through the server PublishMediaRendition
    // mutation so UI-only users can publish without direct client write access to MJ: Artifact Renditions.
    const gqlCapable = provider as unknown as {
      ExecuteGQL?: (
        query: string,
        variables?: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>;
    };
    if (typeof gqlCapable.ExecuteGQL === 'function') {
      try {
        const meta = request.Metadata;
        const dataPolicyJson = BuildMergedRenditionDataPolicyJSON(
          null,
          meta.RestrictedFields,
          Boolean(meta.ContainsRestrictedData),
          {
            HasUnmappedRestrictedSources: Boolean(meta.HasUnmappedRestrictedSources),
            PublisherUserID: user.ID,
          },
        );
        const evidenceJson = BuildMergedRenditionEvidenceJSON(
          null,
          meta,
          Boolean(meta.ContainsRestrictedData),
        );
        const mutation = `
          mutation PublishMediaRendition($input: PublishMediaRenditionInput!) {
            PublishMediaRendition(input: $input) {
              Success
              ErrorMessage
              TargetKind
              Title
              ChildArtifactID
              ChildArtifactVersionID
              ChildVersionNumber
              RenditionID
              RecordLinkID
              WasRepublish
            }
          }
        `;
        const gqlRes = await gqlCapable.ExecuteGQL(mutation, {
          input: {
            SourceArtifactID: request.SourceArtifactID,
            SourceArtifactVersionID: request.SourceArtifactVersionID,
            SourceFileID: meta.SourceFileID,
            RenditionID: meta.RenditionID ?? null,
            RecipeKey: meta.RecipeKey,
            TargetKind: meta.TargetKind,
            Format: meta.Format,
            MimeType: meta.MimeType,
            Title: cleanTitle,
            Description: request.Description?.trim() || null,
            EnvironmentID: request.EnvironmentID?.trim() || null,
            Width: meta.Width ?? null,
            Height: meta.Height ?? null,
            DurationSeconds: meta.DurationSeconds ?? null,
            SizeBytes: meta.SizeBytes ?? null,
            EstimatedCost: meta.EstimatedCost ?? null,
            ContainsRestrictedData: Boolean(meta.ContainsRestrictedData),
            DataPolicyJSON: dataPolicyJson,
            EvidenceJSON: evidenceJson,
          },
        });
        const payload = (gqlRes as { PublishMediaRendition?: Partial<MediaStudioPublishResult> })
          ?.PublishMediaRendition;
        if (payload && typeof payload.Success === 'boolean') {
          return {
            Success: payload.Success,
            ErrorMessage: payload.ErrorMessage,
            TargetKind: (payload.TargetKind as MediaStudioPublishTargetKind) || targetKind,
            Title: payload.Title || cleanTitle,
            ChildArtifactID: payload.ChildArtifactID,
            ChildArtifactVersionID: payload.ChildArtifactVersionID,
            ChildVersionNumber: payload.ChildVersionNumber,
            RenditionID: payload.RenditionID,
            RecordLinkID: payload.RecordLinkID,
          };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          Success: false,
          ErrorMessage: msg,
          TargetKind: targetKind,
          Title: cleanTitle,
        };
      }
    }
    const artifactEntityInfo = provider.EntityByName('MJ: Artifacts');
    if (!artifactEntityInfo?.ID) {
      return {
        Success: false,
        ErrorMessage: "Cannot publish: 'MJ: Artifacts' entity metadata is unavailable.",
        TargetKind: targetKind,
        Title: cleanTitle,
      };
    }

    let createdArtifactEntity: MJArtifactEntity | null = null;
    let createdVersionEntity: MJArtifactVersionEntity | null = null;
    let createdRenditionEntity: MJArtifactRenditionEntity | null = null;
    let updatedExistingRendition: {
      Entity: MJArtifactRenditionEntity;
      Prior: PriorRenditionSnapshot;
    } | null = null;

    const rollbackCreatedRecords = async (): Promise<void> => {
      if (createdRenditionEntity) {
        await this.safeDeleteEntity(createdRenditionEntity);
        createdRenditionEntity = null;
      } else if (updatedExistingRendition) {
        await this.restoreRenditionSnapshot(
          updatedExistingRendition.Entity,
          updatedExistingRendition.Prior,
        );
        updatedExistingRendition = null;
      }
      if (createdVersionEntity) {
        await this.safeDeleteEntity(createdVersionEntity);
        createdVersionEntity = null;
      }
      if (createdArtifactEntity) {
        await this.safeDeleteEntity(createdArtifactEntity);
        createdArtifactEntity = null;
      }
    };

    try {
      const rv = RunView.FromMetadataProvider(provider);

      const linkLookup = await this.findExistingPublishedChildLink(
        rv,
        user,
        artifactEntityInfo.ID,
        request.SourceArtifactID,
        targetKind,
        request.Metadata.RecipeKey,
      );
      if (!linkLookup.Success) {
        return {
          Success: false,
          ErrorMessage:
            linkLookup.ErrorMessage ||
            'Failed to verify existing published artifact links before publishing.',
          TargetKind: targetKind,
          Title: cleanTitle,
        };
      }

      const existingLink = linkLookup.Link;
      let childArtifactId = existingLink?.TargetRecordID ?? null;
      let nextVersionNumber = 1;

      if (childArtifactId) {
        const versionLookup = await this.resolveNextVersionNumber(rv, user, childArtifactId);
        if (!versionLookup.Success || !versionLookup.VersionNumber) {
          return {
            Success: false,
            ErrorMessage:
              versionLookup.ErrorMessage || 'Failed to determine next published version number.',
            TargetKind: targetKind,
            Title: cleanTitle,
          };
        }
        nextVersionNumber = versionLookup.VersionNumber;
      } else {
        const createdArtifact = await this.createChildArtifact(request, cleanTitle);
        if (!createdArtifact.Success || !createdArtifact.ArtifactID || !createdArtifact.Entity) {
          return {
            Success: false,
            ErrorMessage: createdArtifact.ErrorMessage || 'Failed to create published artifact.',
            TargetKind: targetKind,
            Title: cleanTitle,
          };
        }
        childArtifactId = createdArtifact.ArtifactID;
        createdArtifactEntity = createdArtifact.Entity;
      }

      const childVersion = await this.createChildFileVersion(
        request,
        childArtifactId,
        nextVersionNumber,
        cleanTitle,
      );
      if (!childVersion.Success || !childVersion.VersionID || !childVersion.Entity) {
        await rollbackCreatedRecords();
        return {
          Success: false,
          ErrorMessage:
            childVersion.ErrorMessage || 'Failed to create published File artifact version.',
          TargetKind: targetKind,
          Title: cleanTitle,
        };
      }
      createdVersionEntity = childVersion.Entity;

      const renditionResult = await this.upsertPublishedRendition(
        request,
        rv,
        childVersion.VersionID,
      );
      if (!renditionResult.Success) {
        await rollbackCreatedRecords();
        return {
          Success: false,
          ErrorMessage:
            renditionResult.ErrorMessage || 'Failed to record published rendition.',
          TargetKind: targetKind,
          Title: cleanTitle,
        };
      }
      if (renditionResult.CreatedNew && renditionResult.Entity) {
        createdRenditionEntity = renditionResult.Entity;
      } else if (renditionResult.Entity && renditionResult.PriorSnapshot) {
        updatedExistingRendition = {
          Entity: renditionResult.Entity,
          Prior: renditionResult.PriorSnapshot,
        };
      }

      let recordLinkId = existingLink?.ID;
      if (!existingLink) {
        const linkRes = await this.createRecordLink(
          request,
          artifactEntityInfo.ID,
          childArtifactId,
          childVersion.VersionID,
          renditionResult.RenditionID ?? null,
        );
        if (!linkRes.Success) {
          await rollbackCreatedRecords();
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
      await rollbackCreatedRecords();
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

  private validatePublishRequest(request: MediaStudioPublishRequest): string | null {
    if (!request.Provider || !request.CurrentUser) {
      return 'Unable to publish: no active user session.';
    }
    if (!request.Metadata.SourceFileID?.trim()) {
      return (
        request.Metadata.UnavailableReason ||
        'No MJ Storage file is attached to this rendition yet. Generate or render an output before publishing.'
      );
    }
    if (!request.SourceArtifactID?.trim()) {
      return 'Cannot publish without a valid source Media Artifact ID.';
    }
    if (!request.SourceArtifactVersionID?.trim()) {
      return 'Cannot publish before the Media production has a saved Artifact Version.';
    }
    return null;
  }

  private async findExistingPublishedChildLink(
    rv: RunView,
    user: UserInfo,
    artifactEntityId: string,
    sourceArtifactId: string,
    targetKind: MediaStudioPublishTargetKind,
    recipeKey: string,
  ): Promise<{ Success: boolean; Link: ExistingLinkRow | null; ErrorMessage?: string }> {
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
    if (!res.Success) {
      return {
        Success: false,
        Link: null,
        ErrorMessage: res.ErrorMessage || 'Failed to query existing MJ: Record Links.',
      };
    }
    if (!Array.isArray(res.Results) || res.Results.length === 0) {
      return { Success: true, Link: null };
    }

    for (const row of res.Results) {
      if (!row?.TargetRecordID || !row.Metadata) {
        continue;
      }
      try {
        const meta = JSON.parse(row.Metadata) as { MediaKind?: string; RecipeKey?: string };
        if (meta.MediaKind === targetKind && (!meta.RecipeKey || meta.RecipeKey === recipeKey)) {
          return { Success: true, Link: row };
        }
      } catch {
        // Ignore malformed metadata JSON
      }
    }
    return { Success: true, Link: null };
  }

  private async resolveNextVersionNumber(
    rv: RunView,
    user: UserInfo,
    artifactId: string,
  ): Promise<{ Success: boolean; VersionNumber?: number; ErrorMessage?: string }> {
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
    if (!res.Success) {
      return {
        Success: false,
        ErrorMessage:
          res.ErrorMessage || 'Failed to query latest published Artifact Version number.',
      };
    }
    if (Array.isArray(res.Results) && res.Results.length > 0) {
      const latest = res.Results[0]?.VersionNumber;
      if (typeof latest === 'number' && Number.isFinite(latest) && latest > 0) {
        return { Success: true, VersionNumber: latest + 1 };
      }
    }
    return { Success: true, VersionNumber: 1 };
  }

  private async createChildArtifact(
    request: MediaStudioPublishRequest,
    cleanTitle: string,
  ): Promise<{
    Success: boolean;
    ArtifactID?: string;
    Entity?: MJArtifactEntity;
    ErrorMessage?: string;
  }> {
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
    let resolvedEnvironmentId = request.EnvironmentID?.trim() || '';
    if (!resolvedEnvironmentId && request.SourceArtifactID) {
      const rvEnv = RunView.FromMetadataProvider(request.Provider);
      const envRes = await rvEnv.RunView<{ EnvironmentID?: string | null }>(
        {
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `ID = '${EscapeSQLString(request.SourceArtifactID)}'`,
          Fields: ['EnvironmentID'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        request.CurrentUser,
      );
      if (envRes.Success && envRes.Results?.[0]?.EnvironmentID) {
        resolvedEnvironmentId = envRes.Results[0].EnvironmentID.trim();
      }
    }
    entity.EnvironmentID =
      resolvedEnvironmentId || MJEnvironmentEntityExtended.DefaultEnvironmentID;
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
    return { Success: true, ArtifactID: entity.ID, Entity: entity };
  }

  private async createChildFileVersion(
    request: MediaStudioPublishRequest,
    childArtifactId: string,
    versionNumber: number,
    cleanTitle: string,
  ): Promise<{
    Success: boolean;
    VersionID?: string;
    Entity?: MJArtifactVersionEntity;
    ErrorMessage?: string;
  }> {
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
    return { Success: true, VersionID: version.ID, Entity: version };
  }

  private async upsertPublishedRendition(
    request: MediaStudioPublishRequest,
    rv: RunView,
    outputArtifactVersionId: string,
  ): Promise<{
    Success: boolean;
    RenditionID?: string;
    Entity?: MJArtifactRenditionEntity;
    CreatedNew?: boolean;
    PriorSnapshot?: PriorRenditionSnapshot;
    ErrorMessage?: string;
  }> {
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
    let persistedAnyRestricted = false;

    if (!existingId && request.SourceArtifactVersionID) {
      const checkRes = await rv.RunView<ExistingRenditionRow>(
        {
          EntityName: 'MJ: Artifact Renditions',
          ExtraFilter: [
            `SourceArtifactVersionID='${EscapeSQLString(request.SourceArtifactVersionID)}'`,
            `RecipeKey='${EscapeSQLString(meta.RecipeKey)}'`,
            `(InputDigest='${EscapeSQLString(inputDigest)}' OR FileID='${EscapeSQLString(meta.SourceFileID ?? '')}')`,
          ].join(' AND '),
          Fields: ['ID', 'RecipeKey', 'InputDigest', 'FileID', 'ContainsRestrictedData'],
          ResultType: 'simple',
        },
        request.CurrentUser,
      );
      if (!checkRes.Success) {
        return {
          Success: false,
          ErrorMessage:
            checkRes.ErrorMessage || 'Failed to query existing MJ: Artifact Renditions.',
        };
      }
      const rows = Array.isArray(checkRes.Results) ? checkRes.Results : [];
      persistedAnyRestricted = rows.some((r) => Boolean(r?.ContainsRestrictedData));
      const exactDigestRow = rows.find((r) => r.InputDigest === inputDigest);
      existingId = exactDigestRow?.ID ?? rows[0]?.ID ?? null;
    }

    const rendition = await request.Provider.GetEntityObject<MJArtifactRenditionEntity>(
      'MJ: Artifact Renditions',
      request.CurrentUser,
    );

    let loadedExisting = false;
    if (existingId) {
      loadedExisting = await rendition.Load(existingId);
      if (!loadedExisting) {
        const detail = rendition.LatestResult?.CompleteMessage?.trim();
        return {
          Success: false,
          ErrorMessage: detail
            ? `Failed to load existing rendition '${existingId}' to verify restricted-data governance: ${detail}`
            : `Failed to load existing rendition '${existingId}' to verify restricted-data governance.`,
        };
      }
    }

    const priorSnapshot: PriorRenditionSnapshot | undefined = loadedExisting
      ? {
          FileID: rendition.FileID,
          OutputArtifactVersionID: rendition.OutputArtifactVersionID,
          Status: rendition.Status,
          ContainsRestrictedData: Boolean(rendition.ContainsRestrictedData),
          DataPolicyJSON: rendition.DataPolicyJSON ?? null,
          EvidenceJSON: rendition.EvidenceJSON ?? null,
          CompletedAt: rendition.CompletedAt ?? null,
        }
      : undefined;

    if (!loadedExisting) {
      rendition.NewRecord();
      rendition.SourceArtifactVersionID = request.SourceArtifactVersionID;
      rendition.RecipeKey = meta.RecipeKey;
      rendition.InputDigest = inputDigest;
      rendition.RequestedByUserID = request.CurrentUser.ID;
      rendition.MediaKind = meta.TargetKind;
      rendition.Format = meta.Format;
    }

    // Never downgrade an already-flagged ContainsRestrictedData rendition back to false.
    const existingRestricted = loadedExisting ? Boolean(rendition.ContainsRestrictedData) : false;
    const effectiveContainsRestrictedData =
      existingRestricted || persistedAnyRestricted || Boolean(meta.ContainsRestrictedData);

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
    rendition.ContainsRestrictedData = effectiveContainsRestrictedData;
    rendition.DataPolicyJSON = BuildMergedRenditionDataPolicyJSON(
      loadedExisting ? rendition.DataPolicyJSON : null,
      meta.RestrictedFields,
      effectiveContainsRestrictedData,
      {
        HasUnmappedRestrictedSources: Boolean(meta.HasUnmappedRestrictedSources),
        PublisherUserID: request.CurrentUser.ID,
      },
    );
    rendition.EvidenceJSON = BuildMergedRenditionEvidenceJSON(
      loadedExisting ? rendition.EvidenceJSON : null,
      meta,
      effectiveContainsRestrictedData,
    );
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
      Entity: rendition,
      CreatedNew: !loadedExisting,
      PriorSnapshot: priorSnapshot,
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

  private async safeDeleteEntity(entity: { Delete?: () => Promise<boolean> }): Promise<void> {
    if (typeof entity.Delete !== 'function') {
      return;
    }
    try {
      await entity.Delete();
    } catch (err) {
      LogError(err);
    }
  }

  private async restoreRenditionSnapshot(
    rendition: MJArtifactRenditionEntity,
    prior: PriorRenditionSnapshot,
  ): Promise<void> {
    try {
      rendition.FileID = prior.FileID;
      rendition.OutputArtifactVersionID = prior.OutputArtifactVersionID;
      rendition.Status = prior.Status;
      rendition.ContainsRestrictedData = prior.ContainsRestrictedData;
      rendition.DataPolicyJSON = prior.DataPolicyJSON;
      rendition.EvidenceJSON = prior.EvidenceJSON;
      rendition.CompletedAt = prior.CompletedAt;
      await rendition.Save();
    } catch (err) {
      LogError(err);
    }
  }
}
