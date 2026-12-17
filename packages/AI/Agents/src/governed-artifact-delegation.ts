import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  ArtifactPermissionEngine,
  LinkArtifactToRecord,
  type MJArtifactEntity,
  type MJArtifactVersionEntity,
  type MJCollectionArtifactEntity,
} from '@memberjunction/core-entities';
import type { ArtifactToolArgs, ArtifactToolResult } from '@memberjunction/ai-core-plus';
import type { ArtifactMutationOperation } from './GovernedArtifactService';

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CreateGovernedArtifactParams {
  provider: IMetadataProvider;
  contextUser: UserInfo;
  title: string;
  artifactType: string;
  description?: string;
  content?: string | ArtifactToolArgs;
  sheetNames?: string[];
  initialOperations?: ArtifactMutationOperation[];
  collectionId?: string;
  environmentId?: string;
  /** Optional host entity name whose record governs this artifact's permissions (`DelegateEntityID`). */
  delegateEntityName?: string;
  /** Optional host record primary key paired with `delegateEntityName` (`DelegateRecordID`). */
  delegateRecordId?: string;
  /** When true (requires `delegateEntityName` + `delegateRecordId`), also links the artifact in `MJ: Record Artifacts`. */
  linkToRecord?: boolean;
  /** Optional `MJ: Record Artifacts.Role` when `linkToRecord` is true (defaults to `'General'`). */
  linkRole?: string;
  agentRunId?: string;
  agentName?: string;
  additionalConfig?: ArtifactToolArgs;
  comments?: string;
}

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CreateGovernedArtifactOutcome {
  success: boolean;
  artifactId?: string;
  versionId?: string;
  versionNumber?: number;
  recordArtifactId?: string;
  name?: string;
  typeName?: string;
  driverClass?: string;
  toolLibraryClass?: string;
  mimeType?: string;
  contentMode?: 'File' | 'Text';
  content?: string;
  configuration?: string;
  results?: Array<{ tool: string; data: ArtifactToolResult['data'] }>;
  errorMessage?: string;
}

export type ResolvedCreateDelegation =
  | {
      Allowed: true;
      DelegateEntityID: string | null;
      DelegateRecordID: string | null;
      LinkToRecord: boolean;
    }
  | {
      Allowed: false;
      ErrorMessage: string;
    };

/**
 * Validates optional delegate parameters and enforces fail-closed `CanEdit` (registered
 * `IArtifactPermissionDelegate` or `MJ: Artifacts` parent-artifact delegation for non-System
 * callers, matching `MJArtifactEntityServer.Save`, plus `MJ: Record Artifacts` Create permission
 * when `linkToRecord` is true) BEFORE any artifact row is persisted.
 */
export async function ResolveCreateArtifactDelegation(
  params: Pick<
    CreateGovernedArtifactParams,
    'provider' | 'contextUser' | 'delegateEntityName' | 'delegateRecordId' | 'linkToRecord'
  >,
): Promise<ResolvedCreateDelegation> {
  const delegateEntityName = (params.delegateEntityName ?? '').trim();
  const delegateRecordId = (params.delegateRecordId ?? '').trim();
  const linkToRecord = params.linkToRecord === true;

  if ((delegateEntityName && !delegateRecordId) || (!delegateEntityName && delegateRecordId)) {
    return {
      Allowed: false,
      ErrorMessage: 'Both delegateEntityName and delegateRecordId must be provided together.',
    };
  }
  if (linkToRecord && (!delegateEntityName || !delegateRecordId)) {
    return {
      Allowed: false,
      ErrorMessage: 'linkToRecord requires both delegateEntityName and delegateRecordId.',
    };
  }
  if (!delegateEntityName || !delegateRecordId) {
    return { Allowed: true, DelegateEntityID: null, DelegateRecordID: null, LinkToRecord: false };
  }

  const delegateEntity = params.provider.EntityByName(delegateEntityName);
  if (!delegateEntity) {
    return {
      Allowed: false,
      ErrorMessage: `Delegate entity '${delegateEntityName}' was not found in metadata.`,
    };
  }
  const delegatePerms = await ArtifactPermissionEngine.Instance.ResolveDelegatedRecordPermissions(
    params.provider,
    delegateEntity.ID,
    delegateRecordId,
    params.contextUser,
    { RequireRegisteredDelegate: true },
  );
  if (!delegatePerms.CanEdit) {
    const fallbackMessage = `Permission denied: user lacks update access to ${delegateEntityName} record '${delegateRecordId}'.`;
    return {
      Allowed: false,
      ErrorMessage: delegatePerms.CanRead ? fallbackMessage : delegatePerms.Reason || fallbackMessage,
    };
  }
  if (linkToRecord) {
    const recordArtifactsEntity = params.provider.EntityByName('MJ: Record Artifacts');
    if (!recordArtifactsEntity) {
      return {
        Allowed: false,
        ErrorMessage: "Entity 'MJ: Record Artifacts' was not found in metadata.",
      };
    }
    if (!recordArtifactsEntity.GetUserPermisions(params.contextUser).CanCreate) {
      return {
        Allowed: false,
        ErrorMessage: "Permission denied: user lacks Create access to 'MJ: Record Artifacts'.",
      };
    }
  }
  return {
    Allowed: true,
    DelegateEntityID: delegateEntity.ID,
    DelegateRecordID: delegateRecordId,
    LinkToRecord: linkToRecord,
  };
}

/**
 * Links a newly created delegated artifact to its host record in `MJ: Record Artifacts` under
 * explicit `contextUser`, rolling back collection link, version 1, and artifact on failure.
 */
export async function LinkCreatedArtifactToDelegateRecord(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  delegation: { DelegateEntityID: string; DelegateRecordID: string; LinkRole?: string },
  artifactEntity: MJArtifactEntity,
  versionEntity: MJArtifactVersionEntity,
  collectionLink: MJCollectionArtifactEntity | null,
): Promise<{ Success: true; RecordArtifactID?: string } | { Success: false; ErrorMessage: string }> {
  const recordLink = await LinkArtifactToRecord(
    {
      HostEntityID: delegation.DelegateEntityID,
      HostRecordID: delegation.DelegateRecordID,
      ArtifactID: artifactEntity.ID,
      Role: delegation.LinkRole,
    },
    contextUser,
    provider,
  );
  if (!recordLink.Success) {
    if (collectionLink) {
      if (!(await collectionLink.Delete())) {
        LogError(
          `GovernedArtifactService: rollback failed deleting MJ: Collection Artifacts '${collectionLink.ID}': ${collectionLink.LatestResult?.CompleteMessage || 'unknown error'}`,
        );
      }
    }
    if (!(await versionEntity.Delete())) {
      LogError(
        `GovernedArtifactService: rollback failed deleting MJ: Artifact Versions '${versionEntity.ID}': ${versionEntity.LatestResult?.CompleteMessage || 'unknown error'}`,
      );
    }
    if (!(await artifactEntity.Delete())) {
      LogError(
        `GovernedArtifactService: rollback failed deleting MJ: Artifacts '${artifactEntity.ID}': ${artifactEntity.LatestResult?.CompleteMessage || 'unknown error'}`,
      );
    }
    return {
      Success: false,
      ErrorMessage: recordLink.ErrorMessage || 'Failed to link artifact to host record.',
    };
  }
  return { Success: true, RecordArtifactID: recordLink.RecordArtifactID };
}
