import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_HARBOR_MAX_ARCHIVE_COMPRESSED_BYTES,
    DEFAULT_HARBOR_MAX_REWARD_BYTES,
} from '@memberjunction/testing-harbor';
import { HarborCommand } from '../commands/harbor';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function makeTarBuffer(entries: Array<{ name: string; content: string }>): Buffer {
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
        header.write('0', 156, 1, 'ascii');
        header.write('ustar\0', 257, 6, 'ascii');
        header.write('00', 263, 2, 'ascii');
        let sum = 0;
        for (let i = 0; i < 512; i++) sum += header[i];
        header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
        blocks.push(header);
        const padded = Buffer.alloc(Math.ceil(contentBuf.byteLength / 512) * 512, 0);
        contentBuf.copy(padded);
        blocks.push(padded);
    }
    blocks.push(Buffer.alloc(1024, 0));
    return Buffer.concat(blocks);
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('HarborCommand', () => {
    const cmd = new HarborCommand();

    it('validates, imports to JSON, exports back, and re-validates a Harbor bundle', () => {
        const work = makeTempDir('harbor-cli-');
        const srcDir = path.join(work, 'src');
        fs.mkdirSync(srcDir, { recursive: true });
        const pinnedImage = `ghcr.io/memberjunction/runner@sha256:${'b'.repeat(64)}`;
        fs.writeFileSync(
            path.join(srcDir, 'task.toml'),
            [
                '[task]',
                'id = "cli-roundtrip-01"',
                'title = "CLI Roundtrip"',
                'timeout_sec = 90',
                '[sandbox]',
                'provider = "Substrate"',
                'network_policy = "none"',
                `image = "${pinnedImage}"`,
                'allow_local_fallback = false',
                '',
            ].join('\n'),
        );
        const originalInstruction = '# CLI Task\nVerify exact multi-line output.\n\n- Check line 2\n';
        fs.writeFileSync(path.join(srcDir, 'instruction.md'), originalInstruction);

        const mappingOut = path.join(work, 'mapping.json');
        const imported = cmd.Import(srcDir, { OutputPath: mappingOut, IncludePreviews: true });
        expect(imported.Validation.IsValid).toBe(true);
        expect(imported.Mapping?.Configuration.harbor?.taskId).toBe('cli-roundtrip-01');
        expect(fs.existsSync(mappingOut)).toBe(true);

        const formatted = cmd.FormatReport(imported);
        expect(formatted).toContain('VALID');
        expect(formatted).toContain('cli-roundtrip-01');

        const exportDir = path.join(work, 'exported');
        const exported = cmd.Export(mappingOut, exportDir);
        expect(exported.Manifest.Task.Id).toBe('cli-roundtrip-01');
        expect(fs.readFileSync(path.join(exportDir, 'instruction.md'), 'utf8')).toBe(originalInstruction);

        const revalidated = cmd.Validate(exportDir, {
            RequirePinnedImage: true,
            RequireAirGappedNetwork: true,
        });
        expect(revalidated.Validation.IsValid).toBe(true);
        expect(revalidated.Validation.TaskDigestSha256).toBe(exported.TaskDigestSha256);
    });

    it('validates .tar.gz archives and parses reward files safely', () => {
        const work = makeTempDir('harbor-cli-gz-');
        const tar = makeTarBuffer([
            { name: 'task.toml', content: '[task]\nid = "gz-task"\n[sandbox]\nnetwork_policy = "none"\n' },
            { name: 'instruction.md', content: '# GZ Task\n' },
        ]);
        const gzPath = path.join(work, 'bundle.tar.gz');
        fs.writeFileSync(gzPath, gzipSync(tar));

        const res = cmd.Validate(gzPath);
        expect(res.SourceFormat).toBe('tar.gz');
        expect(res.Validation.IsValid).toBe(true);

        const rewardPath = path.join(work, 'reward.json');
        fs.writeFileSync(rewardPath, JSON.stringify({ aggregate: 0.85, passed: true, subscores: { core: 0.85 } }));
        const reward = cmd.ParseReward(rewardPath);
        expect(reward.Ok).toBe(true);
        expect(reward.Reward?.Aggregate).toBe(0.85);
    });

    it('rejects symlinked reward files', () => {
        const work = makeTempDir('harbor-cli-sym-');
        const real = path.join(work, 'real.txt');
        const link = path.join(work, 'link.txt');
        fs.writeFileSync(real, '1.0');
        fs.symlinkSync(real, link);

        const outcome = cmd.ParseReward(link);
        expect(outcome.Ok).toBe(false);
        expect(outcome.Error).toMatch(/regular non-symlink/i);
    });

    it('rejects directories and oversized reward files and symlinked archives via opened fd', () => {
        const work = makeTempDir('harbor-cli-fd-');
        const subDir = path.join(work, 'reward.json');
        fs.mkdirSync(subDir);
        const dirOutcome = cmd.ParseReward(subDir);
        expect(dirOutcome.Ok).toBe(false);
        expect(dirOutcome.Error).toMatch(/regular non-symlink/i);

        const hugeReward = path.join(work, 'huge-reward.txt');
        fs.writeFileSync(hugeReward, '1'.repeat(DEFAULT_HARBOR_MAX_REWARD_BYTES + 1));
        const hugeOutcome = cmd.ParseReward(hugeReward);
        expect(hugeOutcome.Ok).toBe(false);
        expect(hugeOutcome.Error).toMatch(/exceeds maximum/i);

        const realTar = path.join(work, 'real.tar');
        fs.writeFileSync(realTar, makeTarBuffer([]));
        const symTar = path.join(work, 'link.tar');
        fs.symlinkSync(realTar, symTar);
        expect(() => cmd.Validate(symTar)).toThrow(/regular non-symlink/i);

        const fakeTarDir = path.join(work, 'fake.tar');
        fs.mkdirSync(fakeTarDir);
        expect(() => cmd.Validate(fakeTarDir)).toThrow(/regular non-symlink/i);

        const hugeTar = path.join(work, 'huge.tar');
        fs.writeFileSync(hugeTar, Buffer.alloc(DEFAULT_HARBOR_MAX_ARCHIVE_COMPRESSED_BYTES + 1));
        expect(() => cmd.Validate(hugeTar)).toThrow(/exceeds maximum/i);
    });

    it('preserves network policy, task title, and verifier metadata on round-trip export (F5, F6)', () => {
        const work = makeTempDir('harbor-cli-rt-');
        const srcDir = path.join(work, 'src');
        fs.mkdirSync(srcDir, { recursive: true });
        const pinnedImage = `ghcr.io/memberjunction/runner@sha256:${'c'.repeat(64)}`;
        fs.writeFileSync(
            path.join(srcDir, 'task.toml'),
            [
                '[task]',
                'id = "cli-meta-rt"',
                'title = "Restricted Network Task"',
                '[sandbox]',
                `image = "${pinnedImage}"`,
                'network_policy = "restricted"',
                '[verifier]',
                'entrypoint = "tests/verify.sh"',
                'timeout_sec = 45',
                'reward_path = "custom/reward.json"',
                '',
            ].join('\n'),
        );
        fs.writeFileSync(path.join(srcDir, 'instruction.md'), '# Meta RT\n');

        const mappingOut = path.join(work, 'mapping.json');
        const imported = cmd.Import(srcDir, { OutputPath: mappingOut });
        expect(imported.Validation.IsValid).toBe(true);

        const exportDir = path.join(work, 'exported');
        const exported = cmd.Export(mappingOut, exportDir);
        expect(exported.Manifest.Task.Title).toBe('Restricted Network Task');
        expect(exported.Manifest.Sandbox?.NetworkPolicy).toBe('restricted');
        expect(exported.Manifest.Verifier).toEqual({
            Entrypoint: 'tests/verify.sh',
            TimeoutSec: 45,
            RewardPath: 'custom/reward.json',
        });
        expect(exported.Warnings.map(w => w.Code)).toContain('MISSING_VERIFIER_ENTRYPOINT');
        expect(exported.Warnings.map(w => w.Code)).toContain('SOURCE_DIGEST_MISMATCH');

        // Explicit NetworkPolicy override still takes precedence
        const exportOverrideDir = path.join(work, 'exported-override');
        const overridden = cmd.Export(mappingOut, exportOverrideDir, { NetworkPolicy: 'none' });
        expect(overridden.Manifest.Sandbox?.NetworkPolicy).toBe('none');
    });

    it('refuses to export into a non-empty directory and preserves pre-existing files (F1)', () => {
        const work = makeTempDir('harbor-cli-nonempty-');
        const mappingOut = path.join(work, 'mapping.json');
        fs.writeFileSync(
            mappingOut,
            JSON.stringify({
                Name: 'Harbor: Preserve Files',
                Configuration: {
                    schemaVersion: 1,
                    harbor: {
                        taskId: 'preserve-files-01',
                        taskDigestSha256: `sha256:${'d'.repeat(64)}`,
                    },
                },
            }),
        );

        const targetDir = path.join(work, 'existing');
        fs.mkdirSync(path.join(targetDir, 'subdir'), { recursive: true });
        fs.writeFileSync(path.join(targetDir, 'user.txt'), 'keep this');
        fs.writeFileSync(path.join(targetDir, 'subdir', 'data.json'), '{"ok":true}');

        expect(() => cmd.Export(mappingOut, targetDir)).toThrow(/non-empty/i);
        expect(fs.readFileSync(path.join(targetDir, 'user.txt'), 'utf8')).toBe('keep this');
        expect(fs.readFileSync(path.join(targetDir, 'subdir', 'data.json'), 'utf8')).toBe('{"ok":true}');
        expect(fs.existsSync(path.join(targetDir, 'task.toml'))).toBe(false);

        const emptyDir = path.join(work, 'empty');
        fs.mkdirSync(emptyDir, { recursive: true });
        const exported = cmd.Export(mappingOut, emptyDir);
        const revalidated = cmd.Validate(emptyDir);
        expect(revalidated.Validation.IsValid).toBe(true);
        expect(revalidated.Validation.TaskDigestSha256).toBe(exported.TaskDigestSha256);
    });

    it('escapes C0, DEL, and C1 control characters in FormatReport output (MR-5)', () => {
        const work = makeTempDir('harbor-cli-ctrl-');
        const srcDir = path.join(work, 'src');
        fs.mkdirSync(srcDir, { recursive: true });
        fs.writeFileSync(path.join(srcDir, 'task.toml'), '[task]\nbad = \x1b[2J\n');
        fs.writeFileSync(path.join(srcDir, 'instruction.md'), '# Control Char Test\n');

        const result = cmd.Validate(srcDir);
        expect(result.Validation.IsValid).toBe(false);
        expect(result.Validation.Issues.some(i => i.Code === 'INVALID_TASK_TOML')).toBe(true);

        const formatted = cmd.FormatReport(result);
        expect(formatted).not.toContain('\x1b');
        expect(formatted).toContain('\\x1b[2J');

        // Verify path, DEL (0x7f), C1 CSI (0x9b), and CR/LF inside FormatReport are escaped too
        const synthetic = {
            ...result,
            Validation: {
                ...result.Validation,
                Issues: [
                    {
                        Severity: 'error' as const,
                        Code: 'PATH_CONTROL_CHAR',
                        Path: 'dir/bad\x1b[31m\x7f\x9bname',
                        Message: 'Injected\r\x1b[2Jline',
                    },
                ],
            },
        };
        const sanitized = cmd.FormatReport(synthetic);
        expect(sanitized).not.toContain('\x1b');
        expect(sanitized).not.toContain('\x7f');
        expect(sanitized).not.toContain('\x9b');
        expect(sanitized).not.toContain('\r');
        expect(sanitized).toContain('\\x1b[31m\\x7f\\x9bname');
        expect(sanitized).toContain('Injected\\x0d\\x1b[2Jline');
    });
});
