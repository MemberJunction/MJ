import { createHash } from 'node:crypto';
import { RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME, EvaluatePersonalGraphAgentBinding, InboxRejectionApplies, IsPersonalGraphOwner,
  IsPersonalUserGraph, IsPrivatePersonalEntityName, NeutralGraphNodeLabel, SearchEngineBase,
  type GraphContributorSourceRef, type MJArtifactEntity, type MJArtifactVersionEntity, type MJFileStorageAccountEntity, type MJFileEntity, type MJGraphConceptEntity, type MJGraphEdgeEntity,
  type MJGraphEntity, type MJGraphTypeEntity, type MJInboxMessageEntity, type MJInboxThreadEntity, type RelatedContextCandidate, type RelatedContextTargetKind,
} from '@memberjunction/core-entities';
import { UserScopedGraphService } from '@memberjunction/core-entities-server';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
  AuthorizeStorageSearchResult, SearchEngine, type SearchParams, type SearchResult,
  type SearchResultItem, type SearchStorageObject,
} from '@memberjunction/search-engine';
import { CreatePrincipalContext, type InboxPrincipalContext } from './base-agent-extension.js';
import { DeterministicT0Resolver } from './base-entity-resolver.js';
import type { SemanticMentionRecall, SemanticPhrase, SemanticSpanConfiguration } from './semantic-span-types.js';

const CONCEPTS = 'MJ: Graph Concepts';
const THREADS = 'MJ: Inbox Threads';
const FILES = 'MJ: Files';
const ARTIFACTS = 'MJ: Artifacts';
const GRAPH_KEY_LENGTH = 400; // MJ: Graph Edges.TargetRecordID width. Never truncate a key.

/** IsSystem on the legacy principal is a constant. Verify the underlying authenticated identity too. */
export function IsSemanticPrincipal(principal: InboxPrincipalContext): boolean {
  const user = principal?.ContextUser;
  return !!user?.ID && user.IsActive === true && principal.IsSystem === false &&
    UUIDsEqual(user.ID, principal.UserID) && !WellKnownUserSource.Instance.IsSystemUser(user) &&
    !UUIDsEqual(UserCache.Instance.SYSTEM_USER_ID, user.ID);
}

async function readOne<T>(
  provider: IMetadataProvider, user: UserInfo, entity: string, filter: string, fields: (keyof T & string)[],
): Promise<T | null> {
  const result = await RunView.FromMetadataProvider(provider).RunView<T>({
    EntityName: entity, ExtraFilter: filter, Fields: fields, MaxRows: 1, ResultType: 'simple', BypassCache: true,
  }, user);
  if (!result.Success || !Array.isArray(result.Results)) throw new Error('Semantic target check unavailable.');
  return result.Results[0] ?? null;
}

function idFilter(id: string): string {
  return `ID = '${EscapeSQLString(id)}'`;
}

