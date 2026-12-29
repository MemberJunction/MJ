/**
 * Multi-format ERD export utilities powered by `@memberjunction/diagram-core`,
 * `@memberjunction/diagram-core/formats`, and `@memberjunction/diagram-core/dom` (§5.5).
 *
 * Supports `.vsdx`, `.drawio`, Mermaid `erDiagram`, standalone concrete-palette SVG,
 * browser Canvas 2D PNG, and native JSON — always projecting strictly through authorized
 * fields so forbidden fields are omitted from every output format.
 */
import {
    BuildDiagramScene,
    ResolveDiagramExportTheme,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    ExportDiagram,
    NormalizeDiagramArchivePath,
    type DiagramArchiveEntry,
    type DiagramArchiveLimits,
    type DiagramArchivePort,
} from '@memberjunction/diagram-core/formats';
import {
    ExportDiagramPng,
    type DiagramPngExportOptions,
} from '@memberjunction/diagram-core/dom';
import type { ERDExportFormat, ERDExportOutput } from '../interfaces/erd-types';
import type { LaidOutBand, LaidOutNode } from '../layout/compute-erd-layout';
import { BuildErdDiagramDocument, type ErdDiagramAdapterOptions } from '../layout/diagram-erd';

/** PKZIP local file header signature (little-endian). */
const ZIP_LOCAL_HEADER_SIG = 0x04034b50; // Standard PKZIP local file header magic bytes.
/** PKZIP central directory file header signature (little-endian). */
const ZIP_CENTRAL_HEADER_SIG = 0x02014b50; // Standard PKZIP central directory header magic bytes.
/** PKZIP end-of-central-directory record signature (little-endian). */
const ZIP_EOCD_SIG = 0x06054b50; // Standard PKZIP EOCD record magic bytes.
/** Standard IEEE 802.3 CRC-32 polynomial (reversed). */
const CRC32_POLYNOMIAL = 0xedb88320; // Standard PKZIP CRC-32 reflection polynomial.
/** Maximum ZIP comment scan distance when reading back stored archives. */
const ZIP_MAX_EOCD_SCAN_BYTES = 65_557; // 22-byte EOCD + 65,535-byte max ZIP comment.

const CRC32_TABLE = buildCrc32Table();

function buildCrc32Table(): Uint32Array {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let crc = i;
        for (let b = 0; b < 8; b++) {
            crc = (crc & 1) !== 0 ? (CRC32_POLYNOMIAL ^ (crc >>> 1)) : (crc >>> 1);
        }
        table[i] = crc >>> 0;
    }
    return table;
}

function computeCrc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.byteLength; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function writeStoredZip(entries: readonly DiagramArchiveEntry[]): Uint8Array {
    const localChunks: Uint8Array[] = [];
    const centralChunks: Uint8Array[] = [];
    let offset = 0;
    let centralSize = 0;

    for (const entry of entries) {
        const cleanName = NormalizeDiagramArchivePath(entry.Name);
        const nameBytes = EncodeDiagramUtf8(cleanName);
        const data = entry.Data;
        const crc = computeCrc32(data);
        const size = data.byteLength;

        const localHeader = new Uint8Array(30 + nameBytes.byteLength);
        const lv = new DataView(localHeader.buffer);
        lv.setUint32(0, ZIP_LOCAL_HEADER_SIG, true);
        lv.setUint16(4, 20, true); // version needed: 2.0
        lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
        lv.setUint16(8, 0, true); // compression method: 0 (store)
        lv.setUint32(14, crc, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.byteLength, true);
        localHeader.set(nameBytes, 30);

        localChunks.push(localHeader, data);

        const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
        const cv = new DataView(centralHeader.buffer);
        cv.setUint32(0, ZIP_CENTRAL_HEADER_SIG, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true); // method: store
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.byteLength, true);
        cv.setUint32(42, offset, true);
        centralHeader.set(nameBytes, 46);

        centralChunks.push(centralHeader);
        offset += localHeader.byteLength + data.byteLength;
        centralSize += centralHeader.byteLength;
    }

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, ZIP_EOCD_SIG, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    const totalLen = offset + centralSize + eocd.byteLength;
    const out = new Uint8Array(totalLen);
    let cursor = 0;
    for (const chunk of localChunks) {
        out.set(chunk, cursor);
        cursor += chunk.byteLength;
    }
    for (const chunk of centralChunks) {
        out.set(chunk, cursor);
        cursor += chunk.byteLength;
    }
    out.set(eocd, cursor);
    return out;
}

