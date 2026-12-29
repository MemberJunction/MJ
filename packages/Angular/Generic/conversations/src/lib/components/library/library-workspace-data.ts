import type { RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import type {
  MJArtifactEntity,
  MJArtifactPermissionEntity,
  MJArtifactVersionEntity,
  MJCollectionArtifactEntity,
  MJCollectionEntity,
  MJCollectionPermissionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDSet } from '@memberjunction/global';

/** The first page and Load More must advance by the same number of rows. */
export const DEFAULT_LIBRARY_PAGE_SIZE = 200;

/** Keep discovery and inherited grants aligned with ArtifactPermissionEngine's ancestry limit. */
export const MAX_COLLECTION_ANCESTRY_DEPTH = 16;

export interface VersionSummaryRow {
  ID: string;
  ArtifactID: string;
  VersionNumber: number;
  Name: string | null;
  Description: string | null;
  ContentMode: MJArtifactVersionEntity['ContentMode'];
  MimeType: string | null;
  FileName: string | null;
  Configuration?: string | null;
  __mj_UpdatedAt: Date | string;
}

export interface CollectionArtifactLinkRow {
  ID: string;
  ArtifactID?: MJCollectionArtifactEntity['ArtifactID'];
  CollectionID: string;
  ArtifactVersionID: string;
  Sequence: number | null;
}

export type ArtifactPermissionSummaryRow = Pick<
  MJArtifactPermissionEntity,
  | 'ID'
  | 'ArtifactID'
  | 'UserID'
  | 'User'
  | 'SharedByUserID'
  | 'SharedByUser'
  | 'CanRead'
  | 'CanEdit'
  | 'CanShare'
  | 'CanDelete'
  | '__mj_CreatedAt'
>;

export interface EnvironmentScopedArtifactIdRow {
  ID: string;
  EnvironmentID?: string | null;
  UserID?: string | null;
}

export interface ScopedWorkspaceRecords {
  Artifacts: MJArtifactEntity[];
  Versions: VersionSummaryRow[];
  Collections: MJCollectionEntity[];
  CollectionLinks: CollectionArtifactLinkRow[];
  ArtifactPerms: ArtifactPermissionSummaryRow[];
  CollectionPerms: MJCollectionPermissionEntity[];
}

export interface InitialScopedWorkspaceLoadResult {
  OwnedArtifactOffset: number;
  DirectSharedArtifactOffset: number;
  AllDirectSharedArtIds: string[];
  TotalArtifactCount: number;
  Scoped: ScopedWorkspaceRecords;
  OwnedTotal: number;
  OwnedArtNormIds: Set<string>;
  CheckedDirectSharedNormIds: Set<string>;
  RemainingPermOffsets: number[];
}

export const VERSION_SUMMARY_FIELDS: string[] = [
  'ID',
  'ArtifactID',
  'VersionNumber',
  'Name',
  'Description',
  'ContentMode',
  'MimeType',
  'FileName',
  'Configuration',
  '__mj_UpdatedAt',
];

export const ARTIFACT_PERMISSION_SUMMARY_FIELDS: string[] = [
  'ID',
  'ArtifactID',
  'UserID',
  'User',
  'SharedByUserID',
  'SharedByUser',
  'CanRead',
  'CanEdit',
  'CanShare',
  'CanDelete',
  '__mj_CreatedAt',
];

export function AssertRunViewsSucceeded(
  results: ReadonlyArray<{ Success?: boolean; ErrorMessage?: string } | undefined>,
): void {
  for (const res of results) {
    if (!res || res.Success === false) {
      const msg = res?.ErrorMessage || 'Failed to load Library items.';
      throw new Error(msg);
    }
  }
}

/**
 * Loads the first page of user-accessible `MJ: Artifacts`, `MJ: Artifact Versions` (excluding heavy
 * `Content`), `MJ: Collections`, `MJ: Collection Artifacts`, and Page 0 of `MJ: Artifact Permissions`
 * via server-side scoped `rv.RunViews` batches — unblocking first render immediately before streaming
 * any remaining permission pages (`page >= 1`).
 */
export async function LoadLibraryFirstPage(
  rv: RunView,
  user: UserInfo,
  environmentId: string,
  requestedPageSize: number,
  signal?: AbortSignal,
): Promise<InitialScopedWorkspaceLoadResult> {
  signal?.throwIfAborted();
  const safeEnvId = EscapeSQLString(environmentId);
  const safeUserId = EscapeSQLString(user.ID);
  const targetEnvNorm = NormalizeUUID(environmentId);
  const currentUserNorm = NormalizeUUID(user.ID);
  const envFilter = `EnvironmentID='${safeEnvId}'`;
  const visibleFilter = `(Visibility IS NULL OR Visibility <> 'System Only')`;
  const pageSize = requestedPageSize > 0 ? requestedPageSize : DEFAULT_LIBRARY_PAGE_SIZE;

  // Batch 1: First page of owned artifacts, Page 0 of lightweight artifact permission rows,
  // owned collections, and user collection grants
  const batch1Results = await rv.RunViews(
    [
      {
        EntityName: 'MJ: Artifacts',
        ExtraFilter: `${envFilter} AND ${visibleFilter} AND UserID='${safeUserId}'`,
        OrderBy: '__mj_UpdatedAt DESC, ID DESC',
        StartRow: 0,
        MaxRows: pageSize,
        ResultType: 'entity_object',
      },
      {
        EntityName: 'MJ: Artifact Permissions',
        ExtraFilter: `UserID='${safeUserId}' AND CanRead=1`,
        Fields: ARTIFACT_PERMISSION_SUMMARY_FIELDS,
        OrderBy: '__mj_CreatedAt DESC, ID DESC',
        StartRow: 0,
        MaxRows: pageSize,
        ResultType: 'simple',
      },
      {
        EntityName: 'MJ: Collections',
        ExtraFilter: `${envFilter} AND OwnerID='${safeUserId}'`,
        OrderBy: 'Name ASC',
        IgnoreMaxRows: true,
        ResultType: 'entity_object',
      },
      {
        EntityName: 'MJ: Collection Permissions',
        ExtraFilter: `UserID='${safeUserId}' AND CanRead=1`,
        IgnoreMaxRows: true,
        ResultType: 'entity_object',
      },
    ],
    user,
  );
  signal?.throwIfAborted();
  AssertRunViewsSucceeded(batch1Results);
  const [ownedArtRes, artPermRes, ownedColRes, colPermRes] = batch1Results;

  const ownedArtifacts = ((ownedArtRes?.Results ?? []) as MJArtifactEntity[]).filter(
    (a) => !a.EnvironmentID || NormalizeUUID(a.EnvironmentID) === targetEnvNorm,
  );
  const firstPagePerms = (artPermRes?.Results ?? []) as ArtifactPermissionSummaryRow[];
  const artifactPerms: ArtifactPermissionSummaryRow[] = [...firstPagePerms];
  const totalPermRows =
    typeof artPermRes?.TotalRowCount === 'number' ? artPermRes.TotalRowCount : firstPagePerms.length;
  const remainingPermOffsets: number[] = [];
  if (firstPagePerms.length > 0 && totalPermRows > firstPagePerms.length) {
    for (let startRow = firstPagePerms.length; startRow < totalPermRows; startRow += pageSize) {
      remainingPermOffsets.push(startRow);
    }
  }

  const ownedCollections = ((ownedColRes?.Results ?? []) as MJCollectionEntity[]).filter(
    (c) => !c.EnvironmentID || NormalizeUUID(c.EnvironmentID) === targetEnvNorm,
  );
  const collectionPerms = (colPermRes?.Results ?? []) as MJCollectionPermissionEntity[];

  const ownedArtNormIds = new Set(ownedArtifacts.map((a) => NormalizeUUID(a.ID)));
  const ownedColNormIds = new Set(ownedCollections.map((c) => NormalizeUUID(c.ID)));

  const candidateDirectSharedArtIds = UniqueIds(
    artifactPerms
      .filter((ap) => ap.CanRead && !ownedArtNormIds.has(NormalizeUUID(ap.ArtifactID)))
      .map((ap) => ap.ArtifactID),
  );
  const checkedDirectSharedNormIds = new Set(
    candidateDirectSharedArtIds.map((id) => NormalizeUUID(id)),
  );
  const firstPageDirectSharedArtIds = candidateDirectSharedArtIds.slice(0, pageSize);
  const remainingCandidateDirectSharedIds = candidateDirectSharedArtIds.slice(pageSize);

  const sharedColIds = UniqueIds(
    collectionPerms
      .filter((cp) => cp.CanRead && !ownedColNormIds.has(NormalizeUUID(cp.CollectionID)))
      .map((cp) => cp.CollectionID),
  );
  const accessibleColIds = UniqueIds([
    ...ownedCollections.map((c) => c.ID),
    ...sharedColIds,
  ]);

  // Batch 2: Shared collections, collection-artifact links, Page 0 of directly shared artifacts,
  // and lightweight environment-scoped ID verification for any excess Page 0 direct share candidates
  const batch2Queries: RunViewParams[] = [];
  const sharedColIndices: number[] = [];
  const colLinksIndices: number[] = [];
  const directSharedArtIndices: number[] = [];
  const remainingDirectSharedEnvCheckIndices: number[] = [];
  const immediateVersionIndices: number[] = [];

  for (const chunk of ChunkIds(sharedColIds)) {
    sharedColIndices.push(batch2Queries.length);
    batch2Queries.push({
      EntityName: 'MJ: Collections',
      ExtraFilter: `${envFilter} AND ID IN (${SqlUuidInList(chunk)})`,
      OrderBy: 'Name ASC',
      IgnoreMaxRows: true,
      ResultType: 'entity_object',
    });
  }

  for (const chunk of ChunkIds(accessibleColIds)) {
    colLinksIndices.push(batch2Queries.length);
    batch2Queries.push({
      EntityName: 'MJ: Collection Artifacts',
      ExtraFilter: `CollectionID IN (${SqlUuidInList(chunk)})`,
      Fields: ['ID', 'CollectionID', 'ArtifactID', 'ArtifactVersionID', 'Sequence'],
      IgnoreMaxRows: true,
      ResultType: 'simple',
    });
  }

  for (const chunk of ChunkIds(firstPageDirectSharedArtIds)) {
    directSharedArtIndices.push(batch2Queries.length);
    batch2Queries.push({
      EntityName: 'MJ: Artifacts',
      ExtraFilter: `${envFilter} AND ${visibleFilter} AND UserID <> '${safeUserId}' AND ID IN (${SqlUuidInList(chunk)})`,
      OrderBy: '__mj_UpdatedAt DESC, ID DESC',
      StartRow: 0,
      MaxRows: chunk.length,
      ResultType: 'entity_object',
    });
  }

  for (const chunk of ChunkIds(remainingCandidateDirectSharedIds)) {
    remainingDirectSharedEnvCheckIndices.push(batch2Queries.length);
    batch2Queries.push({
      EntityName: 'MJ: Artifacts',
      ExtraFilter: `${envFilter} AND ${visibleFilter} AND UserID <> '${safeUserId}' AND ID IN (${SqlUuidInList(chunk)})`,
      Fields: ['ID', 'EnvironmentID', 'UserID'],
      OrderBy: '__mj_UpdatedAt DESC',
      IgnoreMaxRows: true,
      SkipTotalRowCount: true,
      ResultType: 'simple',
    });
  }

  // Only owned headers are verified so far. A direct grant can target another environment.
  for (const verQuery of BuildScopedArtifactVersionQueries(ownedArtifacts.map(a => a.ID))) {
    immediateVersionIndices.push(batch2Queries.length);
    batch2Queries.push(verQuery);
  }

  const batch2Results = batch2Queries.length > 0 ? await rv.RunViews(batch2Queries, user) : [];
  signal?.throwIfAborted();
  AssertRunViewsSucceeded(batch2Results);

  const sharedCollections: MJCollectionEntity[] = [];
  for (const idx of sharedColIndices) {
    if (batch2Results[idx]?.Results) {
      for (const col of batch2Results[idx].Results as MJCollectionEntity[]) {
        if (!col.EnvironmentID || NormalizeUUID(col.EnvironmentID) === targetEnvNorm) {
          sharedCollections.push(col);
        }
      }
    }
  }
  const rawCollectionLinks: CollectionArtifactLinkRow[] = [];
  for (const idx of colLinksIndices) {
    if (batch2Results[idx]?.Results) {
      rawCollectionLinks.push(...(batch2Results[idx].Results as CollectionArtifactLinkRow[]));
    }
  }
  const directSharedArtifacts: MJArtifactEntity[] = [];
  for (const idx of directSharedArtIndices) {
    if (batch2Results[idx]?.Results) {
      for (const art of batch2Results[idx].Results as MJArtifactEntity[]) {
        const inTargetEnv = !art.EnvironmentID || NormalizeUUID(art.EnvironmentID) === targetEnvNorm;
        const notOwnedByCurrent = !art.UserID || NormalizeUUID(art.UserID) !== currentUserNorm;
        if (inTargetEnv && notOwnedByCurrent) {
          directSharedArtifacts.push(art);
        }
      }
    }
  }
  const remainingEnvDirectSharedRows: EnvironmentScopedArtifactIdRow[] = [];
  for (const idx of remainingDirectSharedEnvCheckIndices) {
    if (batch2Results[idx]?.Results) {
      for (const row of batch2Results[idx].Results as EnvironmentScopedArtifactIdRow[]) {
        const inTargetEnv = !row.EnvironmentID || NormalizeUUID(row.EnvironmentID) === targetEnvNorm;
        const notOwnedByCurrent = !row.UserID || NormalizeUUID(row.UserID) !== currentUserNorm;
        if (row.ID && inTargetEnv && notOwnedByCurrent) {
          remainingEnvDirectSharedRows.push(row);
        }
      }
    }
  }

  const allCollections = DedupeEntitiesById([...ownedCollections, ...sharedCollections]);
  const combinedCollectionLinks = [...rawCollectionLinks];

  // Walk descendant child collections whose ParentID belongs to an accessible ancestor collection
  if (accessibleColIds.length > 0) {
    const seenDescendantColNorms = new Set(allCollections.map((c) => NormalizeUUID(c.ID)));
    let frontier = UniqueIds(allCollections.map((c) => c.ID));
    const newlyDiscoveredColIds: string[] = [];
    for (let depth = 0; depth < MAX_COLLECTION_ANCESTRY_DEPTH && frontier.length > 0; depth++) {
      const childQueries: RunViewParams[] = [];
      for (const chunk of ChunkIds(frontier)) {
        childQueries.push({
          EntityName: 'MJ: Collections',
          ExtraFilter: `${envFilter} AND ParentID IN (${SqlUuidInList(chunk)})`,
          OrderBy: 'Name ASC',
          IgnoreMaxRows: true,
          ResultType: 'entity_object',
        });
      }
      const childResults = childQueries.length > 0 ? await rv.RunViews(childQueries, user) : [];
      signal?.throwIfAborted();
      AssertRunViewsSucceeded(childResults);
      const nextFrontier: string[] = [];
      for (const res of childResults) {
        if (!res?.Success || !res.Results) continue;
        for (const col of res.Results as MJCollectionEntity[]) {
          if (!col.EnvironmentID || NormalizeUUID(col.EnvironmentID) === targetEnvNorm) {
            const norm = NormalizeUUID(col.ID);
            if (!seenDescendantColNorms.has(norm)) {
              seenDescendantColNorms.add(norm);
              allCollections.push(col);
              newlyDiscoveredColIds.push(col.ID);
              nextFrontier.push(col.ID);
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    if (newlyDiscoveredColIds.length > 0) {
      const extraLinkQueries: RunViewParams[] = [];
      for (const chunk of ChunkIds(newlyDiscoveredColIds)) {
        extraLinkQueries.push({
          EntityName: 'MJ: Collection Artifacts',
          ExtraFilter: `CollectionID IN (${SqlUuidInList(chunk)})`,
          Fields: ['ID', 'CollectionID', 'ArtifactID', 'ArtifactVersionID', 'Sequence'],
          IgnoreMaxRows: true,
          ResultType: 'simple',
        });
      }
      const extraLinkResults = await rv.RunViews(extraLinkQueries, user);
      signal?.throwIfAborted();
      AssertRunViewsSucceeded(extraLinkResults);
      for (const res of extraLinkResults) {
        if (res?.Success && res.Results) {
          combinedCollectionLinks.push(...(res.Results as CollectionArtifactLinkRow[]));
        }
      }
    }
  }

  const envColNormIds = new Set(allCollections.map((c) => NormalizeUUID(c.ID)));
  const collectionLinks = combinedCollectionLinks.filter((l) => envColNormIds.has(NormalizeUUID(l.CollectionID)));
  const knownIds = new UUIDSet([...ownedArtifacts, ...directSharedArtifacts].map(a => a.ID));
  const collectionOnlyIds = (await linkedArtifactIds(rv, user, collectionLinks))
    .filter(id => !knownIds.Has(id));
  signal?.throwIfAborted();
  const collectionOnlyArtifacts: MJArtifactEntity[] = [];
  if (collectionOnlyIds.length) {
    const queries = ChunkIds(collectionOnlyIds).map((chunk): RunViewParams => ({
      EntityName: 'MJ: Artifacts',
      ExtraFilter: `${envFilter} AND ${visibleFilter} AND ID IN (${SqlUuidInList(chunk)})`,
      OrderBy: '__mj_UpdatedAt DESC',
      IgnoreMaxRows: true,
      ResultType: 'entity_object',
    }));
    const results = await rv.RunViews(queries, user);
    signal?.throwIfAborted();
    AssertRunViewsSucceeded(results);
    for (const result of results) {
      for (const art of (result.Results ?? []) as MJArtifactEntity[]) {
        if (!art.EnvironmentID || NormalizeUUID(art.EnvironmentID) === targetEnvNorm) {
          collectionOnlyArtifacts.push(art);
        }
      }
    }
  }

  const allArtifacts = DedupeEntitiesById([...ownedArtifacts, ...directSharedArtifacts, ...collectionOnlyArtifacts]);
  const summaries: VersionSummaryRow[] = [];
  for (const idx of immediateVersionIndices) {
    summaries.push(...((batch2Results[idx]?.Results ?? []) as VersionSummaryRow[]));
  }
  // Check the environment and visibility on the parent before fetching shared version configuration.
  const sharedIds = allArtifacts.filter(a => !ownedArtNormIds.has(NormalizeUUID(a.ID))).map(a => a.ID);
  if (sharedIds.length) {
    const results = await rv.RunViews(BuildScopedArtifactVersionQueries(sharedIds), user);
    signal?.throwIfAborted();
    AssertRunViewsSucceeded(results);
    for (const result of results) {
      summaries.push(...((result.Results ?? []) as VersionSummaryRow[]));
    }
  }
  const visibleIds = new UUIDSet(allArtifacts.map(a => a.ID));
  const allVersions = DedupeEntitiesById(summaries.filter(v => visibleIds.Has(v.ArtifactID)));

  // Sort artifacts newest first across owned + shared
  allArtifacts.sort((a, b) => {
    const aTime = a.__mj_UpdatedAt ? new Date(a.__mj_UpdatedAt).getTime() : 0;
    const bTime = b.__mj_UpdatedAt ? new Date(b.__mj_UpdatedAt).getTime() : 0;
    return bTime - aTime;
  });

  const loadedArtNormSet = new Set(allArtifacts.map((a) => NormalizeUUID(a.ID)));
  const loadedDirectSharedIds = UniqueIds(directSharedArtifacts.map((a) => a.ID));
  const unpagedEnvDirectSharedIds = UniqueIds(
    remainingEnvDirectSharedRows.map((r) => r.ID),
  ).filter((id) => !loadedArtNormSet.has(NormalizeUUID(id)));

  const ownedTotal =
    typeof ownedArtRes?.TotalRowCount === 'number' && ownedArtRes.TotalRowCount >= ownedArtifacts.length
      ? ownedArtRes.TotalRowCount
      : ownedArtifacts.length;
  const loadedSharedDelta = Math.max(0, allArtifacts.length - ownedArtifacts.length);
  const unpagedDirectSharedCount = unpagedEnvDirectSharedIds.length;
  return {
    OwnedArtifactOffset: ownedArtifacts.length,
    DirectSharedArtifactOffset: loadedDirectSharedIds.length,
    AllDirectSharedArtIds: [...loadedDirectSharedIds, ...unpagedEnvDirectSharedIds],
    TotalArtifactCount: Math.max(allArtifacts.length, ownedTotal + loadedSharedDelta + unpagedDirectSharedCount),
    Scoped: {
      Artifacts: allArtifacts,
      Versions: allVersions,
      Collections: allCollections,
      CollectionLinks: collectionLinks,
      ArtifactPerms: artifactPerms,
      CollectionPerms: collectionPerms,
    },
    OwnedTotal: ownedTotal,
    OwnedArtNormIds: ownedArtNormIds,
    CheckedDirectSharedNormIds: checkedDirectSharedNormIds,
    RemainingPermOffsets: remainingPermOffsets,
  };
}

/** Current links carry the parent artifact ID. Older or incomplete links need only a key lookup. */
async function linkedArtifactIds(
  rv: RunView, user: UserInfo, links: CollectionArtifactLinkRow[],
): Promise<string[]> {
  const ids = UniqueIds(links.map(link => link.ArtifactID));
  const missing = UniqueIds(links.filter(link => !link.ArtifactID).map(link => link.ArtifactVersionID));
  if (!missing.length) return ids;

  const queries = ChunkIds(missing).map((chunk): RunViewParams => ({
    EntityName: 'MJ: Artifact Versions',
    ExtraFilter: `ID IN (${SqlUuidInList(chunk)})`,
    Fields: ['ID', 'ArtifactID'],
    IgnoreMaxRows: true,
    ResultType: 'simple',
  }));
  const results = await rv.RunViews(queries, user);
  AssertRunViewsSucceeded(results);
  for (const result of results) {
    for (const version of (result.Results ?? []) as Pick<VersionSummaryRow, 'ArtifactID'>[]) {
      ids.push(version.ArtifactID);
    }
  }
  return UniqueIds(ids);
}

/**
 * Builds portable per-chunk version summary queries ordered newest-first per artifact so callers
 * group and pick the latest version across any database provider without vendor-specific SQL.
 */
export function BuildScopedArtifactVersionQueries(artifactIds: ReadonlyArray<string>): RunViewParams[] {
  const queries: RunViewParams[] = [];
  for (const chunk of ChunkIds(artifactIds)) {
    const inList = SqlUuidInList(chunk);
    queries.push({
      EntityName: 'MJ: Artifact Versions',
      ExtraFilter: `ArtifactID IN (${inList})`,
      Fields: VERSION_SUMMARY_FIELDS,
      OrderBy: 'ArtifactID ASC, VersionNumber DESC',
      IgnoreMaxRows: true,
      ResultType: 'simple',
    });
  }
  return queries;
}

/** Leave room for scope predicates in each provider's IN-list and query size limits. */
export function ChunkIds(ids: ReadonlyArray<string>, chunkSize = 400): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    chunks.push(ids.slice(i, i + chunkSize));
  }
  return chunks;
}

export function UniqueIds(ids: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const norm = NormalizeUUID(trimmed);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(trimmed);
    }
  }
  return out;
}

export function DedupeEntitiesById<T extends { ID: string }>(rows: ReadonlyArray<T>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    if (!row?.ID) continue;
    const norm = NormalizeUUID(row.ID);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(row);
    }
  }
  return out;
}

export function SqlUuidInList(ids: ReadonlyArray<string>): string {
  return ids.map((id) => `'${EscapeSQLString(id)}'`).join(',');
}
