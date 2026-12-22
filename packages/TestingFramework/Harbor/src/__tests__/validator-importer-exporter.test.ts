import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ExportHarborBundle, WriteHarborBundleToDirectory } from '../exporter.js';
import {
    ImportHarborBundleFromDirectory,
    ImportHarborBundleFromFiles,
} from '../importer.js';
import type { HarborBundleFile } from '../types.js';
import { ValidateHarborBundleFiles } from '../validator.js';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const PINNED_IMAGE = `ghcr.io/memberjunction/harbor-runner@sha256:${'a'.repeat(64)}`;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function makeValidBundleFiles(): HarborBundleFile[] {
    return [
        {
            Path: 'task.toml',
            Content: enc([
                '[task]',
                'id = "harbor-mj-sql-fls-017"',
                'title = "Billing FLS CSV Refactor"',
                'version = "1.0.0"',
                'timeout_sec = 180',
                'tags = ["FLS", "SQL"]',
                '',
                '[sandbox]',
                'provider = "Substrate"',
                'network_policy = "none"',
                `image = "${PINNED_IMAGE}"`,
                'separate_verifier = true',
                'allow_local_fallback = false',
                '',
                '[verifier]',
                'entrypoint = "tests/test.sh"',
                'reward_path = "logs/verifier/reward.json"',
                '',
            ].join('\n')),
        },
        {
            Path: 'instruction.md',
            Content: enc('# Harbor Task: harbor-mj-sql-fls-017\n\nFix FLS projection in CSV export.\n'),
        },
        {
            Path: 'tests/test.sh',
            Content: enc('#!/usr/bin/env bash\necho "inert verifier script"\n'),
        },
        {
            Path: 'reward.json',
            Content: enc(JSON.stringify({ aggregate: 0.94, passed: true, subscores: { fls: 1, tests: 0.88 } })),
        },
    ];
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('validator / importer / exporter', () => {
    it('imports a valid Harbor bundle into strongly-typed MJ: Tests configuration', () => {
        const result = ImportHarborBundleFromFiles(makeValidBundleFiles(), { IncludePreviews: true });
        expect(result.Validation.IsValid).toBe(true);
        expect(result.Validation.HasPinnedImage).toBe(true);
        expect(result.Validation.TaskDigestSha256).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(result.Validation.Reward?.Aggregate).toBe(0.94);
        expect(result.Validation.Files.find(f => f.Path === 'task.toml')?.TextPreview).toContain('harbor-mj-sql-fls-017');

        expect(result.Mapping).not.toBeNull();
        expect(result.Mapping?.Name).toBe('Harbor: Billing FLS CSV Refactor');
        expect(result.Mapping?.MaxExecutionTimeMS).toBe(180_000);
        expect(result.Mapping?.Configuration.schemaVersion).toBe(1);
        expect(result.Mapping?.Configuration.harbor).toEqual({
            taskId: 'harbor-mj-sql-fls-017',
            taskDigestSha256: result.Validation.TaskDigestSha256,
            imageDigest: PINNED_IMAGE,
            timeoutSec: 180,
        });
    });

    it('round-trips import -> export -> disk write -> directory re-import cleanly', () => {
        const imported = ImportHarborBundleFromFiles(makeValidBundleFiles());
        expect(imported.Mapping).not.toBeNull();

        const exported = ExportHarborBundle({
            Configuration: imported.Mapping!.Configuration,
            Name: 'Billing FLS CSV Refactor',
            Description: 'Fix FLS projection in CSV export.',
            Tags: ['FLS', 'SQL'],
            VerifierScript: '#!/usr/bin/env bash\necho "inert"\n',
            Reward: imported.Validation.Reward ?? undefined,
        });
        expect(exported.TaskDigestSha256).toMatch(/^sha256:[0-9a-f]{64}$/);

        const outDir = path.join(makeTempDir('harbor-export-'), 'bundle');
        WriteHarborBundleToDirectory(exported, outDir);

        const reimported = ImportHarborBundleFromDirectory(outDir, { IncludePreviews: true });
        expect(reimported.Validation.IsValid).toBe(true);
        expect(reimported.Validation.TaskDigestSha256).toBe(exported.TaskDigestSha256);
        expect(reimported.Mapping?.Configuration.harbor?.taskId).toBe('harbor-mj-sql-fls-017');
        expect(reimported.Mapping?.Configuration.harbor?.imageDigest).toBe(PINNED_IMAGE);
        expect(reimported.Mapping?.Configuration.harbor?.timeoutSec).toBe(180);
    });

    it('flags missing required files, unpinned images, non-air-gapped network, and local fallback', () => {
        const missing = ValidateHarborBundleFiles([{ Path: 'README.md', Content: enc('hi') }]);
        expect(missing.IsValid).toBe(false);
        expect(missing.Issues.map(i => i.Code)).toContain('MISSING_TASK_TOML');
        expect(missing.Issues.map(i => i.Code)).toContain('MISSING_INSTRUCTION_MD');

        const unsafeFiles: HarborBundleFile[] = [
            {
                Path: 'task.toml',
                Content: enc([
                    '[task]',
                    'id = "unsafe-task"',
                    'timeout_sec = 999999',
                    '[sandbox]',
                    'image = "ubuntu:latest"',
                    'network_policy = "allow"',
                    'allow_local_fallback = true',
                ].join('\n')),
            },
            { Path: 'instruction.md', Content: enc('# Test\n') },
        ];
        const report = ValidateHarborBundleFiles(unsafeFiles);
        expect(report.IsValid).toBe(false);
        expect(report.HasPinnedImage).toBe(false);
        const codes = report.Issues.map(i => i.Code);
        expect(codes).toContain('INVALID_TIMEOUT');
        expect(codes).toContain('IMAGE_NOT_DIGEST_PINNED');
        expect(codes).toContain('NETWORK_NOT_AIR_GAPPED');
        expect(codes).toContain('LOCAL_FALLBACK_FORBIDDEN');
    });

    it('refuses to write through symlinked directories, dangling symlinks, or hardlinks (F2)', () => {
        const work = makeTempDir('harbor-export-sym-');
        const outDir = path.join(work, 'out');
        const outside = path.join(work, 'outside');
        fs.mkdirSync(outDir, { recursive: true });
        fs.mkdirSync(outside, { recursive: true });

        const bundle = ExportHarborBundle({
            Configuration: {
                schemaVersion: 1,
                harbor: {
                    taskId: 'sym-export-guard',
                    taskDigestSha256: `sha256:${'0'.repeat(64)}`,
                    imageDigest: PINNED_IMAGE,
                    timeoutSec: 60,
                },
            },
            Name: 'Symlink Export Guard',
            VerifierScript: '#!/usr/bin/env bash\necho ok\n',
        });

        // Symlinked intermediate parent directory (must fail before writing ANY file)
        fs.symlinkSync(outside, path.join(outDir, 'tests'));
        expect(() => WriteHarborBundleToDirectory(bundle, outDir)).toThrow(/symlink/i);
        expect(fs.existsSync(path.join(outside, 'test.sh'))).toBe(false);
        expect(fs.existsSync(path.join(outDir, 'instruction.md'))).toBe(false);
        expect(fs.existsSync(path.join(outDir, 'task.toml'))).toBe(false);
        fs.unlinkSync(path.join(outDir, 'tests'));

        // Dangling symlink at target file path
        const danglingTarget = path.join(outside, 'pwned.md');
        fs.symlinkSync(danglingTarget, path.join(outDir, 'instruction.md'));
        expect(() => WriteHarborBundleToDirectory(bundle, outDir)).toThrow(/symlink/i);
        expect(fs.existsSync(danglingTarget)).toBe(false);
        fs.unlinkSync(path.join(outDir, 'instruction.md'));

        // Hard-linked target file
        const outsideHard = path.join(outside, 'shared.md');
        fs.writeFileSync(outsideHard, 'original');
        fs.linkSync(outsideHard, path.join(outDir, 'instruction.md'));
        expect(() => WriteHarborBundleToDirectory(bundle, outDir)).toThrow(/hard-linked/i);
        expect(fs.readFileSync(outsideHard, 'utf8')).toBe('original');
        fs.unlinkSync(path.join(outDir, 'instruction.md'));

        // Dangling symlink as output root directory itself
        const danglingRoot = path.join(work, 'dangling-root');
        fs.symlinkSync(path.join(outside, 'missing-dir'), danglingRoot);
        expect(() => WriteHarborBundleToDirectory(bundle, danglingRoot)).toThrow(/symlink/i);
        expect(fs.existsSync(path.join(outside, 'missing-dir'))).toBe(false);
    });

    it('supports upstream Harbor [metadata], [agent], and [environment] sections (F5)', () => {
        const upstreamToml = [
            'schema_version = "1.4"',
            '[task]',
            'id = "upstream-compat-01"',
            '[metadata]',
            'difficulty = "hard"',
            'category = "programming"',
            'tags = ["python", "linux"]',
            '[agent]',
            'timeout_sec = 120.0',
            '[environment]',
            `docker_image = "${PINNED_IMAGE}"`,
            'network_mode = "allowlist"',
            'memory_mb = 2048',
            'cpus = 2',
            '',
        ].join('\n');
        const res = ValidateHarborBundleFiles([
            { Path: 'task.toml', Content: enc(upstreamToml) },
            { Path: 'instruction.md', Content: enc('# Upstream Task\n') },
        ]);
        expect(res.IsValid).toBe(true);
        expect(res.Manifest?.Task.Version).toBe('1.4');
        expect(res.Manifest?.Task.Difficulty).toBe('hard');
        expect(res.Manifest?.Task.Category).toBe('programming');
        expect(res.Manifest?.Task.TimeoutSec).toBe(120);
        expect(res.Manifest?.Task.Tags).toEqual(['python', 'linux']);
        expect(res.Manifest?.Sandbox?.Image).toBe(PINNED_IMAGE);
        expect(res.Manifest?.Sandbox?.NetworkPolicy).toBe('restricted');
        expect(res.Manifest?.Sandbox?.MemoryMb).toBe(2048);
        expect(res.Manifest?.Sandbox?.CpuCount).toBe(2);
        expect(res.Issues.some(i => i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);
    });

    it('refuses to export invalid bundles its own importer would reject (F7)', () => {
        expect(() =>
            ExportHarborBundle({
                Configuration: {
                    schemaVersion: 1,
                    harbor: { taskId: 'bad task/id', taskDigestSha256: `sha256:${'0'.repeat(64)}` },
                },
                Name: 'Invalid Task ID',
            }),
        ).toThrow(/INVALID_TASK_ID/);

        expect(() =>
            ExportHarborBundle({
                Configuration: {
                    schemaVersion: 1,
                    harbor: { taskId: 'valid-id', taskDigestSha256: `sha256:${'0'.repeat(64)}`, timeoutSec: 999999 },
                },
                Name: 'Invalid Timeout',
            }),
        ).toThrow(/INVALID_TIMEOUT/);
    });

    it('does not save unpinned image tags into Configuration.harbor.imageDigest (F8)', () => {
        const res = ImportHarborBundleFromFiles([
            {
                Path: 'task.toml',
                Content: enc([
                    '[task]',
                    'id = "unpinned-tag-01"',
                    '[sandbox]',
                    'image = "ubuntu:latest"',
                    'network_policy = "none"',
                ].join('\n')),
            },
            { Path: 'instruction.md', Content: enc('# Unpinned\n') },
        ]);
        expect(res.Validation.IsValid).toBe(true);
        expect(res.Validation.HasPinnedImage).toBe(false);
        expect(res.Validation.Issues.some(i => i.Code === 'IMAGE_NOT_DIGEST_PINNED')).toBe(true);
        expect(res.Mapping?.Configuration.harbor?.imageDigest).toBeUndefined();
        const inputDef = JSON.parse(res.Mapping?.InputDefinition ?? '{}') as { sandboxPolicy?: { Image?: string } };
        expect(inputDef.sandboxPolicy?.Image).toBe('ubuntu:latest');
    });

    it('contains zero shell/container/dynamic-code execution primitives in src/', () => {
        const srcDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
        const sourceFiles = fs.readdirSync(srcDir).filter(name => name.endsWith('.ts'));
        const forbiddenPatterns = [
            /child_process/,
            /\bexecSync\b/,
            /\bspawnSync\b/,
            /\bexecFile\b/,
            /\beval\s*\(/,
            /new\s+Function\s*\(/,
            /docker\s+run/i,
        ];
        for (const fileName of sourceFiles) {
            const text = fs.readFileSync(path.join(srcDir, fileName), 'utf8');
            for (const pattern of forbiddenPatterns) {
                expect(text, `${fileName} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
            }
        }
    });
});