function readStoredZip(bytes: Uint8Array, limits?: Partial<DiagramArchiveLimits>): Map<string, Uint8Array> {
    if (bytes.byteLength < 22) {
        throw new Error('Archive is too small to be a valid ZIP container.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const scanStart = Math.max(0, bytes.byteLength - ZIP_MAX_EOCD_SCAN_BYTES);
    let eocdOffset = -1;
    for (let i = bytes.byteLength - 22; i >= scanStart; i--) {
        if (view.getUint32(i, true) === ZIP_EOCD_SIG) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) {
        throw new Error('ZIP end-of-central-directory record not found.');
    }

    const entryCount = view.getUint16(eocdOffset + 10, true);
    if (limits?.MaxEntries !== undefined && entryCount > limits.MaxEntries) {
        throw new Error(`ZIP entry count (${entryCount}) exceeds limit (${limits.MaxEntries}).`);
    }

    const files = new Map<string, Uint8Array>();
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    let totalBytes = 0;

    for (let i = 0; i < entryCount; i++) {
        if (cdOffset + 46 > bytes.byteLength || view.getUint32(cdOffset, true) !== ZIP_CENTRAL_HEADER_SIG) {
            throw new Error(`Invalid ZIP central directory entry at index ${i}.`);
        }
        const method = view.getUint16(cdOffset + 10, true);
        if (method !== 0) {
            throw new Error(`Unsupported ZIP compression method ${method} in stored ERD archive port.`);
        }
        const expectedCrc = view.getUint32(cdOffset + 16, true);
        const compSize = view.getUint32(cdOffset + 20, true);
        const uncompSize = view.getUint32(cdOffset + 24, true);
        const nameLen = view.getUint16(cdOffset + 28, true);
        const extraLen = view.getUint16(cdOffset + 30, true);
        const commentLen = view.getUint16(cdOffset + 32, true);
        const localOffset = view.getUint32(cdOffset + 42, true);

        const rawName = DecodeDiagramUtf8(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
        const normalizedName = NormalizeDiagramArchivePath(rawName);
        if (limits?.RejectDuplicateNames && files.has(normalizedName)) {
            throw new Error(`Duplicate ZIP entry '${normalizedName}' rejected.`);
        }
        if (compSize !== uncompSize) {
            throw new Error(`Mismatched stored entry size for '${normalizedName}'.`);
        }
        if (limits?.MaxSingleEntryBytes !== undefined && uncompSize > limits.MaxSingleEntryBytes) {
            throw new Error(`ZIP entry '${normalizedName}' exceeds single-entry byte limit.`);
        }
        totalBytes += uncompSize;
        if (limits?.MaxTotalUncompressedBytes !== undefined && totalBytes > limits.MaxTotalUncompressedBytes) {
            throw new Error('ZIP archive exceeds aggregate uncompressed byte limit.');
        }

        if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== ZIP_LOCAL_HEADER_SIG) {
            throw new Error(`Invalid local header for ZIP entry '${normalizedName}'.`);
        }
        const localNameLen = view.getUint16(localOffset + 26, true);
        const localExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const dataEnd = dataStart + compSize;
        if (dataEnd > bytes.byteLength) {
            throw new Error(`Truncated ZIP payload for entry '${normalizedName}'.`);
        }
        const payload = bytes.slice(dataStart, dataEnd);
        if (computeCrc32(payload) !== expectedCrc) {
            throw new Error(`CRC-32 mismatch for ZIP entry '${normalizedName}'.`);
        }
        files.set(normalizedName, payload);
        cdOffset += 46 + nameLen + extraLen + commentLen;
    }

    return files;
}

/**
 * Creates a self-contained PKZIP/OPC `DiagramArchivePort` for `.vsdx` export in both
 * browser and Node without adding runtime dependencies outside `@memberjunction/diagram-core`.
 */
export function CreateErdArchivePort(): DiagramArchivePort {
    return {
        ReadZip: (bytes, limits) => readStoredZip(bytes, limits),
        WriteZip: (entries) => writeStoredZip(entries),
        InflateRaw: () => {
            throw new Error('Raw DEFLATE inflation is not required for stored ERD .vsdx archives.');
        },
        DeflateRaw: (bytes) => bytes.slice(),
        NormalizePath: (rawPath) => NormalizeDiagramArchivePath(rawPath),
        EncodeUtf8: (text) => EncodeDiagramUtf8(text),
        DecodeUtf8: (bytes) => DecodeDiagramUtf8(bytes),
        EncodeBase64: (bytes) => EncodeDiagramBase64(bytes),
        DecodeBase64: (base64) => DecodeDiagramBase64Strict(base64),
    };
}

/** Options for `ExportErdDiagram`. */
export interface ExportErdDiagramOptions extends ErdDiagramAdapterOptions {
    FileName?: string;
    Appearance?: 'light' | 'dark';
    PngOptions?: DiagramPngExportOptions;
    Archive?: DiagramArchivePort;
}

/**
 * Exports the authorized visible ERD layout to `.vsdx`, `.drawio`, Mermaid `erDiagram`,
 * standalone concrete-palette SVG, browser Canvas 2D PNG, or native JSON (§5.5).
 */
export async function ExportErdDiagram(
    nodes: readonly LaidOutNode[],
    bands: readonly LaidOutBand[],
    format: ERDExportFormat,
    options: ExportErdDiagramOptions = {},
): Promise<ERDExportOutput> {
    const doc = BuildErdDiagramDocument(nodes, bands, options);
    return ExportErdDocument(doc, format, options);
}

/**
 * Exports a prebuilt authorized ERD `DiagramDocument` to the requested format.
 */
export async function ExportErdDocument(
    doc: DiagramDocument,
    format: ERDExportFormat,
    options: ExportErdDiagramOptions = {},
): Promise<ERDExportOutput> {
    const stem = (options.FileName || doc.Title || 'erd-diagram')
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'erd-diagram';

    if (format === 'png') {
        const theme = ResolveDiagramExportTheme({
            Appearance: options.Appearance ?? 'light',
        });
        const scene = BuildDiagramScene(doc, doc.Pages?.[0]?.ID, theme);
        const png = await ExportDiagramPng(scene, options.PngOptions);
        return {
            Format: 'png',
            MimeType: png.MimeType,
            FileName: `${stem}.png`,
            Bytes: png.Bytes,
            Warnings: [],
            Losses: [],
        };
    }

    const result = ExportDiagram(doc, {
        Format: format,
        FileName: stem,
        ...(format === 'mermaid' ? { MermaidDialect: 'er' as const } : {}),
        ...(format === 'vsdx' ? { Archive: options.Archive ?? CreateErdArchivePort() } : {}),
        ...(format === 'json' ? { PrettyJson: true } : {}),
    });

    return {
        Format: format,
        MimeType: result.MimeType,
        FileName: result.FileName,
        Bytes: result.Bytes,
        Warnings: result.Warnings.map((w) => `[${w.Code}] ${w.Message}`),
        Losses: result.Losses.map((l) => `[${l.Code}] ${l.Message}`),
    };
}

/**
 * Triggers a client-side file download for an `ERDExportOutput` in browser environments.
 */
export function DownloadErdExport(output: ERDExportOutput): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return;
    }
    const copy = new Uint8Array(output.Bytes.byteLength);
    copy.set(output.Bytes);
    const blob = new Blob([copy.buffer], { type: output.MimeType });
    const url = URL.createObjectURL(blob);
    try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = output.FileName;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } finally {
        URL.revokeObjectURL(url);
    }
}
