import type { ConfirmRelatedContextInput, RelatedContextTargetKind } from '@memberjunction/core-entities';
import type { InboxHovercardModel, InboxMentionPresentation } from '@memberjunction/inbox-core';

type SemanticRelation = NonNullable<ConfirmRelatedContextInput['EdgeTypeName']>;
export type GraphMentionPresentation = InboxMentionPresentation<RelatedContextTargetKind, SemanticRelation>;

const targetKinds: readonly RelatedContextTargetKind[] = [
  'CanonConcept', 'SharedGraphConcept', 'EntityRecord', 'Artifact', 'TrackedFile',
  'ExternalStorageFile', 'PersonalMemory', 'OwnPrivateItem',
];
const relations: readonly SemanticRelation[] = [
  'SameCustomer', 'ConfirmedRelated', 'ReferencedDocument', 'GoverningPolicy', 'SimilarIssue', 'PriorCommitment',
];

/** Allowlist the public presentation projection. Never spread arbitrary wire keys onto an authorized model. */
export function ParseInboxMention(value: GraphMentionPresentation): GraphMentionPresentation {
  const result: GraphMentionPresentation = {};
  if (value.SourceOrigin === 'SemanticSpan' || value.SourceOrigin === 'DeterministicT0') {
    result.SourceOrigin = value.SourceOrigin;
  }
  if (value.VisualCategory === 'EntityRecord' || value.VisualCategory === 'DocumentOrPolicy' ||
      value.VisualCategory === 'SimilarOrCommitment') {
    result.VisualCategory = value.VisualCategory;
  }
  if (value.TargetKind && targetKinds.includes(value.TargetKind)) result.TargetKind = value.TargetKind;
  if (value.RelationType && relations.includes(value.RelationType)) result.RelationType = value.RelationType;
  for (const key of ['IsConfirmed', 'IsAIMatched'] as const) {
    if (typeof value[key] === 'boolean') result[key] = value[key];
  }
  for (const key of ['Rationale', 'TargetTypeLabel', 'StorageAccountID', 'StorageObjectID', 'StoragePath'] as const) {
    if (typeof value[key] === 'string' || value[key] === null) result[key] = value[key];
  }
  if (value.TargetIcon === null || (typeof value.TargetIcon === 'string' &&
      /^(?:(?:fa|fas|far|fab|fa-solid|fa-regular|fa-brands) )?fa-[a-z0-9-]+$/.test(value.TargetIcon))) {
    result.TargetIcon = value.TargetIcon;
  }
  return result;
}

/** Keep verified occurrence data separate from the live target fields. */
export function ParseInboxHovercardFields(
  raw: Record<string, string | number | boolean | null | (GraphMentionPresentation & { LinkID?: string })>,
): GraphMentionPresentation & Pick<InboxHovercardModel, 'LinkID' | 'Fields'> {
  const { Mention, ...rest } = raw;
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (value != null && typeof value !== 'object') fields[key] = String(value);
  }
  if (!Mention || typeof Mention !== 'object' || Array.isArray(Mention)) return { Fields: fields };
  return {
    ...ParseInboxMention(Mention),
    LinkID: typeof Mention.LinkID === 'string' ? Mention.LinkID : undefined,
    Fields: fields,
  };
}
