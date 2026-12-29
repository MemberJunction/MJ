import { describe, expect, it } from 'vitest';
import {
    BuildSafeZipArchive,
    ComputeZipCrc32,
    DecodeUtf8,
    DeflateRawFixedHuffman,
    EncodeUtf8,
    ExtractSafeZipArchive,
} from '../office/office-zip-util.js';
import { CreateDiagramArchiveAdapter } from './archive-adapter.js';

/** Low-level raw PKZIP builder allowing adversarial tests (duplicate names, traversal, flags, overlap). */
function buildRawZipEntries(
    entries: Array<{
        RawName: string;
        LocalRawName?: string;
        Data: Uint8Array;
        Method?: number;
        CdFlags?: number;
        LfhFlags?: number;
        OverrideUncompSize?: number;
        OverrideCrc?: number;
        OverlapPreviousBy?: number;
    }>,
): Uint8Array {
    const localParts: Uint8Array[] = [];
    const centralParts: Uint8Array[] = [];
    let offset = 0;

    for (const entry of entries) {
        const rawNameBytes = EncodeUtf8(entry.RawName);
        const localNameBytes = EncodeUtf8(entry.LocalRawName ?? entry.RawName);
        const method = entry.Method ?? 0;
        const payload = method === 8 ? DeflateRawFixedHuffman(entry.Data) : entry.Data;
        const crc = entry.OverrideCrc ?? ComputeZipCrc32(entry.Data);
        const uncompSize = entry.OverrideUncompSize ?? entry.Data.byteLength;
        const compSize = payload.byteLength;
        const cdFlags = entry.CdFlags ?? 0x0800;
        const lfhFlags = entry.LfhFlags ?? cdFlags;

        const entryOffset = entry.OverlapPreviousBy ? Math.max(0, offset - entry.OverlapPreviousBy) : offset;

        const lfh = new Uint8Array(30 + localNameBytes.byteLength);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, lfhFlags, true);
        lv.setUint16(8, method, true);
        lv.setUint32(14, (lfhFlags & 0x0008) !== 0 ? 0 : crc, true);
        lv.setUint32(18, (lfhFlags & 0x0008) !== 0 ? 0 : compSize, true);
        lv.setUint32(22, (lfhFlags & 0x0008) !== 0 ? 0 : uncompSize, true);
        lv.setUint16(26, localNameBytes.byteLength, true);
        lfh.set(localNameBytes, 30);

        const cdh = new Uint8Array(46 + rawNameBytes.byteLength);
        const cv = new DataView(cdh.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, cdFlags, true);
        cv.setUint16(10, method, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, compSize, true);
        cv.setUint32(24, uncompSize, true);
        cv.setUint16(28, rawNameBytes.byteLength, true);
        cv.setUint32(42, entryOffset, true);
        cdh.set(rawNameBytes, 46);

        if (!entry.OverlapPreviousBy) {
            localParts.push(lfh, payload);
            offset += lfh.byteLength + compSize;
        }
        centralParts.push(cdh);
    }

    const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    const out = new Uint8Array(offset + centralSize + 22);
    let cursor = 0;
    for (const p of localParts) {
        out.set(p, cursor);
        cursor += p.byteLength;
    }
    for (const p of centralParts) {
        out.set(p, cursor);
        cursor += p.byteLength;
    }
    out.set(eocd, cursor);
    return out;
}

