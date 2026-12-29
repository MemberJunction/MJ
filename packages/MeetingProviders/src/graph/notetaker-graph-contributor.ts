/**
 * @fileoverview Contributor #2 to MJ's generalized Graph Engine: Notetaker & Meeting Transcripts.
 *
 * Registers Notetaker private entities (`MJ: Notetaker Sessions`, `MJ: Notetaker Recording Shards`,
 * `MJ: Notetaker Session Participants`) into the Personal Graph private-entity registry, attaches
 * {@link NotetakerEdgeProvider} to user-scoped graphs, extracts PII-scrubbed query context from
 * meeting scratchpads and transcript segments, and searches strictly `contextUser`'s own prior
 * Notetaker sessions.
 *
 * @module @memberjunction/meeting-providers
 */

import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  BaseGraphContributor,
  GraphContributorRegistry,
  type GraphContributorQueryContext,
  type GraphContributorSourceRef,
  type GraphNodeRef,
  type MJNotetakerSessionEntityType,
  type MJTranscriptSegmentEntityType,
  type RelatedContextCandidate,
} from '@memberjunction/core-entities';
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { NotetakerEdgeProvider } from './notetaker-edge-provider.js';

const NOTETAKER_SESSIONS_ENTITY = 'MJ: Notetaker Sessions';
const NOTETAKER_SHARDS_ENTITY = 'MJ: Notetaker Recording Shards';
const NOTETAKER_PARTICIPANTS_ENTITY = 'MJ: Notetaker Session Participants';
const TRANSCRIPT_SEGMENTS_ENTITY = 'MJ: Transcript Segments';
const TRANSCRIPTS_ENTITY = 'MJ: Transcripts';

const MAX_TRANSCRIPT_SEGMENTS = 16; // Opening/recent transcript turns sampled for meeting query context
const MAX_EXCERPT_CHARS = 1200; // Total source excerpt ceiling forwarded to Stage 2 Decision Model
const MAX_SNIPPET_CHARS = 280; // Concise candidate snippet ceiling
const MAX_LEXICAL_TERMS = 8; // Keyword tokens extracted for lexical recall over caller's own sessions
const MIN_LEXICAL_TERM_LEN = 3; // Ignores 1-2 character noise tokens
const MAX_OWN_SESSION_CANDIDATES = 10; // Bounded Stage 1 recall pool from caller's own Notetaker sessions
const OWN_SESSION_BASE_SCORE = 0.65; // Baseline Stage 1 score prior to Decision Model classification
const NOTETAKER_PROVIDER_SEQUENCE = 20; // Runs after built-in InboxEntityLinkEdgeProvider (Sequence 10)

/**
 * Notetaker & Meeting Transcripts plugin for MJ's generalized Graph Engine (`BaseGraphContributor`).
 */
@RegisterClass(BaseGraphContributor, 'Notetaker')
export class NotetakerGraphContributor extends BaseGraphContributor {
  public readonly ContributorKey = 'Notetaker';
  public readonly SourceEntityNames = [NOTETAKER_SESSIONS_ENTITY] as const;
  public override readonly PrivateEntityNames = [
    NOTETAKER_SESSIONS_ENTITY,
    NOTETAKER_SHARDS_ENTITY,
    NOTETAKER_PARTICIPANTS_ENTITY,
  ] as const;
  public override readonly DerivedEdgeProvider = {
    DriverClass: 'NotetakerEdgeProvider',
    Name: 'Personal Notetaker Session Links',
    Description: 'Projects user-owned Notetaker session links to host records and transcripts as derived outbound edges.',
    DefaultConfiguration: { EdgeType: 'Mentions' },
    Sequence: NOTETAKER_PROVIDER_SEQUENCE,
    Required: false,
  };

  private readonly piiEngine = new PIIProtectionEngine();

