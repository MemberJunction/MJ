import type { IMetadataProvider } from '@memberjunction/core';
import { EvaluatePersonalGraphAgentBinding, type RelatedContextCandidate } from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DefaultSemanticSpanExecutor, VerifySemanticSpans } from '../ai/semantic-span-decision.js';
import { ExtractSemanticSpans } from '../ai/semantic-span-extraction.js';
import { CreateTextQuoteAnchor, VerifyTextQuoteAnchor, type InboxRecipient } from '../crypto/inbox-crypto.js';
import type { InboxPrincipalContext } from './base-agent-extension.js';
import {
  BaseInboxEntityResolver, type DeterministicEntityTarget, type DeterministicT0BatchCache,
  type InboxEntityResolutionContext, type InboxResolverSender, type InlineEntityLinkDraft,
} from './base-entity-resolver.js';
import {
  IsSemanticPrincipal, IsSemanticTargetRejected, MaterializeSemanticTarget, UniversalSemanticMentionRecall,
} from './semantic-mention-recall.js';
import {
  ParseSemanticSpanConfiguration, type SemanticMentionRecall, type SemanticPhrase,
  type SemanticSpanExecutor, type SemanticVerificationCandidate,
} from './semantic-span-types.js';

function identity(candidate: RelatedContextCandidate): string {
  if (candidate.TargetKind === 'ExternalStorageFile' && candidate.StorageAccountID) {
    return NormalizeUUID(candidate.StorageAccountID) + ':' + (candidate.StorageObjectID ?? candidate.StoragePath);
  }
  const record = IsValidUUID(candidate.RecordID) ? NormalizeUUID(candidate.RecordID) : candidate.RecordID;
  return NormalizeUUID(candidate.EntityID) + ':' + record;
}

/** Stateless across registry lookups. All identity, configuration and suppression state stays per message. */
@RegisterClass(BaseInboxEntityResolver, 'SemanticSpan')
export class SemanticSpanEntityResolver extends BaseInboxEntityResolver {
  public readonly DriverClass = 'SemanticSpan';
  public readonly RequiresAI = true;

  public constructor(
    private readonly executor: SemanticSpanExecutor = new DefaultSemanticSpanExecutor(),
    private readonly recall: SemanticMentionRecall = new UniversalSemanticMentionRecall(),
  ) { super(); }

  public override async ResolveCandidates(
    provider: IMetadataProvider, principal: InboxPrincipalContext, canonicalText: string, secret: string,
    _participants: readonly InboxRecipient[], _targets?: readonly DeterministicEntityTarget[],
    _batchCache?: DeterministicT0BatchCache, _sender?: InboxResolverSender | null, context?: InboxEntityResolutionContext,
  ): Promise<InlineEntityLinkDraft[]> {
    if (!context?.SemanticAIAllowed || !context.MessageID || !context.ThreadID || !secret ||
        !IsSemanticPrincipal(principal) || context.CancellationToken?.aborted ||
        !ParseSemanticSpanConfiguration(context.Configuration)) return [];
    const { ContextUser } = principal;
    if (!(await EvaluatePersonalGraphAgentBinding(provider, ContextUser, 'read')).Allowed) return [];
    const { Configuration, ExistingLinks, CancellationToken } = context;
    const { Phrases, Message } = await ExtractSemanticSpans({
      Provider: provider, ContextUser, CanonicalText: canonicalText, ExistingLinks,
      Configuration, Executor: this.executor, CancellationToken,
    });
    if (!Phrases.length || CancellationToken?.aborted) return [];
    const groups = await Promise.all(Phrases.map(phrase => this.shortlist(provider, principal, phrase, context)));
    const Candidates: SemanticVerificationCandidate[] = groups.flat().map((entry, index) => ({
      ...entry, CandidateKey: 'c' + index,
    }));
    const results = await VerifySemanticSpans({
      Provider: provider, ContextUser, Message, ThreadHistory: context.ThreadHistory ?? [], Candidates,
    }, this.executor, CancellationToken);
    const drafts: InlineEntityLinkDraft[] = [];
    const byKey = new Map(Candidates.map(item => [item.CandidateKey, item]));
    for (const { CandidateKey, Confidence, SemanticSpan } of results) {
      if (CancellationToken?.aborted) return [];
      const item = byKey.get(CandidateKey);
      if (!item) continue;
      const { StartOffset, EndOffset, Exact } = item.Phrase;
      const Anchor = CreateTextQuoteAnchor(canonicalText, StartOffset, EndOffset, secret);
      if (Anchor.Exact !== Exact || !VerifyTextQuoteAnchor(Anchor, canonicalText, secret)) continue;
      const target = await MaterializeSemanticTarget(provider, principal, item.Candidate);
      if (!target?.EntityID || !target.RecordID || (target.TargetKind === 'ExternalStorageFile' &&
          await IsSemanticTargetRejected(provider, principal, target.EntityID, target.RecordID, context.ThreadID))) continue;
      drafts.push({
        TargetEntityID: target.EntityID, TargetEntityName: target.EntityName,
        TargetRecordID: target.RecordID, TargetDisplayName: target.Title,
        ResolverDriverClass: this.DriverClass, PreferredState: 'Active', Confidence, SemanticSpan,
        Anchor: { ...Anchor, SemanticSpan },
      });
    }
    return CancellationToken?.aborted ? [] : drafts;
  }

  private async shortlist(
    provider: IMetadataProvider, principal: InboxPrincipalContext, phrase: SemanticPhrase,
    context: InboxEntityResolutionContext,
  ): Promise<Array<Pick<SemanticVerificationCandidate, 'Phrase' | 'Candidate'>>> {
    const source = { EntityName: 'MJ: Inbox Threads', RecordID: context.ThreadID };
    const hits = await this.recall.Recall(provider, principal.ContextUser, source, phrase, context.CancellationToken, context.Configuration);
    const choices = new Map<string, RelatedContextCandidate>();
    const { Configuration } = context;
    for (const hit of [...hits].sort((a, b) => b.RawScore - a.RawScore)) {
      if (context.CancellationToken?.aborted) return [];
      if (!hit.EntityID || (!hit.RecordID && hit.TargetKind !== 'ExternalStorageFile')) continue;
      if (!Configuration.IncludeStorage && (hit.TargetKind === 'TrackedFile' || hit.TargetKind === 'ExternalStorageFile')) continue;
      if (!Configuration.IncludeGovernedConcepts && hit.TargetKind === 'CanonConcept') continue;
      if (hit.EntityName === 'MJ: Inbox Messages' && UUIDsEqual(hit.RecordID, context.MessageID)) continue;
      if (hit.EntityName === source.EntityName && UUIDsEqual(hit.RecordID, source.RecordID)) continue;
      const key = identity(hit);
      if (choices.has(key)) continue;
      if (hit.RecordID && await IsSemanticTargetRejected(provider, principal, hit.EntityID, hit.RecordID, source.RecordID)) continue;
      choices.set(key, hit);
      if (choices.size >= Configuration.MaxCandidatesPerPhrase) break;
    }
    return Array.from(choices.values(), Candidate => ({ Phrase: phrase, Candidate }));
  }
}
