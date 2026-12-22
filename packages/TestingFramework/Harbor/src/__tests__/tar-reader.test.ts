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
});
