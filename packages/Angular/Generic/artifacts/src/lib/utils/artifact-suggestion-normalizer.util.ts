/**
 * Thin Angular-layer adapter delegating pure suggestion normalization & canonical
 * builders to `@memberjunction/artifacts-core` (L0) while retaining MJ entity helpers
 * (`ReadArtifactVersionConfigurationSafe`, `UpsertArtifactSuggestionInVersionConfiguration`).
 */

import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import {
  BuildCanonicalDocumentSuggestionRecord as CoreBuildCanonicalDocumentSuggestionRecord,
  BuildCanonicalSlideSuggestionRecord as CoreBuildCanonicalSlideSuggestionRecord,
  BuildCanonicalSpreadsheetSuggestionRecord as CoreBuildCanonicalSpreadsheetSuggestionRecord,
  MergeConfigurationSuggestions as CoreMergeConfigurationSuggestions,
  NormalizeArtifactSuggestionStatus as CoreNormalizeArtifactSuggestionStatus,
  NormalizeDocumentSuggestion as CoreNormalizeDocumentSuggestion,
  NormalizeSlideSuggestion as CoreNormalizeSlideSuggestion,
  NormalizeSpreadsheetSuggestion as CoreNormalizeSpreadsheetSuggestion,
  ParseSuggestionsFromConfiguration as CoreParseSuggestionsFromConfiguration,
  type ArtifactConfigurationWithSuggestions as CoreArtifactConfigurationWithSuggestions,
  type ArtifactSuggestionAnchor as CoreArtifactSuggestionAnchor,
  type ArtifactSuggestionDomain as CoreArtifactSuggestionDomain,
  type ArtifactSuggestionRecord as CoreArtifactSuggestionRecord,
  type ArtifactSuggestionStatus as CoreArtifactSuggestionStatus,
  type NormalizedSlideSuggestion as CoreNormalizedSlideSuggestion,
  type NormalizedSpreadsheetSuggestion as CoreNormalizedSpreadsheetSuggestion,
} from '@memberjunction/artifacts-core';

export type ArtifactSuggestionDomain = CoreArtifactSuggestionDomain;
export type ArtifactSuggestionStatus = CoreArtifactSuggestionStatus;
export type ArtifactSuggestionAnchor = CoreArtifactSuggestionAnchor;
export type ArtifactSuggestionRecord = CoreArtifactSuggestionRecord;
export type ArtifactConfigurationWithSuggestions = CoreArtifactConfigurationWithSuggestions;
export type NormalizedSpreadsheetSuggestion = CoreNormalizedSpreadsheetSuggestion;
export type NormalizedSlideSuggestion = CoreNormalizedSlideSuggestion;

export const NormalizeArtifactSuggestionStatus = CoreNormalizeArtifactSuggestionStatus;
export const ParseSuggestionsFromConfiguration = CoreParseSuggestionsFromConfiguration;
export const MergeConfigurationSuggestions = CoreMergeConfigurationSuggestions;
export const NormalizeDocumentSuggestion = CoreNormalizeDocumentSuggestion;
export const BuildCanonicalDocumentSuggestionRecord = CoreBuildCanonicalDocumentSuggestionRecord;
export const NormalizeSpreadsheetSuggestion = CoreNormalizeSpreadsheetSuggestion;
export const BuildCanonicalSpreadsheetSuggestionRecord = CoreBuildCanonicalSpreadsheetSuggestionRecord;
export const NormalizeSlideSuggestion = CoreNormalizeSlideSuggestion;
export const BuildCanonicalSlideSuggestionRecord = CoreBuildCanonicalSlideSuggestionRecord;

/**
 * Reads `MJArtifactVersionEntity.Configuration` without throwing if an uninitialized `BaseEntity`
 * test stub lacks field metadata (`Object.create(MJArtifactVersionEntity.prototype)`).
 */
export function ReadArtifactVersionConfigurationSafe(
  version: MJArtifactVersionEntity | null | undefined,
): string | null {
  if (!version) {
    return null;
  }
  try {
    return version.Configuration ?? null;
  } catch {
    return null;
  }
}

/**
 * Merges `record` into `version.Configuration.suggestions` while tolerating uninitialized or
 * non-writable property descriptors on partial entity test stubs.
 */
export function UpsertArtifactSuggestionInVersionConfiguration(
  version: MJArtifactVersionEntity | null | undefined,
  record: ArtifactSuggestionRecord,
): void {
  if (!version) {
    return;
  }
  const currentConfig = ReadArtifactVersionConfigurationSafe(version);
  const existing = ParseSuggestionsFromConfiguration(currentConfig);
  const nextList = existing.filter((s) => s.SuggestionID !== record.SuggestionID);
  nextList.push(record);
  const merged = MergeConfigurationSuggestions(currentConfig, nextList);
  const ownDesc = Object.getOwnPropertyDescriptor(version, 'Configuration');
  if (ownDesc && !ownDesc.writable && !ownDesc.set) {
    return;
  }
  try {
    version.Configuration = merged;
  } catch {
    // Uninitialized BaseEntity setter on partial test stubs; runtime session state stays updated.
  }
}
