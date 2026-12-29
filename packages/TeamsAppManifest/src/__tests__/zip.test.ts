import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { Crc32, CreateZipArchive } from '../zip.js';

interface ReadEntry {
    Name: string;
    Data: Buffer;
    Crc: number;
    Method: number;
}

/** Reads a zip through its central directory, the way unzip tools do. */
function readZip(zip: Buffer): ReadEntry[] {
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    const count = zip.readUInt16LE(end + 10);
    let offset = zip.readUInt32LE(end + 16);
    const entries: ReadEntry[] = [];
    for (let i = 0; i < count; i++) {
        expect(zip.readUInt32LE(offset)).toBe(0x02014b50);
        const method = zip.readUInt16LE(offset + 10);
        const crc = zip.readUInt32LE(offset + 16);
        const size = zip.readUInt32LE(offset + 20);
        const nameLength = zip.readUInt16LE(offset + 28);
        const extraLength = zip.readUInt16LE(offset + 30);
        const commentLength = zip.readUInt16LE(offset + 32);
        const localOffset = zip.readUInt32LE(offset + 42);
        const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
        expect(zip.readUInt32LE(localOffset)).toBe(0x04034b50);
        const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
        const raw = zip.subarray(dataStart, dataStart + size);
        entries.push({ Name: name, Data: method === 8 ? inflateRawSync(raw) : Buffer.from(raw), Crc: crc, Method: method });
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

describe('Crc32', () => {
    it('gives the standard check value for "123456789"', () => {
        expect(Crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    });

    it('gives 0 for no bytes', () => {
        expect(Crc32(new Uint8Array(0))).toBe(0);
    });
});

describe('CreateZipArchive', () => {
    it('writes stored entries that a zip reader gets back unchanged', () => {
        const zip = CreateZipArchive([
            { Name: 'manifest.json', Data: Buffer.from('{"a":1}') },
            { Name: 'color.png', Data: Buffer.from([0, 1, 2, 255]) },
        ]);
        const entries = readZip(zip);
        expect(entries.map((e) => e.Name)).toEqual(['manifest.json', 'color.png']);
        expect(entries[0].Data.toString()).toBe('{"a":1}');
        expect([...entries[1].Data]).toEqual([0, 1, 2, 255]);
        expect(entries[0].Crc).toBe(Crc32(Buffer.from('{"a":1}')));
        expect(entries.every((e) => e.Method === 0)).toBe(true);
    });

    it('writes an empty archive', () => {
        expect(readZip(CreateZipArchive([]))).toEqual([]);
    });

    it('refuses a name with a folder, a leading slash or a backslash', () => {
        expect(() => CreateZipArchive([{ Name: '../x.json', Data: Buffer.from('') }])).toThrow(/name/i);
        expect(() => CreateZipArchive([{ Name: '/x.json', Data: Buffer.from('') }])).toThrow(/name/i);
        expect(() => CreateZipArchive([{ Name: 'a\\x.json', Data: Buffer.from('') }])).toThrow(/name/i);
    });

    it('refuses the same name twice', () => {
        const entry = { Name: 'x.json', Data: Buffer.from('') };
        expect(() => CreateZipArchive([entry, entry])).toThrow(/x\.json/);
    });
});
