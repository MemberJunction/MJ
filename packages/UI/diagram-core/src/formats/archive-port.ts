/**
 * Local archive port contract and OPC path safety utilities for `@memberjunction/diagram-core/formats`.
 */
import type { DiagramFormatLimits } from './limits.js';

export interface DiagramArchiveLimits {
    MaxCompressedBytes: number;
    MaxEntries: number;
    MaxSingleEntryBytes: number;
    MaxTotalUncompressedBytes: number;
    MaxCompressionRatio: number;
    MinExpansionAllowanceBytes: number;
    RejectDuplicateNames?: boolean;
    OpcStrictMode?: boolean;
}

export interface DiagramArchiveEntry { Name: string; Data: Uint8Array; StoreUncompressed?: boolean; }

export interface DiagramArchivePort {
    ReadZip(bytes: Uint8Array, limits?: Partial<DiagramArchiveLimits>): Map<string, Uint8Array>;
    WriteZip(entries: readonly DiagramArchiveEntry[]): Uint8Array;
    InflateRaw(bytes: Uint8Array, maxOutputBytes: number): Uint8Array;
    DeflateRaw(bytes: Uint8Array): Uint8Array;
    NormalizePath(rawPath: string): string;
    EncodeUtf8(text: string): Uint8Array;
    DecodeUtf8(bytes: Uint8Array): string;
    EncodeBase64(bytes: Uint8Array): string;
    DecodeBase64(base64: string): Uint8Array;
}

const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const EXTERNAL_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

export function ToDiagramArchiveLimits(limits: Readonly<DiagramFormatLimits>, opcStrict = false): DiagramArchiveLimits {
    return {
        MaxCompressedBytes: limits.ZipMaxCompressedBytes, MaxEntries: limits.ZipMaxEntries,
        MaxSingleEntryBytes: limits.ZipMaxSingleEntryBytes, MaxTotalUncompressedBytes: limits.ZipMaxTotalUncompressedBytes,
        MaxCompressionRatio: limits.ZipMaxCompressionRatio, MinExpansionAllowanceBytes: limits.ZipMinExpansionAllowanceBytes,
        RejectDuplicateNames: true, OpcStrictMode: opcStrict,
    };
}

export function NormalizeDiagramArchivePath(rawPath: string): string {
    if (typeof rawPath !== 'string') throw new Error('Archive path must be a string.');
    if (rawPath.includes('\0')) throw new Error('Archive path contains an illegal null byte.');
    const slashed = rawPath.replace(/\\/g, '/').trim();
    if (!slashed) throw new Error('Archive path must not be empty.');
    if (slashed.startsWith('/') || WINDOWS_DRIVE_RE.test(slashed)) throw new Error(`Absolute archive path rejected: '${rawPath}'.`);
    const safeSegments: string[] = [];
    for (const seg of slashed.split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') throw new Error(`Path traversal segment rejected in archive path: '${rawPath}'.`);
        if (FORBIDDEN_PATH_SEGMENTS.has(seg)) throw new Error(`Forbidden prototype segment '${seg}' rejected in archive path.`);
        safeSegments.push(seg);
    }
    if (safeSegments.length === 0) throw new Error(`Archive path resolved to empty: '${rawPath}'.`);
    return safeSegments.join('/');
}

export function CanonicalOpcPartKey(rawPath: string): string {
    const normalized = NormalizeDiagramArchivePath(rawPath);
    try { return NormalizeDiagramArchivePath(decodeURIComponent(normalized)).toLowerCase(); }
    catch { throw new Error(`Malformed percent-encoding in OPC part path: '${rawPath}'.`); }
}

export function ResolveOpcRelationshipTarget(sourcePartPath: string, target: string, targetMode?: string): string {
    if (targetMode && targetMode.trim().toLowerCase() === 'external') throw new Error(`External OPC relationship target rejected: '${target}'.`);
    if (typeof target !== 'string' || !target.trim()) throw new Error('OPC relationship target must be non-empty.');
    if (target.includes('\0')) throw new Error('OPC relationship target contains a null byte.');
    const cleaned = target.replace(/\\/g, '/').trim();
    if (EXTERNAL_SCHEME_RE.test(cleaned) || WINDOWS_DRIVE_RE.test(cleaned)) throw new Error(`External or absolute drive OPC target rejected: '${target}'.`);
    const baseSegments = sourcePartPath ? NormalizeDiagramArchivePath(sourcePartPath).split('/').slice(0, -1) : [];
    const targetSegments = cleaned.startsWith('/') ? cleaned.slice(1).split('/') : cleaned.split('/');
    const resolved = cleaned.startsWith('/') ? [] : [...baseSegments];
    for (const seg of targetSegments) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            if (resolved.length === 0) throw new Error(`OPC relationship target escapes package root: '${target}'.`);
            resolved.pop();
            continue;
        }
        if (FORBIDDEN_PATH_SEGMENTS.has(seg)) throw new Error(`Forbidden prototype segment '${seg}' in OPC target.`);
        resolved.push(seg);
    }
    if (resolved.length === 0) throw new Error(`OPC relationship target resolved to empty path: '${target}'.`);
    return resolved.join('/');
}

export function GetOpcRelsPathForPart(sourcePartPath: string): string {
    if (!sourcePartPath) return '_rels/.rels';
    const normalized = NormalizeDiagramArchivePath(sourcePartPath);
    const slashIdx = normalized.lastIndexOf('/');
    return slashIdx < 0 ? `_rels/${normalized}.rels` : `${normalized.slice(0, slashIdx)}/_rels/${normalized.slice(slashIdx + 1)}.rels`;
}
