/**
 * Structural `DiagramArchivePort` implementation backed by `@memberjunction/artifacts-core`'s
 * safe PKZIP, bounded raw DEFLATE, UTF-8, and Base64 primitives.
 *
 * Intentionally avoids importing `@memberjunction/diagram-core` barrels so the port boundary
 * stays decoupled and tree-shakeable (PR1-S09 / §3.1).
 */
import {
    Base64ToBytesIsomorphic,
    BuildSafeZipArchive,
    BytesToBase64Isomorphic,
    DecodeUtf8,
    DeflateRawFixedHuffman,
    EncodeUtf8,
    ExtractSafeZipArchive,
    InflateRawDeflateBounded,
    NormalizeSafeArchivePath,
    type OfficeZipEntry,
    type OfficeZipLimits,
} from '../office/office-zip-util.js';

/** Archive limits accepted by `ArtifactsDiagramArchiveAdapter.ReadZip`. */
export interface DiagramArchiveAdapterLimits {
    MaxCompressedBytes?: number;
    MaxEntries?: number;
    MaxSingleEntryBytes?: number;
    MaxTotalUncompressedBytes?: number;
    MaxCompressionRatio?: number;
    MinExpansionAllowanceBytes?: number;
    RejectDuplicateNames?: boolean;
    OpcStrictMode?: boolean;
}

/** Entry descriptor accepted by `ArtifactsDiagramArchiveAdapter.WriteZip`. */
export interface DiagramArchiveAdapterEntry {
    Name: string;
    Data: Uint8Array;
    StoreUncompressed?: boolean;
}

/**
 * Concrete archive adapter structurally matching `DiagramArchivePort` from `@memberjunction/diagram-core/formats`.
 * Always enables strict PKZIP header verification and opt-in duplicate-name rejection for diagram formats,
 * with no declared-size zip-bomb exemption.
 */
export class ArtifactsDiagramArchiveAdapter {
    public ReadZip(bytes: Uint8Array, limits?: DiagramArchiveAdapterLimits): Map<string, Uint8Array> {
        const zipLimits: Partial<OfficeZipLimits> = {
            ...(limits?.MaxCompressedBytes !== undefined && { MaxCompressedBytes: limits.MaxCompressedBytes }),
            ...(limits?.MaxEntries !== undefined && { MaxEntries: limits.MaxEntries }),
            ...(limits?.MaxSingleEntryBytes !== undefined && { MaxSingleEntryBytes: limits.MaxSingleEntryBytes }),
            ...(limits?.MaxTotalUncompressedBytes !== undefined && {
                MaxTotalUncompressedBytes: limits.MaxTotalUncompressedBytes,
            }),
            ...(limits?.MaxCompressionRatio !== undefined && { MaxCompressionRatio: limits.MaxCompressionRatio }),
            ...(limits?.MinExpansionAllowanceBytes !== undefined && {
                MinExpansionAllowanceBytes: limits.MinExpansionAllowanceBytes,
            }),
            RejectDuplicateNames: limits?.RejectDuplicateNames ?? true,
            StrictHeaderValidation: true,
            OpcCanonicalDuplicateCheck: limits?.OpcStrictMode ?? false,
            MinCompressedBytesForDeclaredSizeAllowance: undefined,
        };
        return ExtractSafeZipArchive(bytes, zipLimits);
    }

    public WriteZip(entries: readonly DiagramArchiveAdapterEntry[]): Uint8Array {
        const zipEntries: OfficeZipEntry[] = entries.map((entry) => ({
            Name: entry.Name,
            Data: entry.Data,
            StoreUncompressed: entry.StoreUncompressed,
        }));
        return BuildSafeZipArchive(zipEntries);
    }

    public InflateRaw(bytes: Uint8Array, maxOutputBytes: number): Uint8Array {
        return InflateRawDeflateBounded(bytes, maxOutputBytes);
    }

    public DeflateRaw(bytes: Uint8Array): Uint8Array {
        return DeflateRawFixedHuffman(bytes);
    }

    public NormalizePath(rawPath: string): string {
        return NormalizeSafeArchivePath(rawPath);
    }

    public EncodeUtf8(text: string): Uint8Array {
        return EncodeUtf8(text);
    }

    public DecodeUtf8(bytes: Uint8Array): string {
        return DecodeUtf8(bytes);
    }

    public EncodeBase64(bytes: Uint8Array): string {
        return BytesToBase64Isomorphic(bytes);
    }

    public DecodeBase64(base64: string): Uint8Array {
        return Base64ToBytesIsomorphic(base64);
    }
}

/** Creates a stateless `ArtifactsDiagramArchiveAdapter` instance for diagram format codecs. */
export function CreateDiagramArchiveAdapter(): ArtifactsDiagramArchiveAdapter {
    return new ArtifactsDiagramArchiveAdapter();
}
