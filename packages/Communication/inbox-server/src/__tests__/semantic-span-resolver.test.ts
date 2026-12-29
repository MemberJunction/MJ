import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type EntityInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { UUIDsEqual } from '@memberjunction/global';
import type { SearchResultItem } from '@memberjunction/search-engine';
import type { MJGraphEntity } from '@memberjunction/core-entities';
import { UserScopedGraphService } from '@memberjunction/core-entities-server';
import { VerifyTextQuoteAnchor } from '../crypto/inbox-crypto.js';
import { CreatePrincipalContext } from '../registries/base-agent-extension.js';
import type { InboxEntityResolutionContext } from '../registries/base-entity-resolver.js';
import {
  AuthorizeSemanticTarget, DocumentPreviewMetadata, IsSemanticTargetRejected, UniversalSemanticMentionRecall,
} from '../registries/semantic-mention-recall.js';
import { SemanticSpanEntityResolver } from '../registries/semantic-span-entity-resolver.js';
import type { SemanticSpanExecutor, SemanticVerificationInput } from '../registries/semantic-span-types.js';

const { authorizeFile } = vi.hoisted(() => ({ authorizeFile: vi.fn() }));
vi.mock('@memberjunction/search-engine', () => ({ AuthorizeStorageSearchResult: authorizeFile }));
vi.mock('../search/inbox-semantic-search.js', () => ({
  ResolveInboxRedactionPolicy: () => ({ Profile: 'StructuredPII' }), StripQuotedEmailContent: (value: string) => value,
}));
const user = new UserInfo(undefined, { ID: 'aaaaaaa1-0000-4000-8000-000000000001', IsActive: true });
const owner = CreatePrincipalContext(user);
const account = 'aaaaaaa2-0000-4000-8000-000000000001';
const text = 'See “Cold Chain Review”.';
const secret = 'deterministic-test-secret';
const context: InboxEntityResolutionContext = {
  ThreadID: 'thread', MessageID: 'message', ResolverID: 'resolver', ExistingLinks: [],
  SemanticAIAllowed: true, ThreadHistory: ['Earlier discussion'],
  Configuration: {
    ExtractionMode: 'DecisionSelection', IncludeGovernedConcepts: true, IncludeStorage: true,
    MaxPhrasesPerMessage: 6, MaxCandidatesPerPhrase: 3, RequireLiveReadAccess: true,
  },
};
const names = ['Customers', 'MJ: Artifacts', 'MJ: Files', 'MJ: Graph Concepts', 'MJ: Users', 'MJ: Inbox Threads'];
const entities = names.map((Name, index) => ({
  Name, ID: 'bbbbbbb1-0000-4000-8000-00000000000' + index,
  NameField: { Name: 'Name' }, Fields: [{ Name: 'Name', IsNameField: true }], GetUserPermisions: () => ({ CanRead: true }),
} as Partial<EntityInfo> as EntityInfo));
const [customer, artifact, file, concept, users] = entities;
const provider = {
  Entities: entities, EntityByName: (name: string) => entities.find(e => e.Name === name),
  EntityByID: (id: string) => entities.find(e => UUIDsEqual(e.ID, id)),
} as IMetadataProvider;
const graph = { ID: 'personal', ScopeEntityID: users.ID, ScopeRecordID: user.ID, Status: 'Active' } as MJGraphEntity;
const storage = {
  Title: 'Cold Chain Review', StorageAccountID: account, StorageObjectID: 'id:abc',
  StoragePath: '/review.pdf', StorageContentType: 'application/pdf',
};
const spec = JSON.stringify({ storageAccountId: account, storageObjectId: storage.StorageObjectID, storagePath: storage.StoragePath });
const rows = new Map<string, object[]>();
const read = vi.fn(async (params: RunViewParams, reader: UserInfo) => ({
  Success: reader === user, Results: rows.get(params.EntityName) ?? [],
}));

function hit(entity: EntityInfo, source = 'entity'): SearchResultItem {
  return {
    EntityName: entity.Name, SourceType: source, ResultType: 'entity-record', ID: 'row', RecordID: 'row',
    Title: 'Stale restricted title', Snippet: 'Stale restricted snippet', MatchedAt: new Date(), ScoreBreakdown: {}, Score: 1, Tags: [],
  };
}

function fixture(hits: SearchResultItem[]) {
  const search = vi.fn(async () => ({ Results: hits }));
  const executor: SemanticSpanExecutor = {
    Extract: vi.fn(async input => input.Candidates),
    Verify: vi.fn(async (input: SemanticVerificationInput) => input.Candidates.map(({ CandidateKey, Candidate }) => ({
      CandidateKey, Confidence: 0.9, RelationType: Candidate.TargetKind === 'EntityRecord' ? 'SameCustomer' as const : 'ReferencedDocument' as const,
    }))),
  };
  const recall = new UniversalSemanticMentionRecall(search);
  const resolver = new SemanticSpanEntityResolver(executor, recall);
  const resolve = (override = context, principal = owner, body = text) =>
    resolver.ResolveCandidates(provider, principal, body, secret, [], [], undefined, null, override);
  return { resolve, executor, search, recall };
}

