/**
 * @fileoverview Contributor #1 to MJ's generalized Graph Engine: Unified Inbox.
 *
 * Extracts PII-scrubbed query context from an Inbox thread or message strictly under caller RLS
 * (Zero-Bypass Inbox RLS) and searches ONLY the caller's own prior Inbox threads for similar
 * issues and prior commitments without copying private messages into shared tables.
 *
 * @module @memberjunction/inbox-server
 */

import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  BaseGraphContributor,
  GraphContributorRegistry,
  type GraphContributorQueryContext,
  type GraphContributorSourceRef,
  type GraphNodeRef,
  type MJInboxEntityLinkEntity,
  type MJInboxMessageEntity,
  type MJInboxThreadEntity,
  type RelatedContextCandidate,
} from '@memberjunction/core-entities';
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';

import {
  IsInboxNoCachePolicy,
  ResolveAccountEffectiveCachePolicy,
  ResolveAccountsEffectiveCachePolicies,
} from '../registries/base-channel-provider.js';
import { SEMANTIC_SPAN_RESOLVER_ID } from '../registries/semantic-span-types.js';

const INBOX_THREADS_ENTITY = 'MJ: Inbox Threads';
const INBOX_MESSAGES_ENTITY = 'MJ: Inbox Messages';
const INBOX_ENTITY_LINKS_ENTITY = 'MJ: Inbox Entity Links';

const MAX_CONTEXT_MESSAGES = 6; // Recent messages sampled to summarize thread context without overflowing prompt state
const MAX_MESSAGE_SNIPPET_CHARS = 320; // Per-message excerpt budget before PII redaction
const MAX_EXCERPT_CHARS = 1200; // Total source excerpt ceiling forwarded to Stage 2 Decision Model
const MAX_LEXICAL_TERMS = 8; // Keyword tokens extracted for SQL LIKE fallback on caller's own threads
const MIN_LEXICAL_TERM_LEN = 3; // Ignores 1-2 character noise tokens during lexical thread recall
const MAX_OWN_THREAD_CANDIDATES = 12; // Bounded Stage 1 recall pool from caller's private Inbox threads
const OWN_THREAD_BASE_SCORE = 0.65; // Baseline Stage 1 score for matching own-Inbox threads before Decision Model rerank

/**
 * Unified Inbox plugin for MJ's generalized Graph Engine (`BaseGraphContributor`).
 */
@RegisterClass(BaseGraphContributor, 'Inbox')
export class InboxGraphContributor extends BaseGraphContributor {
  public readonly ContributorKey = 'Inbox';
  public readonly SourceEntityNames = [INBOX_THREADS_ENTITY, INBOX_MESSAGES_ENTITY] as const;
  public override readonly PrivateEntityNames = [
    INBOX_THREADS_ENTITY,
    INBOX_MESSAGES_ENTITY,
    INBOX_ENTITY_LINKS_ENTITY,
    'MJ: Inbox Accounts',
    'MJ: Inbox Rules',
  ] as const;

  private readonly piiEngine = new PIIProtectionEngine();

