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
        DataDescriptor?: { WithSignature: boolean; Crc?: number; CompSize?: number; UncompSize?: number; TruncatedBytes?: number };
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
        const cdFlags = entry.CdFlags ?? (entry.DataDescriptor ? 0x0808 : 0x0800);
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

        let ddBytes: Uint8Array | undefined;
        if (entry.DataDescriptor) {
            const fullLen = entry.DataDescriptor.WithSignature ? 16 : 12;
            const full = new Uint8Array(fullLen);
            const dv = new DataView(full.buffer);
            let pos = 0;
            if (entry.DataDescriptor.WithSignature) {
                dv.setUint32(0, 0x08074b50, true);
                pos = 4;
            }
            dv.setUint32(pos, entry.DataDescriptor.Crc ?? crc, true);
            dv.setUint32(pos + 4, entry.DataDescriptor.CompSize ?? compSize, true);
            dv.setUint32(pos + 8, entry.DataDescriptor.UncompSize ?? uncompSize, true);
            ddBytes = entry.DataDescriptor.TruncatedBytes !== undefined ? full.subarray(0, entry.DataDescriptor.TruncatedBytes) : full;
        }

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
            if (ddBytes) {
                localParts.push(ddBytes);
                offset += ddBytes.byteLength;
            }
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

    it('F-17: validates trailing data descriptors (16-byte & 12-byte), descriptor overlap spans, and directory-entry local headers in strict mode', () => {
        const adapter = CreateDiagramArchiveAdapter();

        // Valid 16-byte data descriptor with signature + valid 12-byte signatureless descriptor + clean directory entry
        const validDdZip = buildRawZipEntries([
            { RawName: 'visio/', Data: new Uint8Array(0) },
            { RawName: 'visio/a.xml', Data: EncodeUtf8('<a/>'), Method: 8, DataDescriptor: { WithSignature: true } },
            { RawName: 'visio/b.xml', Data: EncodeUtf8('<b/>'), Method: 8, DataDescriptor: { WithSignature: false } },
        ]);
        const extracted = adapter.ReadZip(validDdZip);
        expect(DecodeUtf8(extracted.get('visio/a.xml')!)).toBe('<a/>');
        expect(DecodeUtf8(extracted.get('visio/b.xml')!)).toBe('<b/>');

        // Tampered data descriptor CRC must fail in strict mode
        const tamperedDd = buildRawZipEntries([
            { RawName: 'visio/a.xml', Data: EncodeUtf8('<a/>'), Method: 8, DataDescriptor: { WithSignature: true, Crc: 0xdeadbeef } },
        ]);
        expect(() => adapter.ReadZip(tamperedDd)).toThrow(/data descriptor/i);

        // Truncated data descriptor must fail in strict mode
        const truncatedDd = buildRawZipEntries([
            { RawName: 'visio/a.xml', Data: EncodeUtf8('<a/>'), Method: 8, DataDescriptor: { WithSignature: true, TruncatedBytes: 8 } },
        ]);
        expect(() => adapter.ReadZip(truncatedDd)).toThrow(/data descriptor/i);

        // Next entry overlapping a 16-byte data descriptor (starting at dataEnd + 4) must fail overlap detection in strict mode.
        // Craft an 8-byte payload whose CRC-32 equals ZIP_LFH_SIG (0x04034b50) so Entry 2's LFH begins inside Entry 1's descriptor.
        const ddPayload = craftBytesWithTargetCrc32(8, 0x04034b50);
        const ddDeflated = DeflateRawFixedHuffman(ddPayload);
        const e1Name = EncodeUtf8('visio/a.xml');
        const e1Lfh = new Uint8Array(30 + e1Name.byteLength);
        const e1v = new DataView(e1Lfh.buffer);
        e1v.setUint32(0, 0x04034b50, true);
        e1v.setUint16(4, 20, true);
        e1v.setUint16(6, 0x0808, true);
        e1v.setUint16(8, 8, true);
        e1v.setUint16(26, e1Name.byteLength, true);
        e1Lfh.set(e1Name, 30);

        const e1Dd = new Uint8Array(16);
        const ddv = new DataView(e1Dd.buffer);
        ddv.setUint32(0, 0x08074b50, true);
        ddv.setUint32(4, 0x04034b50, true); // doubles as Entry 2 ZIP_LFH_SIG
        ddv.setUint32(8, ddDeflated.byteLength, true); // Entry 2 version = compSize, flags = 0
        ddv.setUint32(12, ddPayload.byteLength, true); // Entry 2 method = 8 (DEFLATE), modTime = 0

        const e2Name = EncodeUtf8('visio/next.xml');
        const e2Data = EncodeUtf8('<n/>');
        const e2Deflated = DeflateRawFixedHuffman(e2Data);
        const e2Crc = ComputeZipCrc32(e2Data);
        // Entry 2's remaining LFH bytes [12..30+nameLen] sit immediately after Entry 1's 16-byte descriptor
        const e2Tail = new Uint8Array(18 + e2Name.byteLength + e2Deflated.byteLength);
        const e2tv = new DataView(e2Tail.buffer);
        e2tv.setUint16(0, 0x0021, true); // modDate (LFH +12)
        e2tv.setUint32(2, e2Crc, true); // CRC (LFH +14)
        e2tv.setUint32(6, e2Deflated.byteLength, true); // compSize (LFH +18)
        e2tv.setUint32(10, e2Data.byteLength, true); // uncompSize (LFH +22)
        e2tv.setUint16(14, e2Name.byteLength, true); // nameLen (LFH +26)
        e2tv.setUint16(16, 0, true); // extraLen (LFH +28)
        e2Tail.set(e2Name, 18);
        e2Tail.set(e2Deflated, 18 + e2Name.byteLength);

        const e2Offset = e1Lfh.byteLength + ddDeflated.byteLength + 4; // inside Entry 1's 16-byte descriptor!
        const cd1 = new Uint8Array(46 + e1Name.byteLength);
        const cd1v = new DataView(cd1.buffer);
        cd1v.setUint32(0, 0x02014b50, true);
        cd1v.setUint16(4, 20, true);
        cd1v.setUint16(6, 20, true);
        cd1v.setUint16(8, 0x0808, true);
        cd1v.setUint16(10, 8, true);
        cd1v.setUint32(16, 0x04034b50, true);
        cd1v.setUint32(20, ddDeflated.byteLength, true);
        cd1v.setUint32(24, ddPayload.byteLength, true);
        cd1v.setUint16(28, e1Name.byteLength, true);
        cd1v.setUint32(42, 0, true);
        cd1.set(e1Name, 46);

        const cd2 = new Uint8Array(46 + e2Name.byteLength);
        const cd2v = new DataView(cd2.buffer);
        cd2v.setUint32(0, 0x02014b50, true);
        cd2v.setUint16(4, 20, true);
        cd2v.setUint16(6, ddDeflated.byteLength, true);
        cd2v.setUint16(8, 0, true);
        cd2v.setUint16(10, 8, true);
        cd2v.setUint32(16, e2Crc, true);
        cd2v.setUint32(20, e2Deflated.byteLength, true);
        cd2v.setUint32(24, e2Data.byteLength, true);
        cd2v.setUint16(28, e2Name.byteLength, true);
        cd2v.setUint32(42, e2Offset, true);
        cd2.set(e2Name, 46);

        const cdStart = e1Lfh.byteLength + ddDeflated.byteLength + e1Dd.byteLength + e2Tail.byteLength;
        const eocd = new Uint8Array(22);
        const eocdv = new DataView(eocd.buffer);
        eocdv.setUint32(0, 0x06054b50, true);
        eocdv.setUint16(8, 2, true);
        eocdv.setUint16(10, 2, true);
        eocdv.setUint32(12, cd1.byteLength + cd2.byteLength, true);
        eocdv.setUint32(16, cdStart, true);

        const overlapDd = new Uint8Array(cdStart + cd1.byteLength + cd2.byteLength + 22);
        let cur = 0;
        for (const p of [e1Lfh, ddDeflated, e1Dd, e2Tail, cd1, cd2, eocd]) { overlapDd.set(p, cur); cur += p.byteLength; }
        expect(() => adapter.ReadZip(overlapDd)).toThrow(/Overlapping ZIP entries/i);

        // Directory entry with mismatched local header filename must fail in strict mode
        const badDirHeader = buildRawZipEntries([
            { RawName: 'visio/', LocalRawName: 'other/', Data: new Uint8Array(0) },
            { RawName: 'visio/ok.xml', Data: EncodeUtf8('<ok/>') },
        ]);
        expect(() => adapter.ReadZip(badDirHeader)).toThrow(/filename mismatch/i);

        // Directory entry carrying non-zero payload must fail in strict mode
        const payloadDir = buildRawZipEntries([
            { RawName: 'visio/', Data: EncodeUtf8('hidden-bytes') },
        ]);
        expect(() => adapter.ReadZip(payloadDir)).toThrow(/zero uncompressed size/i);
    });

    it('Cycle 8 F-7: keeps default non-strict Office ZIP extraction unchanged while rejecting encrypted flags and metadata truncation in strict mode', () => {
        const adapter = CreateDiagramArchiveAdapter();

        // Readable archive from BuildSafeZipArchive with only central-header encrypted flag bit 0 set
        const baseZip = BuildSafeZipArchive([{ Name: 'word/document.xml', Data: EncodeUtf8('<w:document/>') }]);
        const cdFlagZip = baseZip.slice();
        const cdView = new DataView(cdFlagZip.buffer, cdFlagZip.byteOffset, cdFlagZip.byteLength);
        const eocdOffset = cdFlagZip.byteLength - 22;
        const cdOffset = cdView.getUint32(eocdOffset + 16, true);
        cdView.setUint16(cdOffset + 8, cdView.getUint16(cdOffset + 8, true) | 0x0001, true);

        // Default (non-strict) Office extraction succeeds unchanged
        const defaultOut = ExtractSafeZipArchive(cdFlagZip);
        expect(DecodeUtf8(defaultOut.get('word/document.xml')!)).toBe('<w:document/>');

        // Strict mode rejects central encrypted flag
        expect(() => ExtractSafeZipArchive(cdFlagZip, { StrictHeaderValidation: true })).toThrow(/Encrypted ZIP archives are not supported/i);
        expect(() => adapter.ReadZip(cdFlagZip)).toThrow(/Encrypted/i);

        // Same control for local-header flag bit 0 set without central flag
        const lfhFlagZip = baseZip.slice();
        const lfhView = new DataView(lfhFlagZip.buffer, lfhFlagZip.byteOffset, lfhFlagZip.byteLength);
        lfhView.setUint16(6, lfhView.getUint16(6, true) | 0x0001, true);
        const defaultLfhOut = ExtractSafeZipArchive(lfhFlagZip);
        expect(DecodeUtf8(defaultLfhOut.get('word/document.xml')!)).toBe('<w:document/>');
        expect(() => ExtractSafeZipArchive(lfhFlagZip, { StrictHeaderValidation: true })).toThrow(/Encrypted/i);

        // Central-directory commentLen extending past EOF is tolerated for a single entry in default mode (base behavior) but rejected in strict mode
        const overCommentZip = baseZip.slice();
        const ocView = new DataView(overCommentZip.buffer, overCommentZip.byteOffset, overCommentZip.byteLength);
        ocView.setUint16(cdOffset + 32, 64, true);
        const defaultOcOut = ExtractSafeZipArchive(overCommentZip);
        expect(DecodeUtf8(defaultOcOut.get('word/document.xml')!)).toBe('<w:document/>');
        expect(() => ExtractSafeZipArchive(overCommentZip, { StrictHeaderValidation: true })).toThrow(/Truncated ZIP entry filename or metadata/i);
    });
});

