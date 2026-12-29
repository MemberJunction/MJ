/**
 * @module @memberjunction/teams-app-manifest
 * @description A small zip writer with no dependencies. It stores files without compression,
 * which is enough for a Teams app package (one JSON file and two small icons).
 */

/** One file in a zip archive. */
export interface ZipEntry {
    /** File name at the archive root. No folders. */
    Name: string;
    Data: Uint8Array;
    /** Modification time written to the archive. Defaults to now. */
    ModifiedAt?: Date;
}

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50; // zip spec (APPNOTE 4.3.7)
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50; // zip spec (APPNOTE 4.3.12)
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50; // zip spec (APPNOTE 4.3.16)
const ZIP_VERSION = 20; // zip spec version 2.0: the lowest version for stored entries with a UTF-8 name flag
const UTF8_NAME_FLAG = 0x0800; // zip spec general purpose bit 11: the name is UTF-8
const STORED_METHOD = 0; // zip spec compression method 0: stored (no compression)
const LOCAL_HEADER_LENGTH = 30; // fixed part of a local file header, in bytes
const CENTRAL_HEADER_LENGTH = 46; // fixed part of a central directory header, in bytes
const END_RECORD_LENGTH = 22; // end of central directory record with no comment, in bytes
const MAX_ZIP_ENTRIES = 0xffff; // a zip without ZIP64 records counts entries in 16 bits
const MAX_ZIP_SIZE = 0xffffffff; // a zip without ZIP64 records stores sizes and offsets in 32 bits
const DOS_EPOCH_YEAR = 1980; // DOS dates count years from 1980

const crcTable = buildCrcTable();

/** The CRC-32 (IEEE 802.3) checksum that zip files use. */
export function Crc32(data: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Makes a zip archive with the files stored, not compressed, at the archive root.
 * @throws Error on a name with a folder part, on a name used twice, or when the archive is too big.
 */
export function CreateZipArchive(entries: ZipEntry[]): Buffer {
    assertEntriesAreValid(entries);
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const record = buildRecord(entry);
        localParts.push(localHeader(record), Buffer.from(entry.Data));
        centralParts.push(centralHeader(record, offset));
        offset += LOCAL_HEADER_LENGTH + record.Name.length + entry.Data.length;
    }
    const centralDirectory = Buffer.concat(centralParts);
    assertFits(offset + centralDirectory.length);
    return Buffer.concat([...localParts, centralDirectory, endRecord(entries.length, centralDirectory.length, offset)]);
}

interface EntryRecord {
    Name: Buffer;
    Crc: number;
    Size: number;
    DosTime: number;
    DosDate: number;
}

function buildRecord(entry: ZipEntry): EntryRecord {
    const modifiedAt = entry.ModifiedAt ?? new Date();
    return {
        Name: Buffer.from(entry.Name, 'utf8'),
        Crc: Crc32(entry.Data),
        Size: entry.Data.length,
        DosTime: (modifiedAt.getHours() << 11) | (modifiedAt.getMinutes() << 5) | Math.floor(modifiedAt.getSeconds() / 2),
        DosDate: (Math.max(modifiedAt.getFullYear() - DOS_EPOCH_YEAR, 0) << 9) | ((modifiedAt.getMonth() + 1) << 5) | modifiedAt.getDate(),
    };
}

/** Writes the fields that the local header and the central header share, starting at `at`. */
function writeSharedFields(header: Buffer, at: number, record: EntryRecord): void {
    header.writeUInt16LE(ZIP_VERSION, at);
    header.writeUInt16LE(UTF8_NAME_FLAG, at + 2);
    header.writeUInt16LE(STORED_METHOD, at + 4);
    header.writeUInt16LE(record.DosTime, at + 6);
    header.writeUInt16LE(record.DosDate, at + 8);
    header.writeUInt32LE(record.Crc, at + 10);
    header.writeUInt32LE(record.Size, at + 14);
    header.writeUInt32LE(record.Size, at + 18);
    header.writeUInt16LE(record.Name.length, at + 22);
}

function localHeader(record: EntryRecord): Buffer {
    const header = Buffer.alloc(LOCAL_HEADER_LENGTH);
    header.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, 0);
    writeSharedFields(header, 4, record);
    return Buffer.concat([header, record.Name]);
}

function centralHeader(record: EntryRecord, localOffset: number): Buffer {
    const header = Buffer.alloc(CENTRAL_HEADER_LENGTH);
    header.writeUInt32LE(CENTRAL_DIRECTORY_SIGNATURE, 0);
    header.writeUInt16LE(ZIP_VERSION, 4);
    writeSharedFields(header, 6, record);
    header.writeUInt32LE(localOffset, 42);
    return Buffer.concat([header, record.Name]);
}

function endRecord(entryCount: number, centralSize: number, centralOffset: number): Buffer {
    const record = Buffer.alloc(END_RECORD_LENGTH);
    record.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
    record.writeUInt16LE(entryCount, 8);
    record.writeUInt16LE(entryCount, 10);
    record.writeUInt32LE(centralSize, 12);
    record.writeUInt32LE(centralOffset, 16);
    return record;
}

function assertEntriesAreValid(entries: ZipEntry[]): void {
    if (entries.length > MAX_ZIP_ENTRIES) {
        throw new Error(`A zip archive holds at most ${MAX_ZIP_ENTRIES} files; got ${entries.length}.`);
    }
    const names = new Set<string>();
    for (const entry of entries) {
        if (!entry.Name || /[\\/]/.test(entry.Name) || entry.Name === '.' || entry.Name === '..') {
            throw new Error(`The zip entry name "${entry.Name}" must be a plain file name with no folder part.`);
        }
        if (names.has(entry.Name)) {
            throw new Error(`The zip entry name "${entry.Name}" is used more than once.`);
        }
        names.add(entry.Name);
    }
}

function assertFits(totalSize: number): void {
    if (totalSize > MAX_ZIP_SIZE) {
        throw new Error(`The zip archive would be ${totalSize} bytes; this writer supports at most ${MAX_ZIP_SIZE}.`);
    }
}

function buildCrcTable(): Uint32Array {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
}