  /**
   * Loads the caller's Inbox thread (resolving parent thread when given a message) strictly via
   * RLS-checked `RunView` as `contextUser`, redacts PII before emitting search queries, and
   * returns seed nodes + already-linked record keys.
   */
  public async ExtractQueryContext(
    source: GraphContributorSourceRef,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<GraphContributorQueryContext | null> {
    if (!contextUser?.ID || !source.RecordID?.trim()) {
      return null;
    }
    const threadId = await this.resolveThreadId(source, contextUser, provider);
    if (!threadId) {
      return null;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const threadRes = await rv.RunView<
      Pick<MJInboxThreadEntity, 'ID' | 'AccountID' | 'Subject' | 'Snippet' | 'TriageSummary'>
    >(
      {
        EntityName: INBOX_THREADS_ENTITY,
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}'`,
        Fields: ['ID', 'AccountID', 'Subject', 'Snippet', 'TriageSummary'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    const thread = threadRes.Success ? threadRes.Results[0] : undefined;
    if (!thread) {
      return null;
    }
    if (await this.isThreadBlockedByNoCachePolicy(provider, contextUser, thread.AccountID)) {
      return null;
    }

    const [messages, links] = await Promise.all([
      this.loadRecentThreadMessages(rv, threadId, contextUser),
      this.loadExistingThreadLinks(rv, threadId, contextUser),
    ]);

    const rawTitle = (thread.Subject ?? '').trim() || 'Inbox Thread';
    const rawParts = [
      thread.TriageSummary?.trim() || '',
      thread.Snippet?.trim() || '',
      ...messages.map((m) => (m.BodyPlainText ?? '').trim()),
    ].filter((part) => part.length > 0);
    // Redact FULL text BEFORE truncating so boundary cuts never split an email/SSN/phone into an undetectable fragment.
    const [safeTitle, redactedParts] = await Promise.all([
      this.redactPiiText(rawTitle),
      Promise.all(rawParts.map((part) => this.redactPiiText(part))),
    ]);
    const safeExcerpt = redactedParts
      .map((p, idx) => (idx >= 2 ? p.slice(0, MAX_MESSAGE_SNIPPET_CHARS) : p))
      .join('\n')
      .slice(0, MAX_EXCERPT_CHARS);
    const semanticQuery = `${safeTitle} ${safeExcerpt}`.trim().slice(0, MAX_EXCERPT_CHARS);
    const lexicalQuery = this.buildLexicalQuery(safeTitle, safeExcerpt);

    const seedNodes: GraphNodeRef[] = [{ EntityName: INBOX_THREADS_ENTITY, RecordID: threadId }];
    const alreadyLinkedKeys: string[] = [];
    for (const link of links) {
      if (link.State !== 'Confirmed' && UUIDsEqual(link.ResolverID, SEMANTIC_SPAN_RESOLVER_ID)) continue;
      const entityName = link.TargetEntity?.trim();
      const recordId = link.TargetRecordID?.trim();
      if (!entityName || !recordId) continue;
      alreadyLinkedKeys.push(`${entityName.toLowerCase()}|${recordId.toLowerCase()}`);
      seedNodes.push({ EntityName: entityName, RecordID: recordId });
    }

    return {
      ContributorKey: this.ContributorKey,
      Source: { EntityName: INBOX_THREADS_ENTITY, RecordID: threadId },
      Title: safeTitle,
      SemanticQuery: semanticQuery,
      LexicalQuery: lexicalQuery,
      Excerpt: safeExcerpt,
      SeedNodes: seedNodes,
      AlreadyLinkedKeys: alreadyLinkedKeys,
    };
  }

  /**
   * Searches strictly `contextUser`'s own Inbox threads (enforced by Zero-Bypass Inbox RLS) for
   * prior discussions matching `query` while excluding the source thread itself.
   */
  public override async SearchOwnPrivateItems(
    query: GraphContributorQueryContext,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    maxResults: number,
  ): Promise<RelatedContextCandidate[]> {
    if (!contextUser?.ID || !provider.EntityByName(INBOX_THREADS_ENTITY)) {
      return [];
    }
    const terms = this.extractTerms(query.LexicalQuery || query.Title);
    if (terms.length === 0) {
      return [];
    }
    const limit = Math.max(1, Math.min(maxResults, MAX_OWN_THREAD_CANDIDATES));
    const predicates = terms
      .map((term) => {
        const esc = EscapeSQLString(term);
        return `(LOWER(COALESCE(Subject, '')) LIKE '%${esc}%' OR LOWER(COALESCE(Snippet, '')) LIKE '%${esc}%' OR LOWER(COALESCE(TriageSummary, '')) LIKE '%${esc}%')`;
      })
      .join(' OR ');

    const rv = RunView.FromMetadataProvider(provider);
    const cachedAccountIds = await this.loadCallerVerifiedCachedAccountIds(provider, contextUser);
    if (cachedAccountIds.Size === 0) {
      return [];
    }
    const cachedInclusionClause = ` AND AccountID IN (${[...cachedAccountIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;

    const res = await rv.RunView<
      Pick<MJInboxThreadEntity, 'ID' | 'AccountID' | 'Subject' | 'Snippet' | 'TriageSummary'>
    >(
      {
        EntityName: INBOX_THREADS_ENTITY,
        ExtraFilter: `(${predicates})${cachedInclusionClause}`,
        Fields: ['ID', 'AccountID', 'Subject', 'Snippet', 'TriageSummary'],
        OrderBy: 'LastMessageAt DESC',
        MaxRows: limit + 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
      return [];
    }

    const sourceIsThread = query.Source.EntityName.trim().toLowerCase() === INBOX_THREADS_ENTITY.toLowerCase();
    const candidates: RelatedContextCandidate[] = [];
    for (const row of res.Results) {
      if (!row.ID || (sourceIsThread && UUIDsEqual(row.ID, query.Source.RecordID))) {
        continue;
      }
      if (!row.AccountID || !cachedAccountIds.Has(row.AccountID)) {
        continue;
      }
      const title = await this.redactPiiText((row.Subject ?? '').trim() || 'Untitled Thread');
      const fullSnippetRedacted = await this.redactPiiText((row.TriageSummary ?? row.Snippet ?? '').trim());
      const snippet = fullSnippetRedacted.slice(0, MAX_MESSAGE_SNIPPET_CHARS);
      candidates.push({
        EntityName: INBOX_THREADS_ENTITY,
        RecordID: row.ID,
        Title: title,
        Snippet: snippet,
        SourceLane: 'ContributorPrivate',
        TargetKind: 'OwnPrivateItem',
        RawScore: OWN_THREAD_BASE_SCORE,
        ContributorKey: this.ContributorKey,
        EntityDisplayName: 'Inbox Thread',
        EntityIcon: 'fa-solid fa-envelope',
      });
      if (candidates.length >= limit) {
        break;
      }
    }
    return candidates;
  }

  private async loadCallerVerifiedCachedAccountIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
  ): Promise<UUIDSet> {
    const cachedIds = new UUIDSet();
    const rv = RunView.FromMetadataProvider(provider);
    const acctRes = await rv.RunView<Pick<MJInboxAccountEntity, 'ID'>>(
      {
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID'],
        ExtraFilter: '',
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!acctRes.Success || acctRes.Results.length === 0) {
      return cachedIds;
    }
    const candidateIds = acctRes.Results.map((a) => a.ID?.trim()).filter((id): id is string => Boolean(id));
    if (candidateIds.length === 0) {
      return cachedIds;
    }
    const policyMap = await ResolveAccountsEffectiveCachePolicies(provider, contextUser, candidateIds);
    for (const id of candidateIds) {
      if (!IsInboxNoCachePolicy(policyMap.Get(id))) {
        cachedIds.Add(id);
      }
    }
    return cachedIds;
  }

  private async isThreadBlockedByNoCachePolicy(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    accountId: string | null | undefined,
  ): Promise<boolean> {
    const effective = await ResolveAccountEffectiveCachePolicy(provider, contextUser, accountId);
    return IsInboxNoCachePolicy(effective);
  }

  private async resolveThreadId(
    source: GraphContributorSourceRef,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<string | null> {
    const lower = source.EntityName.trim().toLowerCase();
    if (lower === INBOX_THREADS_ENTITY.toLowerCase()) {
      return source.RecordID.trim();
    }
    if (lower !== INBOX_MESSAGES_ENTITY.toLowerCase()) {
      return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJInboxMessageEntity, 'ID' | 'ThreadID'>>(
      {
        EntityName: INBOX_MESSAGES_ENTITY,
        ExtraFilter: `ID = '${EscapeSQLString(source.RecordID.trim())}'`,
        Fields: ['ID', 'ThreadID'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    return res.Success ? res.Results[0]?.ThreadID?.trim() ?? null : null;
  }

  private async loadRecentThreadMessages(
    rv: RunView,
    threadId: string,
    contextUser: UserInfo,
  ): Promise<Array<Pick<MJInboxMessageEntity, 'ID' | 'Subject' | 'BodyPlainText'>>> {
    const res = await rv.RunView<Pick<MJInboxMessageEntity, 'ID' | 'Subject' | 'BodyPlainText'>>(
      {
        EntityName: INBOX_MESSAGES_ENTITY,
        ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
        Fields: ['ID', 'Subject', 'BodyPlainText'],
        OrderBy: 'SentAt DESC',
        MaxRows: MAX_CONTEXT_MESSAGES,
        ResultType: 'simple',
      },
      contextUser,
    );
    return res.Success && Array.isArray(res.Results) ? res.Results : [];
  }

  private async loadExistingThreadLinks(
    rv: RunView,
    threadId: string,
    contextUser: UserInfo,
  ): Promise<Array<Pick<MJInboxEntityLinkEntity, 'TargetEntity' | 'TargetRecordID' | 'State' | 'ResolverID'>>> {
    const res = await rv.RunView<Pick<MJInboxEntityLinkEntity, 'TargetEntity' | 'TargetRecordID' | 'State' | 'ResolverID'>>(
      {
        EntityName: INBOX_ENTITY_LINKS_ENTITY,
        ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}' AND State IN ('Confirmed', 'Active')`,
        Fields: ['TargetEntity', 'TargetRecordID', 'State', 'ResolverID'],
        ResultType: 'simple',
      },
      contextUser,
    );
    return res.Success && Array.isArray(res.Results) ? res.Results : [];
  }

  private async redactPiiText(text: string): Promise<string> {
    if (!text.trim()) {
      return '';
    }
    try {
      const redacted = await this.piiEngine.Redact(text, { Mode: 'redact' });
      return redacted.RedactedText;
    } catch {
      // Fail-safe O(n) linear fallback (zero regex backtracking / ReDoS).
      return text
        .split(/(\s+)/)
        .map((token) => {
          const at = token.indexOf('@');
          if (at > 0 && at < token.length - 3 && token.indexOf('.', at + 1) > at + 1) {
            return '[REDACTED_EMAIL]';
          }
          return token;
        })
        .join('')
        .replace(/\b\d{3}[-.\s]\d{2,3}[-.\s]\d{4}\b/g, '[REDACTED_NUMBER]');
    }
  }

  private buildLexicalQuery(title: string, excerpt: string): string {
    return this.extractTerms(`${title} ${excerpt}`).join(' ');
  }

  private extractTerms(text: string): string[] {
    const stopWords = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was', 'were', 'you', 'your', 'our', 'about', 'please', 'thanks', 'hello', 'redacted']);
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const token of text.toLowerCase().split(/[^a-z0-9_-]+/i)) {
      if (token.length < MIN_LEXICAL_TERM_LEN || stopWords.has(token) || seen.has(token)) {
        continue;
      }
      seen.add(token);
      unique.push(token);
      if (unique.length >= MAX_LEXICAL_TERMS) {
        break;
      }
    }
    return unique;
  }
}

/** Registers {@link InboxGraphContributor} into {@link GraphContributorRegistry}. */
export function RegisterInboxGraphContributor(): void {
  if (!GraphContributorRegistry.Instance.GetContributor('Inbox')) {
    GraphContributorRegistry.Instance.RegisterContributor(new InboxGraphContributor());
  }
}
