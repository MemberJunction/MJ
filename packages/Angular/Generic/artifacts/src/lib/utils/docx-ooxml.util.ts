/**
 * Thin Angular-layer facade delegating OOXML `.docx` ZIP/XML inspection and MJ block
 * rehydration utilities to `@memberjunction/artifacts-core` (L0).
 */

import {
  DecodeXmlEntities as CoreDecodeXmlEntities,
  ExtractCustomPropertyFromXml as CoreExtractCustomPropertyFromXml,
  ExtractWordCommentsFromXml as CoreExtractWordCommentsFromXml,
  ExtractWordTrackedChangesFromDocumentXml as CoreExtractWordTrackedChangesFromDocumentXml,
  InspectDocxArchive as CoreInspectDocxArchive,
  MJ_DOCX_BLOCK_MARKER_PREFIX as CoreMjDocxBlockMarkerPrefix,
  MJ_DOCX_CUSTOM_PROP_BLOCKS as CoreMjDocxCustomPropBlocks,
  MJ_DOCX_CUSTOM_PROP_DESIGN as CoreMjDocxCustomPropDesign,
  ReadDocxZipMetadata as CoreReadDocxZipMetadata,
  RehydrateMjBlocksInMarkdown as CoreRehydrateMjBlocksInMarkdown,
  type DocxArchiveInspection as CoreDocxArchiveInspection,
  type DocxExtractedComment as CoreDocxExtractedComment,
  type DocxExtractedTrackedChange as CoreDocxExtractedTrackedChange,
} from '@memberjunction/artifacts-core';

export const MJ_DOCX_CUSTOM_PROP_BLOCKS = CoreMjDocxCustomPropBlocks;
export const MJ_DOCX_CUSTOM_PROP_DESIGN = CoreMjDocxCustomPropDesign;
export const MJ_DOCX_BLOCK_MARKER_PREFIX = CoreMjDocxBlockMarkerPrefix;
export type DocxExtractedTrackedChange = CoreDocxExtractedTrackedChange;
export type DocxExtractedComment = CoreDocxExtractedComment;
export type DocxArchiveInspection = CoreDocxArchiveInspection;
export const DecodeXmlEntities = CoreDecodeXmlEntities;
export const ReadDocxZipMetadata = CoreReadDocxZipMetadata;
export const ExtractCustomPropertyFromXml = CoreExtractCustomPropertyFromXml;
export const ExtractWordTrackedChangesFromDocumentXml = CoreExtractWordTrackedChangesFromDocumentXml;
export const ExtractWordCommentsFromXml = CoreExtractWordCommentsFromXml;
export const InspectDocxArchive = CoreInspectDocxArchive;
export const RehydrateMjBlocksInMarkdown = CoreRehydrateMjBlocksInMarkdown;
