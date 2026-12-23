import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HARBOR_SECURITY_LIMITS, ResolveHarborSecurityLimits } from '../limits.js';
import { DecodeTarGzSafely, DecodeTarSafely } from '../tar-reader.js';

function createTarArchive(entries: Array<{ name: string; content: string; typeFlag?: string }>): Uint8Array {
    const blocks: Buffer[] = [];
    for (const entry of entries) {
        const contentBuf = Buffer.from(entry.content, 'utf8');
        const header = Buffer.alloc(512, 0);
        header.write(entry.name, 0, Math.min(entry.name.length, 100), 'utf8');
        header.write('0000644\0', 100, 8, 'ascii');
        header.write('0000000\0', 108, 8, 'ascii');
        header.write('0000000\0', 116, 8, 'ascii');
        header.write(`${contentBuf.byteLength.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
        header.write('00000000000\0', 136, 12, 'ascii');
        header.write('        ', 148, 8, 'ascii');
        header.write(entry.typeFlag ?? '0', 156, 1, 'ascii');
        header.write('ustar\0', 257, 6, 'ascii');
        header.write('00', 263, 2, 'ascii');

        let sum = 0;
        for (let i = 0; i < 512; i++) {
            sum += header[i];
        }
        header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
        blocks.push(header);

        if (contentBuf.byteLength > 0 && (entry.typeFlag ?? '0') === '0') {
            const padSize = Math.ceil(contentBuf.byteLength / 512) * 512;
            const dataBlock = Buffer.alloc(padSize, 0);
            contentBuf.copy(dataBlock);
            blocks.push(dataBlock);
        }
    }
    blocks.push(Buffer.alloc(1024, 0));
    return new Uint8Array(Buffer.concat(blocks));
}

describe('tar-reader', () => {
    const limits = DEFAULT_HARBOR_SECURITY_LIMITS;

    it('decodes a valid POSIX tar and tar.gz bundle without spawning external tools', () => {
        const tar = createTarArchive([
            { name: 'task.toml', content: '[task]\nid = "tar-ok"\n' },
            { name: 'instruction.md', content: '# Hello\n' },
        ]);
        const gz = new Uint8Array(gzipSync(tar));

        const fromTar = DecodeTarSafely(tar, limits);
        expect(fromTar.Issues).toEqual([]);
        expect(fromTar.Files.map(f => f.Path)).toEqual(['instruction.md', 'task.toml']);

        const fromGz = DecodeTarGzSafely(gz, limits);
        expect(fromGz.Issues).toEqual([]);
        expect(fromGz.Files.map(f => f.Path)).toEqual(['instruction.md', 'task.toml']);
    });

    it('rejects symlink and path-traversal entries inside tar archives', () => {
        const symTar = createTarArchive([
            { name: 'evil-link', content: '', typeFlag: '2' },
        ]);
        const symRes = DecodeTarSafely(symTar, limits);
        expect(symRes.Issues.some(i => i.Code === 'ARCHIVE_SYMLINK_FORBIDDEN')).toBe(true);

        const travTar = createTarArchive([
            { name: '../escape.txt', content: 'boom' },
        ]);
        const travRes = DecodeTarSafely(travTar, limits);
        expect(travRes.Issues.some(i => i.Code === 'PATH_TRAVERSAL')).toBe(true);
    });

    it('blocks bad tar checksums and gzip-bomb compression ratios', () => {
        const tar = createTarArchive([{ name: 'task.toml', content: 'x' }]);
        tar[5] ^= 0xff;
        expect(DecodeTarSafely(tar, limits).Issues.some(i => i.Code === 'ARCHIVE_INVALID_CHECKSUM')).toBe(true);

        const bombTar = createTarArchive([{ name: 'zeros.txt', content: 'A'.repeat(200_000) }]);
        const bombGz = new Uint8Array(gzipSync(bombTar));
        const tight = ResolveHarborSecurityLimits({ MaxCompressionRatio: 20 });
        const bombRes = DecodeTarGzSafely(bombGz, tight);
        expect(bombRes.Issues.some(i => i.Code === 'ARCHIVE_BOMB_RATIO')).toBe(true);
    });

    it('rejects negative and malformed tar size fields without looping or OOM (F1)', () => {
        const negativeSizes = ['-1', '-1000', '-777', '00001abc', '+000001'];
        for (const rawSize of negativeSizes) {
            const header = Buffer.alloc(512, 0);
            header.write('evil.txt', 0, 8, 'utf8');
            header.write('0000644\0', 100, 8, 'ascii');
            header.write('0000000\0', 108, 8, 'ascii');
            header.write('0000000\0', 116, 8, 'ascii');
            header.write(`${rawSize}\0`, 124, Math.min(rawSize.length + 1, 12), 'ascii');
            header.write('00000000000\0', 136, 12, 'ascii');
            header.write('        ', 148, 8, 'ascii');
            header.write('0', 156, 1, 'ascii');
            header.write('ustar\0', 257, 6, 'ascii');
            header.write('00', 263, 2, 'ascii');
            let sum = 0;
            for (let i = 0; i < 512; i++) sum += header[i];
            header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
            const archive = new Uint8Array(Buffer.concat([header, Buffer.alloc(1024, 0)]));
            const res = DecodeTarSafely(archive, limits);
            expect(res.Files).toEqual([]);
            expect(res.Issues.some(i => i.Code === 'ARCHIVE_INVALID_SIZE')).toBe(true);
        }

        // Negative GNU base-256 size (0x80 | 0x40 set)
        const b256Header = Buffer.alloc(512, 0);
        b256Header.write('neg-b256.txt', 0, 12, 'utf8');
        b256Header[124] = 0xff;
        b256Header.fill(0xff, 125, 136);
        b256Header.write('        ', 148, 8, 'ascii');
        b256Header.write('0', 156, 1, 'ascii');
        b256Header.write('ustar\0', 257, 6, 'ascii');
        b256Header.write('00', 263, 2, 'ascii');
        let sum = 0;
        for (let i = 0; i < 512; i++) sum += b256Header[i];
        b256Header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
        const b256Res = DecodeTarSafely(new Uint8Array(Buffer.concat([b256Header, Buffer.alloc(1024, 0)])), limits);
        expect(b256Res.Issues.some(i => i.Code === 'ARCHIVE_INVALID_SIZE')).toBe(true);
    });

    it('rejects negative PAX size headers (F1)', () => {
        const paxBody = formatPaxRecord('size', '-512');
        const paxHeader = buildRawTarHeader('PaxHeader/evil', Buffer.from(paxBody, 'utf8'), 'x', 'ustar\0');
        const fileHeader = buildRawTarHeader('evil.txt', Buffer.alloc(0), '0', 'ustar\0');
        const archive = new Uint8Array(Buffer.concat([...paxHeader, ...fileHeader, Buffer.alloc(1024, 0)]));
        const res = DecodeTarSafely(archive, limits);
        expect(res.Issues.some(i => i.Code === 'ARCHIVE_INVALID_SIZE')).toBe(true);
    });

    it('accepts common tar tool outputs: ./ prefixes, PAX x/g headers, GNU LongName, and GNU magic (F4)', () => {
        const paxRec = formatPaxRecord('path', 'tests/verify.sh');
        const globalRec = formatPaxRecord('comment', 'ignored');
        const longName = 'instruction.md';

        const blocks: Buffer[] = [
            ...buildRawTarHeader('./', Buffer.alloc(0), '5', 'ustar\0'),
            ...buildRawTarHeader('pax_global_header', Buffer.from(globalRec, 'utf8'), 'g', 'ustar\0'),
            ...buildRawTarHeader('./task.toml', Buffer.from('[task]\nid = "bsd-gnu"\n', 'utf8'), '0', 'ustar  '),
            ...buildRawTarHeader('././tests/', Buffer.alloc(0), '5', 'ustar\0'),
            ...buildRawTarHeader('PaxHeader/short', Buffer.from(paxRec, 'utf8'), 'x', 'ustar\0'),
            ...buildRawTarHeader('truncated', Buffer.from('#!/bin/sh\necho ok\n', 'utf8'), '0', 'ustar\0'),
            ...buildRawTarHeader('././@LongLink', Buffer.from(`${longName}\0`, 'utf8'), 'L', 'ustar  '),
            ...buildRawTarHeader('placeholder', Buffer.from('# Instruction\n', 'utf8'), '0', 'ustar  '),
            Buffer.alloc(1024, 0),
        ];

        const res = DecodeTarSafely(new Uint8Array(Buffer.concat(blocks)), limits);
        expect(res.Issues).toEqual([]);
        expect(res.Files.map(f => f.Path)).toEqual(['instruction.md', 'task.toml', 'tests/verify.sh']);
    });

    it('still blocks duplicate collisions after stripping leading ./ and rejects ../ traversal (F4)', () => {
        const dup = createTarArchive([
            { name: './task.toml', content: 'a' },
            { name: 'task.toml', content: 'b' },
        ]);
        expect(DecodeTarSafely(dup, limits).Issues.some(i => i.Code === 'PATH_DUPLICATE')).toBe(true);

        const trav = createTarArchive([
            { name: './../escape.txt', content: 'boom' },
        ]);
        expect(DecodeTarSafely(trav, limits).Issues.some(i => i.Code === 'PATH_TRAVERSAL')).toBe(true);
    });

    it('parses PAX records using UTF-8 byte lengths for non-ASCII paths and multi-record headers (F4)', () => {
        const utf8Path = 'docs/café-résumé-日本語.md';
        const multiPaxBody = [
            formatPaxRecord('comment', 'héllo wörld 🚀'),
            formatPaxRecord('path', utf8Path),
            formatPaxRecord('size', String(Buffer.byteLength('# UTF-8 ok\n', 'utf8'))),
        ].join('');
        const content = Buffer.from('# UTF-8 ok\n', 'utf8');

        const blocks: Buffer[] = [
            ...buildRawTarHeader('task.toml', Buffer.from('[task]\nid = "utf8-pax"\n', 'utf8'), '0', 'ustar\0'),
            ...buildRawTarHeader('instruction.md', Buffer.from('# Main\n', 'utf8'), '0', 'ustar\0'),
            ...buildRawTarHeader('PaxHeader/utf8', Buffer.from(multiPaxBody, 'utf8'), 'x', 'ustar\0'),
            ...buildRawTarHeader('short', content, '0', 'ustar\0'),
            Buffer.alloc(1024, 0),
        ];

        const res = DecodeTarSafely(new Uint8Array(Buffer.concat(blocks)), limits);
        expect(res.Issues).toEqual([]);
        expect(res.Files.map(f => f.Path)).toEqual([utf8Path, 'instruction.md', 'task.toml']);
        const matched = res.Files.find(f => f.Path === utf8Path);
        expect(Buffer.from(matched!.Content).toString('utf8')).toBe('# UTF-8 ok\n');
    });

    it('skips host OS metadata artifacts in tar archives while still rejecting symlinked ones (F7)', () => {
        const tar = createTarArchive([
            { name: 'task.toml', content: '[task]\nid = "host-clean"\n' },
            { name: 'instruction.md', content: '# Clean\n' },
            { name: '.DS_Store', content: 'finder-junk' },
            { name: '__MACOSX/._instruction.md', content: 'appledouble' },
            { name: '._task.toml', content: 'appledouble' },
            { name: 'Thumbs.db', content: 'win-junk' },
        ]);
        const res = DecodeTarSafely(tar, limits);
        expect(res.Issues).toEqual([]);
        expect(res.Files.map(f => f.Path)).toEqual(['instruction.md', 'task.toml']);

        const evilSym = createTarArchive([
            { name: '.DS_Store', content: '', typeFlag: '2' },
        ]);
        expect(DecodeTarSafely(evilSym, limits).Issues.some(i => i.Code === 'ARCHIVE_SYMLINK_FORBIDDEN')).toBe(true);
    });
});

function formatPaxRecord(key: string, value: string): string {
    const body = ` ${key}=${value}\n`;
    const bodyBytes = Buffer.byteLength(body, 'utf8');
    let len = bodyBytes + String(bodyBytes).length;
    while (String(len).length + bodyBytes !== len) {
        len = String(len).length + bodyBytes;
    }
    return `${len}${body}`;
}

function buildRawTarHeader(
    name: string,
    content: Buffer,
    typeFlag: string,
    magic: string,
): Buffer[] {
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Math.min(name.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${content.byteLength.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.write('        ', 148, 8, 'ascii');
    header.write(typeFlag, 156, 1, 'ascii');
    header.write(magic, 257, Math.min(magic.length, 8), 'ascii');
    if (magic === 'ustar\0') {
        header.write('00', 263, 2, 'ascii');
    }
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

    const result = [header];
    if (content.byteLength > 0) {
        const padSize = Math.ceil(content.byteLength / 512) * 512;
        const dataBlock = Buffer.alloc(padSize, 0);
        content.copy(dataBlock);
        result.push(dataBlock);
    }
    return result;
}
