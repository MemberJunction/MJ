import { RunInEntityTransaction, RunView, type IEntityDataProvider, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { IsInboxGlobalDismissal, type MJGraphEdgeEntity } from '@memberjunction/core-entities';
import type {
  MJInboxEntityLinkEntity, MJInboxMessageEntity, RelatedContextCandidate, InboxSimpleActionOutput,
} from '@memberjunction/core-entities';
import { UserScopedGraphService } from '@memberjunction/core-entities-server';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { ParseSemanticSpanMetadata, VerifyTextQuoteAnchor, type TextQuoteAnchor } from '../crypto/inbox-crypto.js';
import { LockInboxThreadRow, LockSemanticOwnerRow, RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import { CreatePrincipalContext } from '../registries/base-agent-extension.js';
import type { InboxEntityResolutionContext, InlineEntityLinkDraft } from '../registries/base-entity-resolver.js';
import { AuthorizeSemanticTarget, IsSemanticPrincipal, IsSemanticTargetRejected } from '../registries/semantic-mention-recall.js';
import { SEMANTIC_SPAN_RESOLVER_ID, DeriveSemanticVisualCategory, type SemanticSpanMetadataV1, type SemanticVisualCategory } from '../registries/semantic-span-types.js';

const linksEntity = 'MJ: Inbox Entity Links';
export interface InboxMentionPresentation {
  SourceOrigin?: 'DeterministicT0' | 'SemanticSpan';
  VisualCategory?: SemanticVisualCategory;
  TargetKind?: RelatedContextCandidate['TargetKind'];
  RelationType?: SemanticSpanMetadataV1['RelationType'];
  Rationale?: string | null;
  IsConfirmed?: boolean;
  IsAIMatched?: boolean;
  TargetTypeLabel?: string | null;
  TargetIcon?: string | null;
  StorageAccountID?: string | null;
  StorageObjectID?: string | null;
  StoragePath?: string | null;
}

export function SemanticPresentation(
  metadata: SemanticSpanMetadataV1, target: RelatedContextCandidate, state: MJInboxEntityLinkEntity['State'],
): InboxMentionPresentation {
  return {
    SourceOrigin: 'SemanticSpan', IsAIMatched: true, IsConfirmed: state === 'Confirmed',
    TargetKind: metadata.TargetKind, RelationType: metadata.RelationType, Rationale: metadata.Rationale ?? null,
    VisualCategory: DeriveSemanticVisualCategory(metadata.RelationType, metadata.TargetKind),
    TargetTypeLabel: target.EntityDisplayName ?? target.EntityName, TargetIcon: target.EntityIcon ?? null,
    StorageAccountID: target.StorageAccountID, StorageObjectID: target.StorageObjectID, StoragePath: target.StoragePath,
  };
}

export function IsSemanticLink(link: MJInboxEntityLinkEntity): boolean {
  return UUIDsEqual(link.ResolverID, SEMANTIC_SPAN_RESOLVER_ID);
}

function transactional(provider: IMetadataProvider): provider is IMetadataProvider &
  Required<Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>> {
  return 'SupportsEntityTransactions' in provider && provider.SupportsEntityTransactions === true &&
    'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function';
}

async function ownedLinks(provider: IMetadataProvider, user: UserInfo, filter: string): Promise<MJInboxEntityLinkEntity[]> {
  const result = await RunView.FromMetadataProvider(provider).RunView<MJInboxEntityLinkEntity>({
    EntityName: linksEntity, ExtraFilter: `ResolvedForUserID = '${EscapeSQLString(user.ID)}' AND ${filter}`,
    ResultType: 'entity_object', BypassCache: true,
  }, user);
  if (!result.Success) throw new Error('Unable to verify existing Inbox links.');
  return result.Results.filter(link => UUIDsEqual(link.ResolvedForUserID, user.ID));
}

async function saveLink(user: UserInfo, link: MJInboxEntityLinkEntity): Promise<void> {
  if (!await RunInInboxServerWriteScope(user.ID, [linksEntity], () => link.Save())) {
    throw new Error(link.LatestResult?.CompleteMessage || 'Unable to save Inbox link.');
  }
}

async function lockSource(provider: IMetadataProvider, user: UserInfo, threadId: string, messageId: string): Promise<string> {
  await LockSemanticOwnerRow(provider, user);
  await LockInboxThreadRow(provider, user, threadId);
  const message = await RunView.FromMetadataProvider(provider).RunView<Pick<MJInboxMessageEntity, 'BodyPlainText'>>({
    EntityName: 'MJ: Inbox Messages', Fields: ['BodyPlainText'], ResultType: 'simple', BypassCache: true,
    ExtraFilter: `ID = '${EscapeSQLString(messageId)}' AND ThreadID = '${EscapeSQLString(threadId)}' AND IsDraft = 0`,
  }, user);
  const body = message.Success && message.Results[0]?.BodyPlainText;
  if (!body) throw new Error('Message no longer available.');
  return body;
}

/** Persist only after inference completes. Serialize against competing ingestion and personal-graph feedback. */
export async function PersistSemanticLinks(
  provider: IMetadataProvider, user: UserInfo, context: InboxEntityResolutionContext,
  canonicalText: string, secret: string, drafts: readonly InlineEntityLinkDraft[],
): Promise<MJInboxEntityLinkEntity[]> {
  const principal = CreatePrincipalContext(user);
  if (!drafts.length || !context.SemanticAIAllowed || !IsSemanticPrincipal(principal) ||
      !UUIDsEqual(context.ResolverID, SEMANTIC_SPAN_RESOLVER_ID) || !transactional(provider)) return [];
  return RunInEntityTransaction(provider, async () => {
    const body = await lockSource(provider, user, context.ThreadID, context.MessageID);
    const existing = await ownedLinks(provider, user, `MessageID = '${EscapeSQLString(context.MessageID)}' AND LinkKind = 'Inline T0'`);
    const saved: MJInboxEntityLinkEntity[] = [];
    for (const draft of drafts) {
      const anchor = draft.Anchor;
      const metadata = ParseSemanticSpanMetadata(draft.SemanticSpan);
      // Graph endpoint columns hold 400 UTF-16 units. Never truncate a record key.
      if (!anchor || !metadata || draft.ResolverDriverClass !== 'SemanticSpan' || draft.TargetRecordID.length > 400 ||
          !VerifyTextQuoteAnchor(anchor, canonicalText, secret) || !VerifyTextQuoteAnchor(anchor, body, secret)) continue;
      const occupied = existing.some(row => {
        const previous = ParseInboxTextQuoteAnchor(row.TextQuoteAnchorJSON);
        return previous && previous.CanonicalDigest === anchor.CanonicalDigest &&
          previous.StartOffset < anchor.EndOffset && previous.EndOffset > anchor.StartOffset;
      });
      if (occupied || await IsSemanticTargetRejected(provider, principal, draft.TargetEntityID, draft.TargetRecordID, context.ThreadID)) continue;
      const target = await AuthorizeSemanticTarget(provider, principal, draft.TargetEntityID, draft.TargetRecordID, metadata.TargetKind);
      if (!target) continue;
      const link = await provider.GetEntityObject<MJInboxEntityLinkEntity>(linksEntity, user);
      link.ThreadID = context.ThreadID;
      link.MessageID = context.MessageID;
      link.ResolvedForUserID = user.ID;
      link.ResolverID = context.ResolverID;
      link.LinkKind = 'Inline T0';
      link.State = 'Active';
      link.TargetEntityID = draft.TargetEntityID;
      link.TargetRecordID = draft.TargetRecordID;
      // Never cache a potentially revocable title on the link.
      link.TargetDisplayName = null;
      link.Confidence = draft.Confidence;
      link.TextQuoteAnchorJSON = JSON.stringify({ ...anchor, SemanticSpan: metadata });
      await saveLink(user, link);
      existing.push(link);
      saved.push(link);
    }
    return saved;
  });
}

function targetFilter(link: MJInboxEntityLinkEntity): string {
  const key = EscapeSQLString(link.TargetRecordID);
  const match = IsValidUUID(link.TargetRecordID)
    ? `LOWER(TargetRecordID) = LOWER('${key}')`
    : `TargetRecordID = '${key}'`;
  return `TargetEntityID = '${EscapeSQLString(link.TargetEntityID)}' AND ${match}`;
}

async function reconcileOccurrences(
  provider: IMetadataProvider, user: UserInfo, link: MJInboxEntityLinkEntity,
): Promise<void> {
  const sameThread = `ThreadID = '${EscapeSQLString(link.ThreadID)}'`;
  // Approval belongs to this pair. A global dismissal also retires pending suggestions in other threads.
  const states = link.State === 'Confirmed' ? `(${sameThread} AND State = 'Active')`
    : `(State = 'Active' OR (${sameThread} AND State = 'Confirmed'))`;
  const others = await ownedLinks(provider, user,
    `ResolverID = '${SEMANTIC_SPAN_RESOLVER_ID}' AND ${states} AND ${targetFilter(link)}`);
  for (const other of others) {
    if (UUIDsEqual(other.ID, link.ID) || !IsSemanticLink(other) || other.State === link.State ||
        (other.State !== 'Active' && other.State !== 'Confirmed') ||
        (!UUIDsEqual(other.ThreadID, link.ThreadID) && !(link.State === 'Dismissed' && other.State === 'Active')) ||
        !UUIDsEqual(other.TargetEntityID, link.TargetEntityID) ||
        !(IsValidUUID(link.TargetRecordID) ? UUIDsEqual(other.TargetRecordID, link.TargetRecordID) :
          other.TargetRecordID === link.TargetRecordID)) continue;
    other.State = link.State;
    await saveLink(user, other);
  }
}

/** Upsert identity includes EdgeTypeID. Remove stale decisions of other types before committing. */
async function retireCompetingDecisions(
  provider: IMetadataProvider, user: UserInfo, graphId: string, link: MJInboxEntityLinkEntity, keepId: string, confirm: boolean,
): Promise<void> {
  const source = provider.EntityByName('MJ: Inbox Threads');
  if (!source?.ID) throw new Error('Missing thread metadata.');
  const edges = await RunView.FromMetadataProvider(provider).RunView<MJGraphEdgeEntity>({
    EntityName: 'MJ: Graph Edges', ResultType: 'entity_object', BypassCache: true,
    ExtraFilter: `GraphID = '${EscapeSQLString(graphId)}' AND SourceEntityID = '${EscapeSQLString(source.ID)}' AND ` +
      `LOWER(SourceRecordID) = LOWER('${EscapeSQLString(link.ThreadID)}') AND ${targetFilter(link)} AND Status IN ('Approved', 'Rejected')`,
  }, user);
  if (!edges.Success || !Array.isArray(edges.Results)) throw new Error('Unable to verify graph decisions.');
  for (const edge of edges.Results) {
    if (UUIDsEqual(edge.ID, keepId)) continue;
    if (!IsInboxGlobalDismissal(edge.Attributes) && !(confirm && edge.Status === 'Rejected')) continue;
    if (!await edge.Delete()) throw new Error(edge.LatestResult?.CompleteMessage || 'Unable to retire graph decision.');
  }
}

/** Re-read the link under lock. Throw on either failed write so the ambient transaction rolls both back. */
export async function ApplySemanticFeedback(
  provider: IMetadataProvider, user: UserInfo, original: MJInboxEntityLinkEntity, feedback: 'Confirm' | 'Dismiss', secret: string,
): Promise<InboxSimpleActionOutput> {
  const principal = CreatePrincipalContext(user);
  if (!transactional(provider) || !IsSemanticPrincipal(principal) || !original.MessageID ||
      !UUIDsEqual(original.ResolvedForUserID, user.ID)) return { Success: false, ErrorMessage: 'Feedback unavailable.' };
  const messageId = original.MessageID;
  try {
    return await RunInEntityTransaction(provider, async () => {
      const body = await lockSource(provider, user, original.ThreadID, messageId);
      const [link] = await ownedLinks(provider, user, `ID = '${EscapeSQLString(original.ID)}'`);
      const anchor = ParseInboxTextQuoteAnchor(link?.TextQuoteAnchorJSON);
      const metadata = anchor?.SemanticSpan;
      if (!link || !UUIDsEqual(link.ID, original.ID) || !IsSemanticLink(link) || !UUIDsEqual(link.ThreadID, original.ThreadID) ||
          !UUIDsEqual(link.MessageID, messageId) || link.LinkKind !== 'Inline T0' ||
          !metadata || !anchor || !VerifyTextQuoteAnchor(anchor, body, secret)) throw new Error('Invalid semantic link.');
      if (link.State === 'Dismissed' && feedback === 'Dismiss') return { Success: true };
      if (link.State !== 'Confirmed' && link.State !== 'Active') throw new Error('Inactive link.');
      const confirm = feedback === 'Confirm';
      const target = await AuthorizeSemanticTarget(provider, principal, link.TargetEntityID, link.TargetRecordID, metadata.TargetKind);
      if (!target) throw new Error('Target unavailable.');
      const graphService = UserScopedGraphService.Instance;
      const { Graph } = await graphService.EnsureUserGraphForUser(provider, user);
      if (!Graph) throw new Error('Graph unavailable.');
      const result = await graphService.UpsertOutboundEdge(provider, user, Graph.ID, {
        SourceEntityName: 'MJ: Inbox Threads', SourceRecordID: link.ThreadID,
        TargetEntityName: target.EntityName, TargetRecordID: link.TargetRecordID,
        EdgeTypeName: !confirm && link.State === 'Active' ? 'CandidateRelated' : metadata.RelationType,
        Status: confirm ? 'Approved' : 'Rejected', Weight: confirm ? 1 : 0, Origin: 'Declared', UpsertExisting: true,
        Attributes: {
          ContributorKey: 'Inbox', Scope: 'Inbox', SourceOrigin: 'SemanticSpan',
          ...(!confirm && { DismissalScope: 'InboxGlobal' }),
          storageAccountId: target.StorageAccountID, storageObjectId: target.StorageObjectID ?? target.StoragePath,
          storagePath: target.StoragePath,
        },
      });
      if (!result.EdgeID) throw new Error(result.ErrorMessage || 'Graph update failed.');
      await retireCompetingDecisions(provider, user, Graph.ID, link, result.EdgeID, confirm);
      // Same-pair rejections were superseded above. A global rejection elsewhere still vetoes this transaction.
      if (confirm && await IsSemanticTargetRejected(provider, principal, link.TargetEntityID, link.TargetRecordID, link.ThreadID)) {
        throw new Error('Target unavailable.');
      }
      link.State = confirm ? 'Confirmed' : 'Dismissed';
      await saveLink(user, link);
      await reconcileOccurrences(provider, user, link);
      return { Success: true };
    });
  } catch {
    return { Success: false, ErrorMessage: 'Unable to apply semantic link feedback.' };
  }
}

export function ParseInboxTextQuoteAnchor(raw: string | null | undefined): TextQuoteAnchor | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.Exact === 'string' &&
      typeof obj.Prefix === 'string' &&
      typeof obj.Suffix === 'string' &&
      typeof obj.StartOffset === 'number' &&
      typeof obj.EndOffset === 'number' &&
      typeof obj.CanonicalDigest === 'string'
    ) {
      const metadata = ParseSemanticSpanMetadata(obj.SemanticSpan);
      if (obj.SemanticSpan !== undefined && (!metadata || !obj.Exact.trim() ||
          !Number.isSafeInteger(obj.StartOffset) || !Number.isSafeInteger(obj.EndOffset) ||
          obj.StartOffset < 0 || obj.StartOffset + obj.Exact.length !== obj.EndOffset)) return null;
      return {
        ...(metadata ? { SemanticSpan: metadata } : {}),
        Exact: obj.Exact,
        Prefix: obj.Prefix,
        Suffix: obj.Suffix,
        StartOffset: obj.StartOffset,
        EndOffset: obj.EndOffset,
        CanonicalDigest: obj.CanonicalDigest,
      };
    }
    return null;
  } catch {
    return null;
  }
}