/** Produces a buffer of length `len` (>= 4) whose IEEE CRC-32 equals `targetCrc` by patching the final 4 bytes. */
function craftBytesWithTargetCrc32(len: number, targetCrc: number): Uint8Array {
    const buf = new Uint8Array(len).fill(0x41);
    const poly = 0xedb88320;
    const revTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let b = 0; b < 8; b++) c = c & 1 ? poly ^ (c >>> 1) : c >>> 1;
        revTable[c >>> 24] = ((c << 8) ^ i) >>> 0;
    }
    const prefixCrc = ComputeZipCrc32(buf.subarray(0, len - 4)) ^ 0xffffffff;
    let state = (targetCrc ^ 0xffffffff) >>> 0;
    const patch = new Uint8Array(4);
    for (let i = 3; i >= 0; i--) {
        const top = state >>> 24;
        const entry = revTable[top]!;
        const idx = entry & 0xff;
        let prev = state;
        // Reverse one table step: state = crcTable[idx] ^ (prev >>> 8)
        let tbl = idx;
        for (let b = 0; b < 8; b++) tbl = tbl & 1 ? poly ^ (tbl >>> 1) : tbl >>> 1;
        prev = ((state ^ tbl) << 8) >>> 0;
        patch[i] = idx;
        state = prev;
    }
    let cur = prefixCrc >>> 0;
    for (let i = 0; i < 4; i++) {
        const byte = (patch[i]! ^ (cur & 0xff)) & 0xff;
        buf[len - 4 + i] = byte;
        let tbl = (cur ^ byte) & 0xff;
        for (let b = 0; b < 8; b++) tbl = tbl & 1 ? poly ^ (tbl >>> 1) : tbl >>> 1;
        cur = (tbl ^ (cur >>> 8)) >>> 0;
    }
    return buf;
}
