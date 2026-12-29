import type { InboxEntityLinkModel, InboxMentionVisualCategory } from '../types/inbox-models.js';

export interface InboxMentionDecoration {
  Category: InboxMentionVisualCategory;
  Verification: 'verified' | 'suggested';
  IconClass: string;
  BadgeTone: 'entity' | 'document' | 'warning';
  TargetTypeLabel: string;
  VerificationLabel: string;
  AccessibleLabel: string;
}

/** Keep the same meaning across plain text, formatted chat, isolated email and the preview. */
export function ResolveInboxMentionDecoration(link: InboxEntityLinkModel): InboxMentionDecoration {
  const category = link.VisualCategory ?? inferCategory(link);
  const suggested = link.State !== 'Confirmed' && (link.IsAIMatched || link.SourceOrigin === 'SemanticSpan');
  const score = link.Confidence;
  const confidence = score != null && Number.isFinite(score) && score >= 0 && score <= 1
    ? ` · ${Math.round(score * 100)}%` : '';
  const verification = suggested ? 'AI Matched' + confidence : link.State === 'Confirmed' ? 'Confirmed ✓' : 'Verified T0';
  const [icon, label] = iconAndLabel(link, category);
  const target = link.TargetTypeLabel?.trim() || label;
  return {
    Category: category,
    Verification: suggested ? 'suggested' : 'verified',
    IconClass: icon,
    BadgeTone: category === 'DocumentOrPolicy' ? 'document' : category === 'SimilarOrCommitment' ? 'warning' : 'entity',
    TargetTypeLabel: target,
    VerificationLabel: verification,
    AccessibleLabel: [link.MatchedText || link.DisplayName, target, verification].join(' · '),
  };
}

function inferCategory(link: InboxEntityLinkModel): InboxMentionVisualCategory {
  if (['SimilarIssue', 'PriorCommitment'].includes(link.RelationType ?? '')) return 'SimilarOrCommitment';
  if (['Artifact', 'TrackedFile', 'ExternalStorageFile', 'CanonConcept'].includes(link.TargetKind ?? '') ||
      ['GoverningPolicy', 'ReferencedDocument'].includes(link.RelationType ?? '') ||
      /^MJ: (Files|Artifacts)$/i.test(link.EntityName)) return 'DocumentOrPolicy';
  return 'EntityRecord';
}

function iconAndLabel(link: InboxEntityLinkModel, category: InboxMentionVisualCategory): [string, string] {
  if (category === 'SimilarOrCommitment') {
    return link.RelationType === 'PriorCommitment'
      ? ['fa-solid fa-clock-rotate-left', 'Prior Commitment'] : ['fa-solid fa-triangle-exclamation', 'Similar Issue'];
  }
  if (category === 'DocumentOrPolicy') {
    if (link.TargetKind === 'CanonConcept' || link.RelationType === 'GoverningPolicy') {
      return ['fa-solid fa-book-bookmark', 'Canon Policy'];
    }
    if (/dropbox/i.test([link.TargetTypeLabel, link.TargetIcon, link.StoragePath].join(' '))) {
      return ['fa-brands fa-dropbox', 'Dropbox File'];
    }
    return ['fa-regular fa-file-lines', link.TargetKind === 'ExternalStorageFile' ? 'Storage File' : 'MJ Doc'];
  }
  const icon = link.TargetIcon?.trim();
  if (icon && /^fa-(solid|regular|brands) fa-[a-z0-9-]+$/.test(icon)) return [icon, 'Entity Record'];
  if (/people|contacts?|users?/i.test(link.EntityName)) return ['fa-solid fa-address-card', 'Entity Record'];
  if (/companies|organizations?|accounts?/i.test(link.EntityName)) return ['fa-solid fa-building', 'Entity Record'];
  return ['fa-solid fa-link', 'Entity Record'];
}