describe('PR1-S09: Strict duplicate rejection, ZIP hardening & ArtifactsDiagramArchiveAdapter', () => {
    it('preserves Office default overwrite on duplicate names when RejectDuplicateNames is off, and rejects when on', () => {
        const dupArchive = buildRawZipEntries([
            { RawName: 'visio/pages/page1.xml', Data: EncodeUtf8('<first/>') },
            { RawName: 'visio/pages/./page1.xml', Data: EncodeUtf8('<second/>') },
        ]);

        // Office default (RejectDuplicateNames omitted / false) keeps last-write-wins behavior
        const officeResult = ExtractSafeZipArchive(dupArchive);
        expect(DecodeUtf8(officeResult.get('visio/pages/page1.xml')!)).toBe('<second/>');

        // Strict opt-in rejects duplicate normalized names before inflating
        expect(() => ExtractSafeZipArchive(dupArchive, { RejectDuplicateNames: true })).toThrow(/Duplicate normalized ZIP entry/i);

        // Diagram adapter enables strict duplicate rejection by default
        const adapter = CreateDiagramArchiveAdapter();
        expect(() => adapter.ReadZip(dupArchive)).toThrow(/Duplicate normalized ZIP entry/i);
    });

    it('rejects OPC canonical case and percent-encoding alias collisions in OpcStrictMode', () => {
        const caseCollision = buildRawZipEntries([
            { RawName: 'visio/pages/Page1.xml', Data: EncodeUtf8('<a/>') },
            { RawName: 'visio/pages/page1.xml', Data: EncodeUtf8('<b/>') },
        ]);
        const adapter = CreateDiagramArchiveAdapter();
        expect(() => adapter.ReadZip(caseCollision, { OpcStrictMode: true })).toThrow(/Duplicate OPC canonical/i);

        const percentCollision = buildRawZipEntries([
            { RawName: 'visio/pages/page1.xml', Data: EncodeUtf8('<a/>') },
            { RawName: 'visio/pages/page%31.xml', Data: EncodeUtf8('<b/>') },
        ]);
        expect(() => adapter.ReadZip(percentCollision, { OpcStrictMode: true })).toThrow(/Duplicate OPC canonical/i);
    });

    it('rejects zip-bombs, encrypted entries, header mismatches, overlapping entries, directory traversal, and nested zips', () => {
        const adapter = CreateDiagramArchiveAdapter();

        // 1. Zip-bomb (2.5 MiB repeated zeroes -> ~3 KB compressed, exceeds 1 MiB floor & 150:1 ratio)
        const bombBytes = new Uint8Array(2.5 * 1024 * 1024).fill(0x41);
        const bombZip = BuildSafeZipArchive([{ Name: 'bomb.xml', Data: bombBytes }]);
        expect(() => adapter.ReadZip(bombZip)).toThrow(/DEFLATE|size|limit/i);

        // 2. Encrypted entry flag
        const encrypted = buildRawZipEntries([
            { RawName: 'secret.xml', Data: EncodeUtf8('<x/>'), CdFlags: 0x0801, LfhFlags: 0x0801 },
        ]);
        expect(() => adapter.ReadZip(encrypted)).toThrow(/Encrypted/i);

        // 3. Local vs Central filename mismatch
        const mismatchedName = buildRawZipEntries([
            { RawName: 'visio/a.xml', LocalRawName: 'visio/b.xml', Data: EncodeUtf8('<x/>') },
        ]);
        expect(() => adapter.ReadZip(mismatchedName)).toThrow(/filename mismatch/i);

        // 4. Overlapping local byte spans (valid LFH for part2 embedded after benign prefix inside part1's payload)
        const prefix = EncodeUtf8('<!--');
        const innerName = EncodeUtf8('part2.xml');
        const innerData = EncodeUtf8('<p2/>');
        const innerLfh = new Uint8Array(30 + innerName.byteLength + innerData.byteLength);
        const ilv = new DataView(innerLfh.buffer);
        ilv.setUint32(0, 0x04034b50, true);
        ilv.setUint16(4, 20, true);
        ilv.setUint16(6, 0x0800, true);
        ilv.setUint16(8, 0, true);
        ilv.setUint32(14, ComputeZipCrc32(innerData), true);
        ilv.setUint32(18, innerData.byteLength, true);
        ilv.setUint32(22, innerData.byteLength, true);
        ilv.setUint16(26, innerName.byteLength, true);
        innerLfh.set(innerName, 30);
        innerLfh.set(innerData, 30 + innerName.byteLength);
        const part1Payload = new Uint8Array(prefix.byteLength + innerLfh.byteLength);
        part1Payload.set(prefix, 0);
        part1Payload.set(innerLfh, prefix.byteLength);
        const overlapping = buildRawZipEntries([
            { RawName: 'part1.xml', Data: part1Payload },
            { RawName: 'part2.xml', Data: innerData, OverlapPreviousBy: innerLfh.byteLength },
        ]);
        expect(() => adapter.ReadZip(overlapping)).toThrow(/Overlapping/i);

        // 5. Directory entry traversal
        const dirTraversal = buildRawZipEntries([
            { RawName: '../evil-dir/', Data: new Uint8Array(0) },
            { RawName: 'ok.xml', Data: EncodeUtf8('<ok/>') },
        ]);
        expect(() => adapter.ReadZip(dirTraversal)).toThrow(/traversal/i);

        // 6. Recursive archive (nested ZIP inside archive)
        const innerZip = BuildSafeZipArchive([{ Name: 'inner.txt', Data: EncodeUtf8('nested') }]);
        const outerZip = BuildSafeZipArchive([{ Name: 'nested.bin', Data: innerZip }]);
        expect(() => adapter.ReadZip(outerZip)).toThrow(/Recursive archive/i);
    });

    it('round-trips clean archives and raw DEFLATE/UTF-8/Base64 helpers', () => {
        const adapter = CreateDiagramArchiveAdapter();
        const payload = adapter.EncodeUtf8('ICF Artisan Heritage — Claire Dubois');
        const zip = adapter.WriteZip([{ Name: 'document.json', Data: payload }]);
        const extracted = adapter.ReadZip(zip);
        expect(adapter.DecodeUtf8(extracted.get('document.json')!)).toBe('ICF Artisan Heritage — Claire Dubois');

        const deflated = adapter.DeflateRaw(payload);
        const inflated = adapter.InflateRaw(deflated, 4096);
        expect(adapter.DecodeUtf8(inflated)).toBe('ICF Artisan Heritage — Claire Dubois');

        const b64 = adapter.EncodeBase64(payload);
        expect(Array.from(adapter.DecodeBase64(b64))).toEqual(Array.from(payload));
        expect(adapter.NormalizePath('visio\\pages/./page1.xml')).toBe('visio/pages/page1.xml');
    });
});
