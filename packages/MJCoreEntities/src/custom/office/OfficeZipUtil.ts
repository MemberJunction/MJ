/**
 * Thin `@memberjunction/core-entities` facade delegating pure Office ZIP / XML utilities
 * to `@memberjunction/artifacts-core` (L0) with zero duplicated implementation logic.
 */

import {
    Base64ToBytesIsomorphic as CoreBase64ToBytesIsomorphic,
    BuildSafeZipArchive as CoreBuildSafeZipArchive,
    BytesToBase64Isomorphic as CoreBytesToBase64Isomorphic,
    ComputeZipCrc32 as CoreComputeZipCrc32,
    DEFAULT_OFFICE_ZIP_LIMITS as CORE_DEFAULT_OFFICE_ZIP_LIMITS,
    DecodeOfficeXml as CoreDecodeOfficeXml,
    DecodeUtf8 as CoreDecodeUtf8,
    DeflateRawFixedHuffman as CoreDeflateRawFixedHuffman,
    DetectOfficeFileFormat as CoreDetectOfficeFileFormat,
    EncodeUtf8 as CoreEncodeUtf8,
    EnsureContentTypeOverride as CoreEnsureContentTypeOverride,
    EnsureOfficeRelationship as CoreEnsureOfficeRelationship,
    EscapeMarkdownTableCell as CoreEscapeMarkdownTableCell,
    EscapeOfficeXml as CoreEscapeOfficeXml,
    ExtractSafeZipArchive as CoreExtractSafeZipArchive,
    GetArtifactTypeNameForFormat as CoreGetArtifactTypeNameForFormat,
    GetOfficeFormatMimeType as CoreGetOfficeFormatMimeType,
    InflateRawDeflateBounded as CoreInflateRawDeflateBounded,
    IsSafeDictionaryKey as CoreIsSafeDictionaryKey,
    NextOfficeRelationshipId as CoreNextOfficeRelationshipId,
    NormalizeSafeArchivePath as CoreNormalizeSafeArchivePath,
    ParseOfficeRelationshipsXml as CoreParseOfficeRelationshipsXml,
    ReadOfficeXmlAttr as CoreReadOfficeXmlAttr,
    ResolveOfficeRelTarget as CoreResolveOfficeRelTarget,
    SanitizeArchiveSegmentName as CoreSanitizeArchiveSegmentName,
    StripXmlTagsLinear as CoreStripXmlTagsLinear,
    type OfficeZipEntry as CoreOfficeZipEntry,
    type OfficeZipLimits as CoreOfficeZipLimits,
} from '@memberjunction/artifacts-core';

export type OfficeZipLimits = CoreOfficeZipLimits;
export type OfficeZipEntry = CoreOfficeZipEntry;

export const DEFAULT_OFFICE_ZIP_LIMITS = CORE_DEFAULT_OFFICE_ZIP_LIMITS;
export const NormalizeSafeArchivePath = CoreNormalizeSafeArchivePath;
export const IsSafeDictionaryKey = CoreIsSafeDictionaryKey;
export const SanitizeArchiveSegmentName = CoreSanitizeArchiveSegmentName;
export const EscapeOfficeXml = CoreEscapeOfficeXml;
export const StripXmlTagsLinear = CoreStripXmlTagsLinear;
export const EscapeMarkdownTableCell = CoreEscapeMarkdownTableCell;
export const DecodeOfficeXml = CoreDecodeOfficeXml;
export const ReadOfficeXmlAttr = CoreReadOfficeXmlAttr;
export const ResolveOfficeRelTarget = CoreResolveOfficeRelTarget;
export const EncodeUtf8 = CoreEncodeUtf8;
export const DecodeUtf8 = CoreDecodeUtf8;
export const ComputeZipCrc32 = CoreComputeZipCrc32;
export const InflateRawDeflateBounded = CoreInflateRawDeflateBounded;
export const DeflateRawFixedHuffman = CoreDeflateRawFixedHuffman;
export const ExtractSafeZipArchive = CoreExtractSafeZipArchive;
export const BuildSafeZipArchive = CoreBuildSafeZipArchive;
export const GetOfficeFormatMimeType = CoreGetOfficeFormatMimeType;
export const GetArtifactTypeNameForFormat = CoreGetArtifactTypeNameForFormat;
export const DetectOfficeFileFormat = CoreDetectOfficeFileFormat;
export const ParseOfficeRelationshipsXml = CoreParseOfficeRelationshipsXml;
export const BytesToBase64Isomorphic = CoreBytesToBase64Isomorphic;
export const Base64ToBytesIsomorphic = CoreBase64ToBytesIsomorphic;
export const NextOfficeRelationshipId = CoreNextOfficeRelationshipId;
export const EnsureContentTypeOverride = CoreEnsureContentTypeOverride;
export const EnsureOfficeRelationship = CoreEnsureOfficeRelationship;
