/**
 * Thin `@memberjunction/core-entities` facade delegating Document Design Presets,
 * frontmatter parsing/serialization, and document statistics to `@memberjunction/artifacts-core` (L0).
 * Preserves 100% public API parity with zero duplicated implementation logic.
 */

import {
    ApplyDocumentDesignConfigToMarkdown as CoreApplyDocumentDesignConfigToMarkdown,
    ComputeDocumentStats as CoreComputeDocumentStats,
    DEFAULT_DOCUMENT_DESIGN_PRESET_ID as CORE_DEFAULT_DOCUMENT_DESIGN_PRESET_ID,
    DOCUMENT_DESIGN_PRESETS as CORE_DOCUMENT_DESIGN_PRESETS,
    ExtractDocumentDesignConfig as CoreExtractDocumentDesignConfig,
    GetDocumentDesignPreset as CoreGetDocumentDesignPreset,
    IsValidDocumentDesignPresetID as CoreIsValidDocumentDesignPresetID,
    ParseDocumentFrontmatter as CoreParseDocumentFrontmatter,
    ResolveDocumentDesignPreset as CoreResolveDocumentDesignPreset,
    SerializeDocumentFrontmatter as CoreSerializeDocumentFrontmatter,
    type DocumentDesignConfig as CoreDocumentDesignConfig,
    type DocumentDesignPreset as CoreDocumentDesignPreset,
    type DocumentDesignPresetID as CoreDocumentDesignPresetID,
    type DocumentPageOrientation as CoreDocumentPageOrientation,
    type DocumentPageSize as CoreDocumentPageSize,
    type DocumentStats as CoreDocumentStats,
    type ParsedDocumentFrontmatter as CoreParsedDocumentFrontmatter,
} from '@memberjunction/artifacts-core';

export type DocumentDesignPresetID = CoreDocumentDesignPresetID;
export type DocumentPageSize = CoreDocumentPageSize;
export type DocumentPageOrientation = CoreDocumentPageOrientation;
export type DocumentDesignPreset = CoreDocumentDesignPreset;
export type DocumentDesignConfig = CoreDocumentDesignConfig;
export type ParsedDocumentFrontmatter = CoreParsedDocumentFrontmatter;
export type DocumentStats = CoreDocumentStats;

export const DOCUMENT_DESIGN_PRESETS = CORE_DOCUMENT_DESIGN_PRESETS;
export const DEFAULT_DOCUMENT_DESIGN_PRESET_ID = CORE_DEFAULT_DOCUMENT_DESIGN_PRESET_ID;
export const IsValidDocumentDesignPresetID = CoreIsValidDocumentDesignPresetID;
export const GetDocumentDesignPreset = CoreGetDocumentDesignPreset;
export const ResolveDocumentDesignPreset = CoreResolveDocumentDesignPreset;
export const ParseDocumentFrontmatter = CoreParseDocumentFrontmatter;
export const SerializeDocumentFrontmatter = CoreSerializeDocumentFrontmatter;
export const ExtractDocumentDesignConfig = CoreExtractDocumentDesignConfig;
export const ApplyDocumentDesignConfigToMarkdown = CoreApplyDocumentDesignConfigToMarkdown;
export const ComputeDocumentStats = CoreComputeDocumentStats;