function locator(raw: string | null | undefined): SearchStorageObject | null {
  if (!raw) return null;
  const value: Record<string, string | null> = JSON.parse(raw);
  const account = value?.storageAccountId ?? value?.accountId;
  const object = value?.storageObjectId ?? value?.objectId;
  const path = value?.storagePath ?? value?.path;
  // A pointer carries object coordinates only. Never persist pre-signed URLs or query strings.
  const safe = (input: string | null | undefined): input is string =>
    typeof input === 'string' && !!input.trim() && !/[:][/][/]|[?#\u0000-\u001f]/u.test(input);
  if (!safe(account) || !IsValidUUID(account) || (object != null && !safe(object)) ||
      (path != null && !safe(path)) || !(object || path)) return null;
  return { StorageAccountID: account, StorageObjectID: object === path ? null : object || null, StoragePath: path || null };
}

interface LiveSemanticTarget extends RelatedContextCandidate {
  readonly StorageSizeBytes?: number;
  readonly StorageModified?: Date;
  readonly ConceptModified?: Date;
}

interface DocumentPreviewFields {
  Provider?: string;
  Modified?: string;
  Size?: number;
  ContentType?: string;
  Excerpt?: string;
  Location?: string;
}

// Fit a short paragraph in the hovercard. Never expose raw content, specifications or custom metadata.
const PREVIEW_TEXT_LIMIT = 320;
function bounded(value?: string | null): string | undefined {
  return value?.trim().slice(0, PREVIEW_TEXT_LIMIT) || undefined;
}

export async function DocumentPreviewMetadata(
  provider: IMetadataProvider, user: UserInfo, target: LiveSemanticTarget,
): Promise<DocumentPreviewFields> {
  let modified = target.StorageModified ?? target.ConceptModified;
  let excerpt = target.Snippet;
  let size = target.StorageSizeBytes;
  let contentType = target.StorageContentType;
  let location = target.StoragePath;
  let label: string | undefined;
  if (target.StorageAccountID) {
    const account = await readOne<MJFileStorageAccountEntity>(provider, user, 'MJ: File Storage Accounts',
      idFilter(target.StorageAccountID), ['Provider', 'Name']);
    label = bounded(account?.Provider) ?? bounded(account?.Name);
  } else if (target.EntityName === ARTIFACTS) {
    const artifact = await readOne<MJArtifactEntity>(provider, user, ARTIFACTS,
      idFilter(target.RecordID), ['Description', '__mj_UpdatedAt']);
    if (!artifact) throw new Error('Artifact unavailable.');
    const versions = await RunView.FromMetadataProvider(provider).RunView<MJArtifactVersionEntity>({
      EntityName: 'MJ: Artifact Versions', ResultType: 'simple', BypassCache: true, MaxRows: 1,
      Fields: ['Description', 'FileName', 'ContentSizeBytes', 'MimeType', '__mj_UpdatedAt'],
      ExtraFilter: `ArtifactID = '${EscapeSQLString(target.RecordID)}'`, OrderBy: 'VersionNumber DESC',
    }, user);
    const version = versions.Success ? versions.Results[0] : undefined;
    excerpt = version?.Description || artifact.Description || '';
    modified = version?.__mj_UpdatedAt ?? artifact.__mj_UpdatedAt;
    location = version?.FileName;
    size = version?.ContentSizeBytes ?? undefined;
    contentType = version?.MimeType;
  }
  const fields: DocumentPreviewFields = {};
  if (label) fields.Provider = label;
  if (modified && Number.isFinite(+new Date(modified))) fields.Modified = new Date(modified).toISOString();
  if (size != null && Number.isSafeInteger(size) && size >= 0) fields.Size = size;
  if (bounded(contentType)) fields.ContentType = bounded(contentType);
  if (bounded(location)) fields.Location = bounded(location);
  if (bounded(excerpt)) fields.Excerpt = bounded(excerpt);
  return fields;
}

async function authorizeConcept(
  provider: IMetadataProvider, user: UserInfo, candidate: RelatedContextCandidate,
): Promise<LiveSemanticTarget | null> {
  const concept = await readOne<MJGraphConceptEntity>(provider, user, CONCEPTS, idFilter(candidate.RecordID),
    ['ID', 'GraphID', 'Name', 'ConceptType', 'Status', 'EffectiveFrom', 'EffectiveTo', 'Specification', 'Description', '__mj_UpdatedAt']);
  const now = Date.now();
  if (!concept?.GraphID || !concept.Name || !concept.ConceptType || concept.Status !== 'Approved' ||
      concept.Name === NeutralGraphNodeLabel(CONCEPTS, concept.ID ?? candidate.RecordID) ||
      (concept.EffectiveFrom != null && !(+new Date(concept.EffectiveFrom) <= now)) ||
      (concept.EffectiveTo != null && !(+new Date(concept.EffectiveTo) > now))) return null;

  const graph = await readOne<MJGraphEntity>(provider, user, 'MJ: Graphs', idFilter(concept.GraphID),
    ['ID', 'GraphTypeID', 'ScopeEntityID', 'ScopeRecordID', 'Status']);
  if (!graph || graph.Status !== 'Active') return null;
  const personal = IsPersonalUserGraph(graph, provider);
  if (personal && !IsPersonalGraphOwner(graph, user, provider)) return null;
  const base = { ...candidate, GraphID: graph.ID, ConceptID: candidate.RecordID, SourceLane: 'Graph' as const };
  if (concept.ConceptType === EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME) {
    if (!personal) return null;
    const coords = locator(concept.Specification);
    const file = coords && await AuthorizeStorageSearchResult(provider, user, coords);
    return file ? {
      ...base, ...file, TargetKind: 'ExternalStorageFile', SourceLane: 'Storage', Snippet: '',
      EntityDisplayName: 'External document', EntityIcon: 'fa-solid fa-file',
    } : null;
  }

  const type = await readOne<MJGraphTypeEntity>(provider, user, 'MJ: Graph Types', idFilter(graph.GraphTypeID), ['IsCanon', 'Status']);
  if (type?.Status !== 'Active') return null;
  return {
    ...base, ConceptModified: concept.__mj_UpdatedAt, Title: concept.Name, Snippet: concept.Description ?? '',
    TargetKind: personal ? 'PersonalMemory' : type.IsCanon ? 'CanonConcept' : 'SharedGraphConcept',
  };
}

/** Fresh RLS, FLS, delegated artifact and graph-provenance hooks, then storage-specific gates.
 * Ignore cached display values, raw search snippets and client-supplied locations.
 */
export async function AuthorizeSemanticTarget(
  provider: IMetadataProvider, principal: InboxPrincipalContext, targetEntityID: string, targetRecordID: string,
  expectedKind?: RelatedContextTargetKind,
): Promise<LiveSemanticTarget | null> {
  try {
    if (!IsSemanticPrincipal(principal) || !targetRecordID?.trim() || targetRecordID.length > GRAPH_KEY_LENGTH) return null;
    const user = principal.ContextUser;
    const entity = provider.EntityByID(targetEntityID);
    if (!entity?.GetUserPermisions(user)?.CanRead || entity.Name === 'MJ: Inbox Entity Links') return null;
    const access = await new DeterministicT0Resolver().VerifyLiveRecordAccess(provider, principal, entity.ID, targetRecordID);
    if (!access.Allowed) return null;
    const name = entity.Name;
    const excerpt = access.Fields?.['Description'] ?? access.Fields?.['Summary'];
    const base: RelatedContextCandidate = {
      EntityName: name, EntityID: entity.ID, RecordID: targetRecordID,
      Title: access.ResolvedName || '', Snippet: typeof excerpt === 'string' ? excerpt : '',
      EntityDisplayName: entity.DisplayNameOrName, EntityIcon: entity.Icon,
      SourceLane: 'Entity', RawScore: 0,
      TargetKind: name === ARTIFACTS ? 'Artifact' : IsPrivatePersonalEntityName(name) ? 'OwnPrivateItem' : 'EntityRecord',
    };
    let live: LiveSemanticTarget | null = base;
    if (name === CONCEPTS) {
      live = await authorizeConcept(provider, user, base);
    } else if (name === 'MJ: Inbox Messages' || name === THREADS) {
      const message = name === THREADS ? null : await readOne<MJInboxMessageEntity>(provider, user, name,
        idFilter(targetRecordID), ['ThreadID', 'IsDraft', 'Subject']);
      if (name !== THREADS && (!message?.ThreadID || message.IsDraft !== false)) return null;
      const thread = await readOne<MJInboxThreadEntity>(provider, user, THREADS,
        idFilter(message?.ThreadID ?? targetRecordID), ['Subject', 'Status', 'Snippet']);
      if (!thread || thread.Status === 'Trash') return null;
      live = { ...base, TargetKind: 'OwnPrivateItem', Title: message?.Subject || thread.Subject, Snippet: thread.Snippet ?? '' };
    } else if (name === FILES) {
      const row = await readOne<MJFileEntity>(provider, user, FILES, idFilter(targetRecordID), ['Name', 'ProviderID', 'ProviderKey', 'Description']);
      const file = row?.Name && row.ProviderID && await AuthorizeStorageSearchResult(provider, user, row);
      live = file ? { ...base, ...file, Snippet: row?.Description ?? '', TargetKind: 'TrackedFile' } : null;
    }
    if (!live?.Title || (expectedKind && expectedKind !== live.TargetKind)) return null;
    return live;
  } catch {
    return null;
  }
}

/** Match every rejection for this target. Only semantic dismissals apply beyond the source thread. */
export async function IsSemanticTargetRejected(
  provider: IMetadataProvider, principal: InboxPrincipalContext, targetEntityID: string, targetRecordID: string,
  sourceThreadId: string,
): Promise<boolean> {
  try {
    if (!IsSemanticPrincipal(principal) || !targetEntityID || !targetRecordID) return true;
    const user = principal.ContextUser;
    const source = provider.EntityByName(THREADS);
    const users = provider.EntityByName('MJ: Users');
    if (!source || !users || !(await EvaluatePersonalGraphAgentBinding(provider, user, 'read')).Allowed) return true;
    // ResolveUserGraphForUser returns null for both failure and absence. Distinguish those
    // cases and cover old partitions too, so a disabled graph cannot revive a dismissal.
    const graphs = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEntity, 'ID'>>({
      EntityName: 'MJ: Graphs', ResultType: 'simple', BypassCache: true, Fields: ['ID'],
      ExtraFilter: `ScopeEntityID = '${EscapeSQLString(users.ID)}' AND LOWER(ScopeRecordID) = LOWER('${EscapeSQLString(user.ID)}')`,
    }, user);
    if (!graphs.Success || !Array.isArray(graphs.Results)) return true;
    if (!graphs.Results.length) return false;
    const graphIDs = graphs.Results.map(graph => `'${EscapeSQLString(graph.ID)}'`).join(',');
    const record = IsValidUUID(targetRecordID)
      ? `LOWER(TargetRecordID) = LOWER('${EscapeSQLString(targetRecordID)}')`
      : `TargetRecordID = '${EscapeSQLString(targetRecordID)}'`;
    const edges = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEdgeEntity, 'SourceRecordID' | 'Attributes'>>({
      EntityName: 'MJ: Graph Edges', ResultType: 'simple', BypassCache: true, Fields: ['SourceRecordID', 'Attributes'],
      ExtraFilter: `GraphID IN (${graphIDs}) AND Status = 'Rejected' AND SourceEntityID = '${EscapeSQLString(source.ID)}' AND ` +
        `TargetEntityID = '${EscapeSQLString(targetEntityID)}' AND ${record}`,
    }, user);
    return !edges.Success || !Array.isArray(edges.Results) || edges.Results.some(edge => InboxRejectionApplies(edge, sourceThreadId));
  } catch {
    return true;
  }
}

function pointerName(location: SearchStorageObject): string {
  const identity = location.StorageObjectID ?? location.StoragePath;
  if (!identity) throw new Error('Storage identity missing.');
  // Match GraphRelatedContextService's canonical name. For keys exceeding GraphConcept.Name
  // use a digest, retaining exact provider casing in Specification and checking it on reuse.
  const prefix = `ExternalDocument::${NormalizeUUID(location.StorageAccountID)}::`;
  const key = prefix + identity.trim().toLowerCase();
  return key.length <= 255 ? key : prefix + createHash('sha256').update(identity).digest('hex');
}

async function resolvePointer(
  provider: IMetadataProvider, user: UserInfo, location: SearchStorageObject, create: boolean,
): Promise<string | null> {
  const graphService = UserScopedGraphService.Instance;
  const graph = create
    ? (await graphService.EnsureUserGraphForUser(provider, user)).Graph
    : await graphService.ResolveUserGraphForUser(provider, user);
  if (!graph) return null;
  if (!IsPersonalGraphOwner(graph, user, provider)) throw new Error('Personal graph unavailable.');
  const name = pointerName(location);
  const existing = await readOne<MJGraphConceptEntity>(provider, user, CONCEPTS,
    `GraphID = '${EscapeSQLString(graph.ID)}' AND LOWER(Name) = LOWER('${EscapeSQLString(name)}')`,
    ['ID', 'ConceptType', 'Specification', 'Status']);
  if (existing) {
    const stored = locator(existing.Specification);
    if (existing.Status !== 'Approved' || existing.ConceptType !== EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME ||
        !stored || !UUIDsEqual(stored.StorageAccountID, location.StorageAccountID) ||
        (stored.StorageObjectID ?? stored.StoragePath) !== (location.StorageObjectID ?? location.StoragePath)) {
      throw new Error('External document identity conflict.');
    }
    return existing.ID;
  }
  if (!create || !(await EvaluatePersonalGraphAgentBinding(provider, user, 'write')).Allowed) return null;
  const result = await graphService.UpsertConcept(provider, user, graph.ID, {
    Name: name, ConceptTypeName: EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME, Description: 'External document pointer',
    Status: 'Approved', Origin: 'Declared',
    Specification: JSON.stringify({
      storageAccountId: location.StorageAccountID, storageObjectId: location.StorageObjectID ?? location.StoragePath,
      storagePath: location.StoragePath,
    }),
  });
  return result.ConceptID;
}

/** Only accepted matches can create a private pointer. Search itself never writes a concept. */
export async function MaterializeSemanticTarget(
  provider: IMetadataProvider, principal: InboxPrincipalContext, candidate: RelatedContextCandidate,
): Promise<RelatedContextCandidate | null> {
  if (!candidate.EntityID || !IsSemanticPrincipal(principal)) return null;
  if (candidate.TargetKind !== 'ExternalStorageFile') return candidate;
  const { StorageAccountID, StorageObjectID, StoragePath } = candidate;
  if (!StorageAccountID || !(StorageObjectID || StoragePath)) return null;
  const record = await resolvePointer(provider, principal.ContextUser,
    { StorageAccountID, StorageObjectID: StorageObjectID ?? null, StoragePath: StoragePath ?? null }, true);
  return record ? AuthorizeSemanticTarget(provider, principal, candidate.EntityID, record, 'ExternalStorageFile') : null;
}

function lane(source: string): RelatedContextCandidate['SourceLane'] {
  switch (source.toLowerCase()) {
    case 'vector': return 'Vector';
    case 'fulltext': return 'FullText';
    case 'semanticgraph':
    case 'graph': return 'Graph';
    case 'storage': return 'Storage';
    default: return 'Entity';
  }
}

type SearchExecutor = (params: SearchParams, user: UserInfo) => Promise<Pick<SearchResult, 'Results'> & Partial<Pick<SearchResult, 'Success'>>>;

/** One scoped, fused search per phrase. The model only sees evidence re-read as the same user. */
export class UniversalSemanticMentionRecall implements SemanticMentionRecall {
  public constructor(private readonly search?: SearchExecutor) {}

  public async Recall(
    provider: IMetadataProvider, user: UserInfo, source: GraphContributorSourceRef,
    phrase: SemanticPhrase, signal?: AbortSignal, configuration?: SemanticSpanConfiguration,
  ): Promise<readonly RelatedContextCandidate[]> {
    const principal = CreatePrincipalContext(user);
    if (!IsSemanticPrincipal(principal) || signal?.aborted || !phrase.Exact.trim()) return [];
    if (!this.search && SearchEngineBase.Instance.ProviderToUse !== provider) return [];
    // Match Universal Search's 2x permission overfetch so revoked/dismissed hits can be replaced.
    const params: SearchParams = { Query: phrase.Exact, Mode: 'full', SkipNameEnrichment: true };
    if (configuration) params.MaxResults = configuration.MaxCandidatesPerPhrase * 2;
    const result = this.search ? await this.search(params, user) :
      await SearchEngine.Instance.Search(params, user, { OmitQueryFromExecutionLog: true });
    if (result.Success === false || !result.Results || signal?.aborted) return [];
    const candidates: RelatedContextCandidate[] = [];
    for (const hit of result.Results) {
      if (signal?.aborted) return [];
      try {
        if (configuration?.IncludeStorage === false && (hit.ResultType === 'storage-file' || hit.EntityName === FILES)) continue;
        if (hit.EntityName === source.EntityName && UUIDsEqual(hit.RecordID, source.RecordID)) continue;
        const entity = provider.EntityByName(hit.EntityName);
        const target = hit.ResultType === 'storage-file' ? await this.external(provider, user, hit) :
          entity && await AuthorizeSemanticTarget(provider, principal, entity.ID, hit.RecordID);
        if (!target) continue;
        candidates.push({ ...target, SourceLane: lane(hit.SourceType), RawScore: hit.Score });
      } catch {
        // Treat stale credentials, inaccessible rows and malformed search metadata as an absent candidate.
      }
    }
    return candidates;
  }

  private async external(
    provider: IMetadataProvider, user: UserInfo, hit: SearchResultItem,
  ): Promise<RelatedContextCandidate | null> {
    const entity = provider.EntityByName(CONCEPTS);
    const coords = locator(hit.RawMetadata);
    if (!entity?.GetUserPermisions(user)?.CanRead || !coords) return null;
    const file = await AuthorizeStorageSearchResult(provider, user, coords);
    if (!file) return null;
    const concept = await resolvePointer(provider, user, file, false);
    return {
      ...file, EntityID: entity.ID, EntityName: entity.Name, RecordID: concept ?? '', ConceptID: concept,
      TargetKind: 'ExternalStorageFile', EntityDisplayName: 'External document', EntityIcon: 'fa-solid fa-file',
      Snippet: '', RawScore: hit.Score, SourceLane: 'Storage',
    };
  }
}
