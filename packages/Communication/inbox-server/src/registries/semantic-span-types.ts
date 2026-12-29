import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
  ConfirmRelatedContextInput, GraphContributorSourceRef, RelatedContextCandidate,
  RelatedContextItem, RelatedContextRelationType, RelatedContextTargetKind,
} from '@memberjunction/core-entities';

export type SemanticSpanIntent = 'EntityRecord' | 'Document' | 'Policy' | 'SimilarIssue' | 'Commitment';
export type SemanticSpanRelation = NonNullable<ConfirmRelatedContextInput['EdgeTypeName']>;
export type SemanticVisualCategory = 'EntityRecord' | 'DocumentOrPolicy' | 'SimilarOrCommitment';
export type SemanticEvidenceKind =
  | 'RecordIdentity' | 'DocumentReference' | 'PolicyApplicability' | 'IssueSimilarity' | 'PriorAgreement';

export interface SemanticSpanMetadataV1 {
  readonly Version: 1;
  readonly TargetKind: RelatedContextTargetKind;
  readonly RelationType: SemanticSpanRelation;
  readonly EvidenceKind: SemanticEvidenceKind;
  readonly Rationale?: string | null;
  readonly SourceLanes?: RelatedContextItem['SourceLanes'];
}

export const SemanticRelationEvidence: Readonly<Record<SemanticSpanRelation, Required<Pick<SemanticSpanMetadataV1, 'EvidenceKind' | 'Rationale'>>>> = {
  SameCustomer: { EvidenceKind: 'RecordIdentity', Rationale: 'The customer named here matches this account.' },
  ConfirmedRelated: { EvidenceKind: 'RecordIdentity', Rationale: 'This record matches the reference in the message.' },
  ReferencedDocument: { EvidenceKind: 'DocumentReference', Rationale: 'This document matches the title or topic mentioned here.' },
  GoverningPolicy: { EvidenceKind: 'PolicyApplicability', Rationale: 'This policy applies to the situation described here.' },
  SimilarIssue: { EvidenceKind: 'IssueSimilarity', Rationale: 'An earlier issue describes a similar problem.' },
  PriorCommitment: { EvidenceKind: 'PriorAgreement', Rationale: 'This follows up on a previous agreement.' },
};

export function AllowedSemanticRelations(kind: RelatedContextTargetKind): SemanticSpanRelation[] {
  switch (kind) {
    case 'TrackedFile':
    case 'Artifact':
    case 'ExternalStorageFile': return ['ReferencedDocument'];
    case 'CanonConcept': return ['GoverningPolicy'];
    case 'EntityRecord': return ['SameCustomer', 'ConfirmedRelated', 'SimilarIssue', 'PriorCommitment'];
    case 'SharedGraphConcept':
    case 'OwnPrivateItem':
    case 'PersonalMemory': return ['SimilarIssue', 'PriorCommitment', 'ConfirmedRelated'];
    default: return [];
  }
}

export function DeriveSemanticVisualCategory(
  relationType: SemanticSpanRelation, targetKind: RelatedContextTargetKind,
): SemanticVisualCategory {
  if (relationType === 'SimilarIssue' || relationType === 'PriorCommitment') return 'SimilarOrCommitment';
  if (relationType === 'ReferencedDocument' || relationType === 'GoverningPolicy' ||
      ['Artifact', 'TrackedFile', 'ExternalStorageFile', 'CanonConcept'].includes(targetKind)) return 'DocumentOrPolicy';
  return 'EntityRecord';
}

export interface SemanticSpanConfiguration {
  readonly ExtractionMode: 'DecisionSelection';
  readonly MaxPhrasesPerMessage: number;
  readonly MaxCandidatesPerPhrase: number;
  readonly RequireLiveReadAccess: boolean;
  readonly IncludeStorage: boolean;
  readonly IncludeGovernedConcepts: boolean;
}

