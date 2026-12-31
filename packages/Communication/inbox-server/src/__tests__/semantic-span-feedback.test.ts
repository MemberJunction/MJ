import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import type { InboxResolveEntityHovercardInput, MJInboxThreadEntity, MJGraphEntity, MJInboxEntityLinkEntity, RelatedContextCandidate } from '@memberjunction/core-entities';
import { UserScopedGraphService } from '@memberjunction/core-entities-server';
import { CreateTextQuoteAnchor, ParseSemanticSpanMetadata } from '../crypto/inbox-crypto.js';
import { ApplySemanticFeedback, ParseInboxTextQuoteAnchor, PersistSemanticLinks } from '../engine/inbox-semantic-link-service.js';
import { IsSemanticWorkflowAllowed } from '../engine/inbox-triage-workflow-runner.js';
import type { InboxTriageWorkflowRuntimeState } from '../engine/inbox-triage-workflow-types.js';
import { BuildResolvedInboxRecordPreview, type InboxEntityLinkModel } from '@memberjunction/inbox-core';
import { InboxRemoteDataAdapter } from '../../../../Angular/Generic/inbox-workspace/src/lib/inbox-remote-adapter';
import { InboxResolveEntityHovercardServerOperation } from '../operations/inbox-remote-operations.js';
import { InboxService } from '../engine/inbox-service.js';
import { MJInboxEntityLinkEntityServer } from '../entities/MJInboxEntityLinkEntityServer.server.js';
import { RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import { SEMANTIC_SPAN_RESOLVER_ID, type SemanticSpanMetadataV1 } from '../registries/semantic-span-types.js';
import * as recall from '../registries/semantic-mention-recall.js';

const user = new UserInfo(undefined, { ID: 'ada789aa-0110-4000-8000-000000000001', IsActive: true });
const body = 'Cold Chain Review';
const secret = 'deterministic-key';
const metadata: SemanticSpanMetadataV1 = {
  Version: 1, TargetKind: 'ExternalStorageFile', RelationType: 'ReferencedDocument',
  EvidenceKind: 'DocumentReference', SourceLanes: ['Storage'],
};
const anchor = { ...CreateTextQuoteAnchor(body, 0, body.length, secret), SemanticSpan: metadata };
const target: RelatedContextCandidate = {
  EntityName: 'MJ: Graph Concepts', EntityID: 'concept', RecordID: 'pointer', Title: body, Snippet: '',
  SourceLane: 'Storage', RawScore: 1, TargetKind: metadata.TargetKind,
  StorageAccountID: 'account', StorageObjectID: 'file', StoragePath: '/file',
};
const commit = vi.fn(), rollback = vi.fn(), save = vi.fn();
const link = {
  ID: 'link', ThreadID: 'thread', MessageID: 'message', ResolvedForUserID: user.ID, LinkKind: 'Inline T0',
  TargetEntityID: target.EntityID, TargetRecordID: target.RecordID, TargetEntity: target.EntityName,
  ResolverID: SEMANTIC_SPAN_RESOLVER_ID, State: 'Active', TextQuoteAnchorJSON: JSON.stringify(anchor), Save: save,
} as Partial<MJInboxEntityLinkEntity> as MJInboxEntityLinkEntity;
const provider = {
  EntityByID: () => ({ Name: target.EntityName }), EntityByName: () => ({ ID: 'threads', CheckPermissions: () => true, GetUserPermisions: () => ({ CanRead: true }) }),
  SupportsEntityTransactions: true, BeginEntityTransaction: async () => ({ IsNested: false, Commit: commit, Rollback: rollback }),
  GetEntityObject: async () => ({ Save: save }),
} as Partial<IMetadataProvider> as IMetadataProvider;
let stored: MJInboxEntityLinkEntity[];
const decisions = new Map<string, { ID: string; Status: string; Attributes: string; Delete: () => Promise<boolean> }>();
const view = vi.fn(async (params: RunViewParams) => ({
  Success: true, Results: params.EntityName === 'MJ: Inbox Messages' ? [{ BodyPlainText: body }]
    : params.EntityName === 'MJ: Graph Edges' ? [...decisions.values()]
    : params.EntityName === 'MJ: File Storage Accounts' ? [{ Provider: 'Dropbox', Credential: 'never project' }]
    : stored.filter(row => !/(?:^| AND )ID = '/.test(params.ExtraFilter ?? '') || params.ExtraFilter?.includes(`ID = '${row.ID}'`)),
}));

beforeEach(() => {
  stored = [link];
  link.State = 'Active';
  save.mockResolvedValue(true);
  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: view } as Partial<RunView> as RunView);
  vi.spyOn(recall, 'AuthorizeSemanticTarget').mockResolvedValue(target);
  vi.spyOn(recall, 'IsSemanticTargetRejected').mockResolvedValue(false);
  vi.spyOn(UserScopedGraphService.Instance, 'EnsureUserGraphForUser').mockResolvedValue({ Graph: { ID: 'graph' } as MJGraphEntity });
  decisions.clear();
  vi.spyOn(UserScopedGraphService.Instance, 'UpsertOutboundEdge').mockImplementation(async (_provider, _user, _graph, input) => {
    const ID = input.EdgeTypeName;
    decisions.set(ID, { ID, Status: input.Status ?? 'Approved', Attributes: JSON.stringify(input.Attributes), Delete: async () => decisions.delete(ID) });
    return { EdgeID: ID };
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('semantic overlay governance and integrity', () => {
  it('fails closed without a rule result, on AI opt-out, committed retries and explicit deterministic skips', () => {
    const allowed = (
      EnableAITriage: boolean,
      SkipAITriage: boolean,
      CoreAlreadyApplied = false,
      CachePolicy: 'EncryptedBodyCache' | 'NoCache' | null = 'EncryptedBodyCache',
    ) =>
      IsSemanticWorkflowAllowed({
        LoadedContext: {
          ResolvedPolicy: { EffectivePolicy: { EnableAITriage } },
          CoreAlreadyApplied,
          ...(CachePolicy !== null ? { CachePolicy } : {}),
        },
        EvaluatedRuleOutcome: { MatchedRuleIDs: ['rule'], SkipAITriage },
      } as InboxTriageWorkflowRuntimeState);
    expect(IsSemanticWorkflowAllowed({})).toBe(false);
    expect(allowed(false, false)).toBe(false);
    expect(allowed(true, true)).toBe(false);
    expect(allowed(true, false, true)).toBe(false);
    expect(allowed(true, false, false, 'NoCache')).toBe(false);
    expect(allowed(true, false, false, null)).toBe(false);
    expect(allowed(true, false)).toBe(true);
  });

  it('preserves legacy anchors and rejects unknown metadata versions, relations and malformed lanes', () => {
    const legacy = CreateTextQuoteAnchor(body, 0, body.length, secret);
    expect(ParseInboxTextQuoteAnchor(JSON.stringify(legacy))).toEqual(legacy);
    expect(ParseInboxTextQuoteAnchor(link.TextQuoteAnchorJSON)).toEqual(anchor);
    for (const bad of [{ Version: 2 }, { RelationType: 'Noise' }, { RelationType: 'SameCustomer' }, { EvidenceKind: 'IssueSimilarity' }, { SourceLanes: [1] }, { Rationale: 'a\nb' }]) {
      expect(ParseSemanticSpanMetadata({ ...metadata, ...bad })).toBeNull();
    }
  });

  it.each([true, false])('rejects forged inline selectors and state updates outside the authorized scope (saved=%s)', IsSaved => {
    const row: MJInboxEntityLinkEntityServer = Object.create(MJInboxEntityLinkEntityServer.prototype);
    Object.defineProperties(row, {
      ContextCurrentUser: { value: user }, IsSaved: { value: IsSaved }, LinkKind: { value: 'Inline T0' },
      TextQuoteAnchorJSON: { value: link.TextQuoteAnchorJSON }, State: { value: 'Confirmed' },
    });
    expect(row['checkLinkIntegrity']()?.Message).toMatch(/ingestion/);
    expect(RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => row['checkLinkIntegrity']())).toBeNull();
  });

  it('saves a verified occurrence once, ignores retries and rejects stale digests', async () => {
    stored = [];
    const persist = (text: string) => PersistSemanticLinks(provider, user, {
      ThreadID: link.ThreadID, MessageID: 'message', ExistingLinks: [], ResolverID: link.ResolverID, SemanticAIAllowed: true,
      Configuration: { ExtractionMode: 'DecisionSelection', MaxPhrasesPerMessage: 6, MaxCandidatesPerPhrase: 3,
        RequireLiveReadAccess: true, IncludeStorage: true, IncludeGovernedConcepts: true },
    }, text, secret, [{ TargetEntityID: link.TargetEntityID, TargetRecordID: link.TargetRecordID, TargetEntityName: target.EntityName,
      TargetDisplayName: body, Anchor: anchor, SemanticSpan: metadata, Confidence: 1, ResolverDriverClass: 'SemanticSpan' }]);
    expect(await persist('edited')).toHaveLength(0);
    stored = await persist(body);
    expect(stored).toHaveLength(1);
    expect(await persist(body)).toHaveLength(0);
    expect(save).toHaveBeenCalledOnce();
  });
});

describe('semantic feedback', () => {
  it('confirms and dismisses the same typed personal graph edge under the authenticated owner', async () => {
    for (const action of ['Confirm', 'Dismiss'] as const) {
      const approved = action === 'Confirm';
      expect(await ApplySemanticFeedback(provider, user, link, action, secret)).toEqual({ Success: true });
      expect(link.State).toBe(approved ? 'Confirmed' : 'Dismissed');
      expect(UserScopedGraphService.Instance.UpsertOutboundEdge).toHaveBeenLastCalledWith(provider, user, 'graph', expect.objectContaining({
        SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: 'thread', TargetRecordID: 'pointer',
        EdgeTypeName: 'ReferencedDocument', Status: approved ? 'Approved' : 'Rejected',
        Weight: approved ? 1 : 0, Origin: 'Declared', UpsertExisting: true,
      }));
    }
    expect(commit).toHaveBeenCalledTimes(2);
    expect(rollback).not.toHaveBeenCalled();
  });

  it('dismisses matching suggestions across threads without changing an exact T0 occurrence', async () => {
    const other: MJInboxEntityLinkEntity = Object.create(link, { State: { value: 'Active', writable: true }, ID: { value: 'other' }, ThreadID: { value: 'later' } });
    const exact: MJInboxEntityLinkEntity = Object.create(link, { State: { value: 'Active', writable: true }, ID: { value: 'exact' }, ResolverID: { value: 't0' } });
    stored = [link, other, exact];
    expect((await ApplySemanticFeedback(provider, user, link, 'Dismiss', secret)).Success).toBe(true);
    expect(other.State).toBe('Dismissed');
    expect(exact.State).toBe('Active');
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('confirms A and then dismisses B without leaving a contradictory typed approval', async () => {
    const sibling: MJInboxEntityLinkEntity = Object.create(link, {
      ID: { value: 'sibling' }, State: { value: 'Active', writable: true },
    });
    stored = [link, sibling];
    expect((await ApplySemanticFeedback(provider, user, link, 'Confirm', secret)).Success).toBe(true);
    expect(sibling.State).toBe('Confirmed');
    // A newly ingested or legacy active occurrence dismisses via CandidateRelated.
    sibling.State = 'Active';
    expect((await ApplySemanticFeedback(provider, user, sibling, 'Dismiss', secret)).Success).toBe(true);
    expect(stored.map(row => row.State)).toEqual(['Dismissed', 'Dismissed']);
    expect([...decisions.values()].map(edge => edge.Status)).toEqual(['Rejected']);
    expect(decisions.get('CandidateRelated')?.Attributes).toContain('InboxGlobal');
  });

  it('supersedes a stale rejection on confirmation and rolls back failed competing edge deletion', async () => {
    const ID = 'CandidateRelated';
    const remove = vi.fn(async () => decisions.delete(ID));
    decisions.set(ID, { ID, Status: 'Rejected', Attributes: '{}', Delete: remove });
    remove.mockResolvedValueOnce(false);
    expect((await ApplySemanticFeedback(provider, user, link, 'Confirm', secret)).Success).toBe(false);
    expect(rollback).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect((await ApplySemanticFeedback(provider, user, link, 'Confirm', secret)).Success).toBe(true);
    expect([...decisions.values()].map(edge => edge.Status)).toEqual(['Approved']);
  });

  it('rolls the graph back when the link write fails', async () => {
    save.mockResolvedValueOnce(false);
    expect((await ApplySemanticFeedback(provider, user, link, 'Dismiss', secret)).Success).toBe(false);
    expect(rollback).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
  });

  it('refuses a forged digest and cross-user feedback even for privileged roles', async () => {
    for (const Name of ['Owner', 'Developer', 'Integration']) {
      const other = new UserInfo(undefined, { ID: 'ada789aa-0110-4000-8000-000000000002', Name, IsActive: true });
      expect((await ApplySemanticFeedback(provider, other, link, 'Confirm', secret)).Success).toBe(false);
    }
    expect((await ApplySemanticFeedback(provider, user, link, 'Confirm', 'wrong')).Success).toBe(false);
    expect(UserScopedGraphService.Instance.UpsertOutboundEdge).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('checks only the requested occurrence even with a newer stale link elsewhere', async () => {
    const service = new InboxService({ HmacSecret: secret });
    const thread = vi.spyOn(service, 'GetThread');
    const access = vi.spyOn(service, 'LoadAccessibleThread').mockResolvedValue({
      Thread: { ID: link.ThreadID } as MJInboxThreadEntity, IsSharedGrant: false,
    });
    stored.unshift(Object.create(link, { ID: { value: 'stale' }, ThreadID: { value: 'other' }, TextQuoteAnchorJSON: { value: null } }));
    const hover = (id?: string) => service.ResolveEntityHovercard(provider, user, link.TargetEntityID, link.TargetRecordID, id);
    expect(await hover(link.ID)).toMatchObject({ Allowed: true, Fields: { Mention: {
      LinkID: link.ID, SourceOrigin: 'SemanticSpan', IsAIMatched: true, IsConfirmed: false, StoragePath: '/file',
    } } });
    expect(recall.AuthorizeSemanticTarget).toHaveBeenCalledOnce();
    expect(await hover()).toMatchObject({ Allowed: true, Fields: { Provider: 'Dropbox' } });
    expect(access).toHaveBeenCalledOnce();
    expect(await hover('stale')).toEqual({ Allowed: false, Reason: 'Target unavailable.' });
    expect(thread).not.toHaveBeenCalled();
  });

  it('serializes authorized live metadata through the server operation, adapter and card, then strips it on denial', async () => {
    vi.stubEnv('INBOX_HMAC_SECRET', secret);
    vi.spyOn(InboxService.prototype, 'LoadAccessibleThread').mockResolvedValue({
      Thread: { ID: link.ThreadID } as MJInboxThreadEntity, IsSharedGrant: false,
    });
    vi.mocked(recall.AuthorizeSemanticTarget).mockResolvedValue({
      ...target, StorageSizeBytes: 1024, StorageModified: new Date(0), StorageContentType: 'application/pdf',
    });
    const operation = new InboxResolveEntityHovercardServerOperation();
    const route = vi.fn((_name: string, input: InboxResolveEntityHovercardInput) =>
      operation.ExecuteServer(input, { provider, user, emitProgress: vi.fn() }));
    const adapter = new InboxRemoteDataAdapter(Object.assign(Object.create(provider), {
      EntityByName: () => ({ ID: target.EntityID, Name: target.EntityName }), RouteOperation: route,
    }));
    const model: InboxEntityLinkModel = {
      ID: link.ID, ThreadID: link.ThreadID, MessageID: link.MessageID, EntityID: link.TargetEntityID,
      EntityName: target.EntityName, RecordID: link.TargetRecordID, DisplayName: body,
      SourceOrigin: 'SemanticSpan', MatchedText: body, State: 'Active',
    };
    const resolve = async () => BuildResolvedInboxRecordPreview(model, await adapter.ResolveHovercard(model));
    const preview = await resolve();
    expect(route.mock.calls[0][1]).toMatchObject({ LinkID: link.ID });
    expect(preview.Allowed).toBe(true);
    expect(Object.fromEntries(preview.Summary.Fields.map(field => [field.FieldName, field.Value]))).toEqual({
      Provider: 'Dropbox', Size: '1024', Location: '/file', ContentType: 'application/pdf', Modified: new Date(0).toISOString(),
    });
    vi.mocked(recall.AuthorizeSemanticTarget).mockResolvedValue(null);
    expect(await resolve()).toMatchObject({ Allowed: false, Summary: { Fields: [], Title: 'Restricted record' } });
  });
});
