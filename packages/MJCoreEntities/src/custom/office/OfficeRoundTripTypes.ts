/**
 * Thin `@memberjunction/core-entities` facade exposing Office round-trip types from
 * `@memberjunction/artifacts-core` (L0) with zero duplicated definitions.
 */

import type {
    DocxImportResult as CoreDocxImportResult,
    DocxWriteOptions as CoreDocxWriteOptions,
    OdtImportResult as CoreOdtImportResult,
    OdtWriteOptions as CoreOdtWriteOptions,
    OfficeAnchoredCommentItem as CoreOfficeAnchoredCommentItem,
    OfficeExportMode as CoreOfficeExportMode,
    OfficeFidelityReport as CoreOfficeFidelityReport,
    OfficeFidelityWarning as CoreOfficeFidelityWarning,
    OfficeFileFormat as CoreOfficeFileFormat,
    OfficeParagraphNodeMapEntry as CoreOfficeParagraphNodeMapEntry,
    OfficeTrackedChangeItem as CoreOfficeTrackedChangeItem,
    SourceArchiveMetadata as CoreSourceArchiveMetadata,
} from '@memberjunction/artifacts-core';

export type OfficeFileFormat = CoreOfficeFileFormat;
export type OfficeExportMode = CoreOfficeExportMode;
export type OfficeParagraphNodeMapEntry = CoreOfficeParagraphNodeMapEntry;
export type OfficeTrackedChangeItem = CoreOfficeTrackedChangeItem;
export type OfficeAnchoredCommentItem = CoreOfficeAnchoredCommentItem;
export type OfficeFidelityWarning = CoreOfficeFidelityWarning;
export type OfficeFidelityReport = CoreOfficeFidelityReport;
export type DocxImportResult = CoreDocxImportResult;
export type DocxWriteOptions = CoreDocxWriteOptions;
export type SourceArchiveMetadata = CoreSourceArchiveMetadata;
export type OdtImportResult = CoreOdtImportResult;
export type OdtWriteOptions = CoreOdtWriteOptions;