export interface ExtractedSemanticPhrase {
  readonly Exact: string;
  readonly Intent: SemanticSpanIntent;
  readonly Confidence: number;
  /** Zero-based occurrence in the scrubbed message. Omission requires an unambiguous match. */
  readonly Occurrence?: number;
}

export interface SemanticPhrase extends ExtractedSemanticPhrase {
  readonly StartOffset: number;
  readonly EndOffset: number;
}

export interface SemanticExtractionInput {
  readonly Provider: IMetadataProvider;
  readonly ContextUser: UserInfo;
  readonly Message: string;
  readonly Candidates: readonly SemanticPhrase[];
}

export interface SemanticVerificationCandidate {
  readonly CandidateKey: string;
  readonly Phrase: SemanticPhrase;
  readonly Candidate: RelatedContextCandidate;
}

export interface SemanticVerificationInput {
  readonly Provider: IMetadataProvider;
  readonly ContextUser: UserInfo;
  readonly Message: string;
  readonly ThreadHistory: readonly string[];
  readonly Candidates: readonly SemanticVerificationCandidate[];
}

export interface SemanticVerificationResult {
  readonly CandidateKey: string;
  readonly RelationType: RelatedContextRelationType;
  readonly Confidence: number;
  readonly EvidenceKind?: SemanticEvidenceKind;
}

export interface SemanticSpanExecutor {
  Extract(input: SemanticExtractionInput, signal?: AbortSignal): Promise<readonly ExtractedSemanticPhrase[]>;
  Verify(input: SemanticVerificationInput, signal?: AbortSignal): Promise<readonly SemanticVerificationResult[]>;
}

export interface SemanticMentionRecall {
  Recall(
    provider: IMetadataProvider, user: UserInfo, source: GraphContributorSourceRef, phrase: SemanticPhrase,
    signal?: AbortSignal, configuration?: SemanticSpanConfiguration,
  ): Promise<readonly RelatedContextCandidate[]>;
}

/** Fail closed on malformed resolver rows and on attempts to bypass live authorization. */
export function ParseSemanticSpanConfiguration(raw: unknown): SemanticSpanConfiguration | null {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!raw || typeof raw !== 'object' ||
      !('ExtractionMode' in raw) || raw.ExtractionMode !== 'DecisionSelection' ||
      !('RequireLiveReadAccess' in raw) || raw.RequireLiveReadAccess !== true ||
      !('IncludeStorage' in raw) || typeof raw.IncludeStorage !== 'boolean' ||
      !('IncludeGovernedConcepts' in raw) || typeof raw.IncludeGovernedConcepts !== 'boolean' ||
      !('MaxPhrasesPerMessage' in raw) || !('MaxCandidatesPerPhrase' in raw)) return null;

  const { MaxPhrasesPerMessage, MaxCandidatesPerPhrase } = raw;
  // Match the shipped visual-density budget and bound each verification batch to 6 × 3 questions.
  if (typeof MaxPhrasesPerMessage !== 'number' || !Number.isInteger(MaxPhrasesPerMessage) ||
      MaxPhrasesPerMessage < 1 || MaxPhrasesPerMessage > 6 ||
      typeof MaxCandidatesPerPhrase !== 'number' || !Number.isInteger(MaxCandidatesPerPhrase) ||
      MaxCandidatesPerPhrase < 1 || MaxCandidatesPerPhrase > 3) return null;
  return {
    ExtractionMode: raw.ExtractionMode, MaxPhrasesPerMessage, MaxCandidatesPerPhrase,
    RequireLiveReadAccess: true, IncludeStorage: raw.IncludeStorage, IncludeGovernedConcepts: raw.IncludeGovernedConcepts,
  };
}

/** Permanent declarative resolver key. Joined labels alone are insufficient for write authorization. */
export const SEMANTIC_SPAN_RESOLVER_ID = 'F47A5166-58E5-4C70-9510-3BF4D9F9EB26';