describe('Semantic span recall and target authorization', () => {
  beforeEach(() => {
    rows.clear();
    read.mockClear();
    rows.set(customer.Name, [{ Name: 'Current title', Restricted: 'forbidden' }]);
    rows.set(artifact.Name, [{ Name: 'Current artifact' }]);
    rows.set(file.Name, [{ Name: 'review.pdf', ProviderID: 'files', ProviderKey: 'review.pdf' }]);
    rows.set(concept.Name, [{ Name: 'Policy', GraphID: 'canon', Status: 'Approved', ConceptType: 'Policy' }]);
    rows.set('MJ: Graphs', [{ ID: 'canon', Status: 'Active', GraphTypeID: 'policy' }]);
    rows.set('MJ: Graph Types', [{ Status: 'Active', IsCanon: true }]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: read } as Partial<RunView> as RunView);
    authorizeFile.mockReset().mockResolvedValue(storage);
  });
  afterEach(() => vi.restoreAllMocks());

  it('gates disabled, cancelled, inactive and System contexts before extraction and recall', async () => {
    const { resolve, executor, search } = fixture([hit(customer)]);
    expect(await resolve({ ...context, SemanticAIAllowed: false })).toEqual([]);
    expect(await resolve({ ...context, CancellationToken: AbortSignal.abort() })).toEqual([]);
    for (const u of [
      new UserInfo(undefined, { ID: UserCache.Instance.SYSTEM_USER_ID, IsActive: true }),
      new UserInfo(undefined, { ID: user.ID, IsActive: false }),
    ]) expect(await resolve(context, CreatePrincipalContext(u))).toEqual([]);
    expect(executor.Extract).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
  });

  it('uses full search as the principal with no deterministic targets, deduplicates lanes and seals exact spans', async () => {
    const { resolve, executor, search } = fixture([hit(customer, 'vector'), hit(customer, 'fulltext')]);
    const [draft] = await resolve();
    expect(search).toHaveBeenCalledWith({ Query: 'Cold Chain Review', Mode: 'full', MaxResults: 6, SkipNameEnrichment: true }, user);
    expect(read.mock.calls.every(([, reader]) => reader === user)).toBe(true);
    expect(executor.Verify).toHaveBeenCalledOnce();
    const input = vi.mocked(executor.Verify).mock.calls[0][0];
    expect(input.ThreadHistory).toEqual(['Earlier discussion']);
    expect(input.Candidates).toHaveLength(1);
    expect(JSON.stringify(input.Candidates)).not.toMatch(/Stale|forbidden/);
    expect(draft.TargetDisplayName).toBe('Current title');
    expect(draft.SemanticSpan?.RelationType).toBe('SameCustomer');
    expect(VerifyTextQuoteAnchor(draft.Anchor!, text, secret)).toBe(true);
    expect(VerifyTextQuoteAnchor(draft.Anchor!, text + '!', secret)).toBe(false);
  });

  it('requires a live row, readable name and current delegated access for artifacts', async () => {
    const { resolve } = fixture([hit(artifact)]);
    expect((await resolve())[0].SemanticSpan?.TargetKind).toBe('Artifact');
    rows.set(artifact.Name, []);
    expect(await resolve()).toEqual([]);
    rows.set(artifact.Name, [{ Restricted: 'denied title' }]);
    expect(await resolve()).toEqual([]);
    expect(await AuthorizeSemanticTarget(provider, owner, artifact.ID, 'row', 'Artifact')).toBeNull();
  });

  it('projects bounded, current metadata for artifacts, policies and tracked files without raw content', async () => {
    const preview = async (entity: EntityInfo) => {
      const target = await AuthorizeSemanticTarget(provider, owner, entity.ID, 'row');
      return target && DocumentPreviewMetadata(provider, user, target);
    };
    rows.set('MJ: Artifact Versions', [{
      Description: 'a'.repeat(500), FileName: 'review.pdf', ContentSizeBytes: 42, MimeType: 'application/pdf',
      __mj_UpdatedAt: new Date(0), Content: 'private body',
    }]);
    expect(await preview(artifact)).toEqual({
      Excerpt: 'a'.repeat(320), Location: 'review.pdf', Size: 42, ContentType: 'application/pdf', Modified: new Date(0).toISOString(),
    });
    rows.set(concept.Name, [{
      Name: 'Policy', GraphID: 'canon', Status: 'Approved', ConceptType: 'Policy',
      Description: 'Check the shipment temperature.', Specification: 'private', __mj_UpdatedAt: new Date(0),
    }]);
    expect(await preview(concept)).toEqual({ Excerpt: 'Check the shipment temperature.', Modified: new Date(0).toISOString() });
    expect(await preview(file)).toEqual({ Location: '/review.pdf', ContentType: 'application/pdf' });
    authorizeFile.mockResolvedValue(null);
    expect(await preview(file)).toBeNull();
    expect(read.mock.calls.every(([, reader]) => reader === user)).toBe(true);
  });

  it('rechecks tracked files and current Canon approvals and rejects kind substitution', async () => {
    expect(await AuthorizeSemanticTarget(provider, owner, file.ID, 'row')).toMatchObject({ TargetKind: 'TrackedFile' });
    expect(authorizeFile).toHaveBeenCalledWith(provider, user, expect.objectContaining({ ProviderKey: 'review.pdf' }));
    authorizeFile.mockResolvedValue(null);
    expect(await AuthorizeSemanticTarget(provider, owner, file.ID, 'row')).toBeNull();
    expect(await AuthorizeSemanticTarget(provider, owner, concept.ID, 'row', 'CanonConcept')).toMatchObject({ Title: 'Policy' });
    expect(await AuthorizeSemanticTarget(provider, owner, concept.ID, 'row', 'PersonalMemory')).toBeNull();
    rows.set(concept.Name, [{ Name: 'MJ: Graph Concepts row', GraphID: 'canon', Status: 'Approved', ConceptType: 'Policy' }]);
    expect(await AuthorizeSemanticTarget(provider, owner, concept.ID, 'row')).toBeNull();
    rows.set(concept.Name, [{ Name: 'Policy', GraphID: 'canon', Status: 'Approved', ConceptType: 'Policy', EffectiveTo: new Date(0) }]);
    expect(await AuthorizeSemanticTarget(provider, owner, concept.ID, 'row')).toBeNull();
  });

  it('materializes only accepted untracked files as private pointers and rechecks grants on each hover', async () => {
    rows.set(concept.Name, []);
    rows.set('MJ: Graphs', [graph]);
    const service = UserScopedGraphService.Instance;
    vi.spyOn(service, 'ResolveUserGraphForUser').mockResolvedValue(graph);
    vi.spyOn(service, 'EnsureUserGraphForUser').mockResolvedValue({ Graph: graph });
    const upsert = vi.spyOn(service, 'UpsertConcept').mockImplementation(async (_provider, _user, graphID, input) => {
      rows.set(concept.Name, [{ ...input, GraphID: graphID, ConceptType: input.ConceptTypeName, ID: 'pointer' }]);
      return { ConceptID: 'pointer', Created: true };
    });
    const cloud: SearchResultItem = {
      ...hit(file, 'storage'), EntityName: 'Dropbox', ResultType: 'storage-file', RawMetadata: spec,
    };
    const { resolve, executor } = fixture([cloud]);
    vi.mocked(executor.Verify).mockResolvedValueOnce([]);
    expect(await resolve()).toEqual([]);
    expect(upsert).not.toHaveBeenCalled();
    const [draft] = await resolve();
    expect(upsert).toHaveBeenCalledWith(provider, user, graph.ID, expect.objectContaining({ ConceptTypeName: 'ExternalDocument' }));
    expect(draft).toMatchObject({ TargetEntityID: concept.ID, TargetRecordID: 'pointer' });
    const preview = () => AuthorizeSemanticTarget(provider, owner, concept.ID, 'pointer', 'ExternalStorageFile');
    expect(await preview()).toMatchObject(storage);
    authorizeFile.mockResolvedValue(null);
    expect(await preview()).toBeNull();
    authorizeFile.mockResolvedValue(storage);
    rows.set('MJ: Graphs', [{ ...graph, ScopeRecordID: 'other' }]);
    expect(await preview()).toBeNull();
  });

  it('keeps ordinary rail dismissals local to their thread', async () => {
    const { resolve } = fixture([hit(artifact)]);
    const local = { ID: 'local-rejection', SourceRecordID: 'different-thread', Status: 'Rejected', Attributes: null };
    rows.set('MJ: Graph Edges', [local]);
    expect(await resolve(context)).toHaveLength(1);
    expect(await resolve({ ...context, ThreadID: local.SourceRecordID })).toHaveLength(0);
    rows.set('MJ: Graph Edges', [local, { ...local, ID: 'global', Attributes: JSON.stringify({ DismissalScope: 'InboxGlobal' }) }]);
    expect(await resolve(context)).toHaveLength(0);
  });

  it('filters prior rejection before verification even on a different thread and fails closed on lookup errors', async () => {
    const { resolve, executor } = fixture([hit(artifact)]);
    rows.set('MJ: Graph Edges', [{ ID: 'rejected', SourceRecordID: 'thread', Attributes: JSON.stringify({ SourceOrigin: 'SemanticSpan' }) }]);
    expect(await resolve({ ...context, ThreadID: 'other' }, owner, 'Consult the “Reworded Review”.')).toEqual([]);
    expect(executor.Verify).not.toHaveBeenCalled();
    const filter = read.mock.calls.find(([p]) => p.EntityName === 'MJ: Graph Edges')?.[0].ExtraFilter;
    expect(filter).toContain("Status = 'Rejected'");
    expect(filter).toContain(artifact.ID);
    expect(filter).not.toContain('other');
    read.mockResolvedValueOnce({ Success: false, Results: [] });
    expect(await IsSemanticTargetRejected(provider, owner, artifact.ID, 'row', context.ThreadID)).toBe(true);
  });
});