  /**
   * Loads the caller's Notetaker session + optional transcript segments strictly via RLS-checked
   * `RunView` as `contextUser`, scrubs PII, and emits seed nodes + already-linked keys.
   */
  public async ExtractQueryContext(
    source: GraphContributorSourceRef,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<GraphContributorQueryContext | null> {
    if (
      !contextUser?.ID ||
      !source.RecordID?.trim() ||
      source.EntityName.trim().toLowerCase() !== NOTETAKER_SESSIONS_ENTITY.toLowerCase() ||
      !provider.EntityByName(NOTETAKER_SESSIONS_ENTITY)
    ) {
      return null;
    }
    const sessionId = source.RecordID.trim();
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<
      Pick<
        MJNotetakerSessionEntityType,
        'ID' | 'Title' | 'OwnerUserID' | 'HostEntity' | 'HostRecordID' | 'TranscriptID' | 'ScratchpadMarkdown'
      >
    >(
      {
        EntityName: NOTETAKER_SESSIONS_ENTITY,
        ExtraFilter: `ID = '${EscapeSQLString(sessionId)}' AND OwnerUserID = '${EscapeSQLString(contextUser.ID)}'`,
        Fields: ['ID', 'Title', 'OwnerUserID', 'HostEntity', 'HostRecordID', 'TranscriptID', 'ScratchpadMarkdown'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    const session = res.Success ? res.Results[0] : undefined;
    if (!session || !UUIDsEqual(session.OwnerUserID, contextUser.ID)) {
      return null;
    }

    const transcriptText = session.TranscriptID
      ? await this.loadTranscriptExcerpt(rv, session.TranscriptID, contextUser, provider)
      : '';
    const rawTitle = (session.Title ?? '').trim() || 'Notetaker Session';
    const rawExcerptFull = [session.ScratchpadMarkdown?.trim() || '', transcriptText]
      .filter((s) => s.length > 0)
      .join('\n');

    // Redact FULL text BEFORE truncating so boundary cuts cannot split PII tokens into undetectable fragments.
    const [safeTitle, safeExcerptFull] = await Promise.all([
      this.redactPiiText(rawTitle),
      this.redactPiiText(rawExcerptFull),
    ]);
    const safeExcerpt = safeExcerptFull.slice(0, MAX_EXCERPT_CHARS);
    const semanticQuery = `${safeTitle} ${safeExcerpt}`.trim().slice(0, MAX_EXCERPT_CHARS);
    const lexicalQuery = this.extractTerms(semanticQuery).join(' ');

    const seedNodes: GraphNodeRef[] = [{ EntityName: NOTETAKER_SESSIONS_ENTITY, RecordID: sessionId }];
    const alreadyLinkedKeys: string[] = [];
    if (session.HostEntity?.trim() && session.HostRecordID?.trim()) {
      const ent = session.HostEntity.trim();
      const rec = session.HostRecordID.trim();
      seedNodes.push({ EntityName: ent, RecordID: rec });
      alreadyLinkedKeys.push(`${ent.toLowerCase()}|${rec.toLowerCase()}`);
    }
    if (session.TranscriptID?.trim()) {
      alreadyLinkedKeys.push(`${TRANSCRIPTS_ENTITY.toLowerCase()}|${session.TranscriptID.trim().toLowerCase()}`);
    }

    return {
      ContributorKey: this.ContributorKey,
      Source: { EntityName: NOTETAKER_SESSIONS_ENTITY, RecordID: sessionId },
      Title: safeTitle,
      SemanticQuery: semanticQuery,
      LexicalQuery: lexicalQuery,
      Excerpt: safeExcerpt,
      SeedNodes: seedNodes,
      AlreadyLinkedKeys: alreadyLinkedKeys,
    };
  }

  /**
   * Searches strictly `contextUser`'s own prior Notetaker sessions (`OwnerUserID = contextUser.ID`)
   * for related meetings, prior commitments, or recurring customer issues.
   */
  public override async SearchOwnPrivateItems(
    query: GraphContributorQueryContext,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    maxResults: number,
  ): Promise<RelatedContextCandidate[]> {
    if (!contextUser?.ID || !provider.EntityByName(NOTETAKER_SESSIONS_ENTITY)) {
      return [];
    }
    const terms = this.extractTerms(query.LexicalQuery || query.Title);
    if (terms.length === 0) {
      return [];
    }
    const limit = Math.max(1, Math.min(maxResults, MAX_OWN_SESSION_CANDIDATES));
    const predicates = terms
      .map((term) => {
        const esc = EscapeSQLString(term);
        return `(LOWER(COALESCE(Title, '')) LIKE '%${esc}%' OR LOWER(COALESCE(ScratchpadMarkdown, '')) LIKE '%${esc}%')`;
      })
      .join(' OR ');

    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<
      Pick<MJNotetakerSessionEntityType, 'ID' | 'Title' | 'ScratchpadMarkdown' | 'OwnerUserID'>
    >(
      {
        EntityName: NOTETAKER_SESSIONS_ENTITY,
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(contextUser.ID)}' AND Status <> 'Cancelled' AND (${predicates})`,
        Fields: ['ID', 'Title', 'ScratchpadMarkdown', 'OwnerUserID'],
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: limit + 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
      return [];
    }

    const sourceIsSession = query.Source.EntityName.trim().toLowerCase() === NOTETAKER_SESSIONS_ENTITY.toLowerCase();
    const candidates: RelatedContextCandidate[] = [];
    for (const row of res.Results) {
      if (!row.ID || !UUIDsEqual(row.OwnerUserID, contextUser.ID)) {
        continue;
      }
      if (sourceIsSession && UUIDsEqual(row.ID, query.Source.RecordID)) {
        continue;
      }
      const title = await this.redactPiiText((row.Title ?? '').trim() || 'Meeting Note');
      const fullSnippetRedacted = await this.redactPiiText((row.ScratchpadMarkdown ?? '').trim());
      const snippet = fullSnippetRedacted.slice(0, MAX_SNIPPET_CHARS);
      candidates.push({
        EntityName: NOTETAKER_SESSIONS_ENTITY,
        RecordID: row.ID,
        Title: title,
        Snippet: snippet,
        SourceLane: 'ContributorPrivate',
        TargetKind: 'OwnPrivateItem',
        RawScore: OWN_SESSION_BASE_SCORE,
        ContributorKey: this.ContributorKey,
        EntityDisplayName: 'Notetaker Session',
        EntityIcon: 'fa-solid fa-microphone-lines',
      });
      if (candidates.length >= limit) {
        break;
      }
    }
    return candidates;
  }

  private async loadTranscriptExcerpt(
    rv: RunView,
    transcriptId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
  ): Promise<string> {
    if (!provider.EntityByName(TRANSCRIPT_SEGMENTS_ENTITY)) {
      return '';
    }
    const res = await rv.RunView<Pick<MJTranscriptSegmentEntityType, 'Text'>>(
      {
        EntityName: TRANSCRIPT_SEGMENTS_ENTITY,
        ExtraFilter: `TranscriptID = '${EscapeSQLString(transcriptId)}'`,
        Fields: ['Text'],
        OrderBy: 'Sequence ASC',
        MaxRows: MAX_TRANSCRIPT_SEGMENTS,
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
      return '';
    }
    return res.Results.map((s) => (s.Text ?? '').trim()).filter(Boolean).join(' ');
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

  private extractTerms(text: string): string[] {
    const stopWords = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was', 'were', 'meeting', 'notes', 'call', 'redacted']);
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

/** Registers {@link NotetakerGraphContributor} and retains {@link NotetakerEdgeProvider}. */
export function RegisterNotetakerGraphContributor(): void {
  void NotetakerEdgeProvider;
  if (!GraphContributorRegistry.Instance.GetContributor('Notetaker')) {
    GraphContributorRegistry.Instance.RegisterContributor(new NotetakerGraphContributor());
  }
}
