import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ComputeTaskDigestSha256 } from '../digest.js';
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

    it('accepts real upstream Harbor task.toml shapes without [task] or with [task].name (F2)', () => {
        const v1WithoutTask = [
            'version = "1.0"',
            '[metadata]',
            'author_name = "Alice"',
            'difficulty = "medium"',
            'category = "software-engineering"',
            '[verifier]',
            'timeout_sec = 300.0',
            'environment_mode = "separate"',
            '[agent]',
            'timeout_sec = 600.0',
            '[environment]',
            'build_timeout_sec = 600.0',
            'cpus = 2',
            'memory_mb = 4096',
            'storage_mb = 10240',
            'allow_internet = false',
            '',
        ].join('\n');
        const resNoTask = ValidateHarborBundleFiles([
            { Path: 'task.toml', Content: enc(v1WithoutTask) },
            { Path: 'instruction.md', Content: enc('# Benchmark\n') },
        ]);
        expect(resNoTask.IsValid).toBe(true);
        expect(resNoTask.Manifest?.Task.Id).toMatch(/^harbor-task-[0-9a-f]{12}$/);
        expect(resNoTask.Issues.some(i => i.Code === 'DERIVED_TASK_ID')).toBe(true);
        expect(resNoTask.Manifest?.Task.TimeoutSec).toBe(600);
        expect(resNoTask.Manifest?.Verifier?.TimeoutSec).toBe(300);
        expect(resNoTask.Manifest?.Sandbox?.SeparateVerifier).toBe(true);
        expect(resNoTask.Manifest?.Sandbox?.NetworkPolicy).toBe('none');

        const v14WithOrgName = [
            'schema_version = "1.4"',
            '[task]',
            'name = "my-org/my-task"',
            'authors = [{ name = "Jane Doe", email = "jane@example.com" }]',
            '[environment]',
            `docker_image = "${PINNED_IMAGE}"`,
            'allowed_hosts = [\n  "pypi.org",\n]',
            'network_mode = "allowlist"',
            '[verifier]',
            'timeout_sec = 120.0',
            '[[verifier.collect]]',
            'path = "logs/out.json"',
            '',
        ].join('\n');
        const resOrg = ValidateHarborBundleFiles([
            { Path: 'task.toml', Content: enc(v14WithOrgName) },
            { Path: 'instruction.md', Content: enc('# Org Task\n') },
        ]);
        expect(resOrg.IsValid).toBe(true);
        expect(resOrg.Manifest?.Task.Id).toBe('my-org--my-task');
        expect(resOrg.Manifest?.Task.Title).toBe('my-org/my-task');
        expect(resOrg.Manifest?.Sandbox?.NetworkPolicy).toBe('restricted');

        // Manifest with neither [task] nor any upstream section still fails
        const emptyManifest = ValidateHarborBundleFiles([
            { Path: 'task.toml', Content: enc('[unrelated]\nfoo = 1\n') },
            { Path: 'instruction.md', Content: enc('# Bad\n') },
        ]);
        expect(emptyManifest.IsValid).toBe(false);
        expect(emptyManifest.Issues.some(i => i.Code === 'MISSING_TASK_SECTION')).toBe(true);
    });

    it('fails closed when RequirePinnedImage or RequireAirGappedNetwork is set and fields are absent (F3)', () => {
        const noSandbox = [
            { Path: 'task.toml', Content: enc('[task]\nid = "no-sandbox-01"\n') },
            { Path: 'instruction.md', Content: enc('# Test\n') },
        ];
        const resNoSandbox = ValidateHarborBundleFiles(noSandbox, {
            RequirePinnedImage: true,
            RequireAirGappedNetwork: true,
        });
        expect(resNoSandbox.IsValid).toBe(false);
        expect(resNoSandbox.Issues.filter(i => i.Severity === 'error').map(i => i.Code)).toContain('IMAGE_NOT_DIGEST_PINNED');
        expect(resNoSandbox.Issues.filter(i => i.Severity === 'error').map(i => i.Code)).toContain('NETWORK_NOT_AIR_GAPPED');

        const emptySandbox = [
            { Path: 'task.toml', Content: enc('[task]\nid = "empty-sandbox-01"\n[sandbox]\nprovider = "Substrate"\n') },
            { Path: 'instruction.md', Content: enc('# Test\n') },
        ];
        const resPinnedOnly = ValidateHarborBundleFiles(emptySandbox, { RequirePinnedImage: true });
        expect(resPinnedOnly.IsValid).toBe(false);
        expect(resPinnedOnly.Issues.some(i => i.Severity === 'error' && i.Code === 'IMAGE_NOT_DIGEST_PINNED')).toBe(true);

        const resAirGapOnly = ValidateHarborBundleFiles(emptySandbox, { RequireAirGappedNetwork: true });
        expect(resAirGapOnly.IsValid).toBe(false);
        expect(resAirGapOnly.Issues.some(i => i.Severity === 'error' && i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);
    });

    it('preserves task title (no double "Harbor: " prefix) and verifier settings across export/re-import (F6)', () => {
        const files: HarborBundleFile[] = [
            {
                Path: 'task.toml',
                Content: enc([
                    '[task]',
                    'id = "roundtrip-meta-01"',
                    'title = "Custom Verifier Task"',
                    'timeout_sec = 90',
                    '[sandbox]',
                    `image = "${PINNED_IMAGE}"`,
                    'network_policy = "none"',
                    '[verifier]',
                    'entrypoint = "tests/custom.sh"',
                    'timeout_sec = 45',
                    'reward_path = "out/reward.json"',
                    '',
                ].join('\n')),
            },
            { Path: 'instruction.md', Content: enc('# Custom Verifier\n') },
            { Path: 'tests/custom.sh', Content: enc('#!/bin/sh\necho ok\n') },
        ];
        const imported = ImportHarborBundleFromFiles(files);
        expect(imported.Validation.IsValid).toBe(true);
        const exported = ExportHarborBundle({
            Configuration: imported.Mapping!.Configuration,
            Name: imported.Mapping!.Name,
            Verifier: imported.Validation.Manifest?.Verifier,
            VerifierScript: '#!/bin/sh\necho ok\n',
        });
        expect(exported.Manifest.Task.Title).toBe('Custom Verifier Task');
        expect(exported.Manifest.Verifier).toEqual({
            Entrypoint: 'tests/custom.sh',
            TimeoutSec: 45,
            RewardPath: 'out/reward.json',
        });
        expect(exported.Files.some(f => f.Path === 'tests/custom.sh')).toBe(true);

        const reimported = ImportHarborBundleFromFiles(exported.Files);
        expect(reimported.Mapping?.Name).toBe('Harbor: Custom Verifier Task');
        expect(reimported.Validation.Manifest?.Verifier).toEqual({
            Entrypoint: 'tests/custom.sh',
            TimeoutSec: 45,
            RewardPath: 'out/reward.json',
        });
    });

    it('excludes host artifacts from taskDigestSha256 and refuses non-empty export directories without deleting files (F1)', () => {
        const work = makeTempDir('harbor-clean-digest-');
        const srcDir = path.join(work, 'src');
        fs.mkdirSync(path.join(srcDir, '__MACOSX'), { recursive: true });
        fs.writeFileSync(path.join(srcDir, 'task.toml'), '[task]\nid = "digest-clean"\n[sandbox]\nnetwork_policy = "none"\n');
        fs.writeFileSync(path.join(srcDir, 'instruction.md'), '# Clean\n');
        const cleanImport = ImportHarborBundleFromDirectory(srcDir);

        fs.writeFileSync(path.join(srcDir, '.DS_Store'), 'junk');
        fs.writeFileSync(path.join(srcDir, 'Thumbs.db'), 'junk');
        fs.writeFileSync(path.join(srcDir, '._task.toml'), 'junk');
        fs.writeFileSync(path.join(srcDir, '__MACOSX', '._instruction.md'), 'junk');
        const dirtyImport = ImportHarborBundleFromDirectory(srcDir);
        expect(dirtyImport.Validation.TaskDigestSha256).toBe(cleanImport.Validation.TaskDigestSha256);

        // Non-empty export destination must be refused and every unrelated file/subdir must survive
        const nonEmptyDir = path.join(work, 'non-empty');
        fs.mkdirSync(path.join(nonEmptyDir, 'notes'), { recursive: true });
        fs.writeFileSync(path.join(nonEmptyDir, 'keep-me.txt'), 'precious user data');
        fs.writeFileSync(path.join(nonEmptyDir, 'notes', 'old.md'), 'do not delete');

        const exported = ExportHarborBundle({
            Configuration: {
                schemaVersion: 1,
                harbor: { taskId: 'digest-clean', taskDigestSha256: `sha256:${'0'.repeat(64)}` },
            },
            Name: 'Harbor: digest-clean',
        });
        expect(() => WriteHarborBundleToDirectory(exported, nonEmptyDir)).toThrow(/non-empty/i);
        expect(fs.readFileSync(path.join(nonEmptyDir, 'keep-me.txt'), 'utf8')).toBe('precious user data');
        expect(fs.readFileSync(path.join(nonEmptyDir, 'notes', 'old.md'), 'utf8')).toBe('do not delete');
        expect(fs.existsSync(path.join(nonEmptyDir, 'task.toml'))).toBe(false);
        expect(fs.existsSync(path.join(nonEmptyDir, 'instruction.md'))).toBe(false);

        // Exporting into an existing empty directory succeeds with exact re-import digest
        const emptyDir = path.join(work, 'empty-target');
        fs.mkdirSync(emptyDir, { recursive: true });
        WriteHarborBundleToDirectory(exported, emptyDir);
        const reimported = ImportHarborBundleFromDirectory(emptyDir);
        expect(reimported.Validation.TaskDigestSha256).toBe(exported.TaskDigestSha256);
    });

    it('warns on missing verifier entrypoint and source digest mismatch when exporting a mapping (F2)', () => {
        const incomplete = ExportHarborBundle({
            Configuration: {
                schemaVersion: 1,
                harbor: {
                    taskId: 'incomplete-export-01',
                    taskDigestSha256: `sha256:${'f'.repeat(64)}`,
                },
            },
            Name: 'Harbor: Incomplete Export',
            Verifier: {
                Entrypoint: 'tests/verify.sh',
                RewardPath: 'logs/verifier/reward.json',
            },
        });
        const codes = incomplete.Warnings.map(w => w.Code);
        expect(codes).toContain('MISSING_VERIFIER_ENTRYPOINT');
        expect(codes).toContain('SOURCE_DIGEST_MISMATCH');
        expect(incomplete.Warnings.every(w => w.Severity === 'warning')).toBe(true);

        // When verifier entrypoint is supplied and source digest matches, no warnings are emitted
        const baseline = ExportHarborBundle({
            Configuration: {
                schemaVersion: 1,
                harbor: {
                    taskId: 'complete-export-01',
                    taskDigestSha256: `sha256:${'0'.repeat(64)}`,
                },
            },
            Name: 'Harbor: Complete Export',
            Verifier: {
                Entrypoint: 'tests/verify.sh',
                RewardPath: 'logs/verifier/reward.json',
            },
            VerifierScript: '#!/usr/bin/env bash\necho ok\n',
        });
        const exactMatch = ExportHarborBundle({
            Configuration: {
                schemaVersion: 1,
                harbor: {
                    taskId: 'complete-export-01',
                    taskDigestSha256: baseline.TaskDigestSha256,
                },
            },
            Name: 'Harbor: Complete Export',
            Verifier: {
                Entrypoint: 'tests/verify.sh',
                RewardPath: 'logs/verifier/reward.json',
            },
            VerifierScript: '#!/usr/bin/env bash\necho ok\n',
        });
        expect(exactMatch.Warnings).toEqual([]);
    });

    it('maps upstream network_mode = "no-network" to air-gapped "none" and imports cleanly (MR-1)', () => {
        const files: HarborBundleFile[] = [
            {
                Path: 'task.toml',
                Content: enc([
                    '[task]',
                    'name = "org/airgapped-task"',
                    '[environment]',
                    `docker_image = "${PINNED_IMAGE}"`,
                    'network_mode = "no-network"',
                    '',
                ].join('\n')),
            },
            { Path: 'instruction.md', Content: enc('# Air-gapped upstream task\n') },
        ];

        const defaultReport = ValidateHarborBundleFiles(files);
        expect(defaultReport.IsValid).toBe(true);
        expect(defaultReport.Manifest?.Sandbox?.NetworkPolicy).toBe('none');
        expect(defaultReport.Issues.some(i => i.Code === 'INVALID_NETWORK_POLICY')).toBe(false);
        expect(defaultReport.Issues.some(i => i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(false);

        const strictImport = ImportHarborBundleFromFiles(files, { RequireAirGappedNetwork: true });
        expect(strictImport.Validation.IsValid).toBe(true);
        expect(strictImport.Validation.Manifest?.Sandbox?.NetworkPolicy).toBe('none');
        expect(strictImport.Mapping).not.toBeNull();
        expect(strictImport.Mapping?.Configuration.harbor?.taskId).toBe('org--airgapped-task');

        // Invalid network_mode error message lists "no-network"
        const invalidReport = ValidateHarborBundleFiles([
            {
                Path: 'task.toml',
                Content: enc('[task]\nname = "org/x"\n[environment]\nnetwork_mode = "bogus"\n'),
            },
            { Path: 'instruction.md', Content: enc('# Invalid\n') },
        ]);
        expect(invalidReport.IsValid).toBe(false);
        const invalidIssue = invalidReport.Issues.find(i => i.Code === 'INVALID_NETWORK_POLICY');
        expect(invalidIssue?.Message).toContain('"no-network"');
    });

    it('checks [agent] and [verifier] network_mode overrides under RequireAirGappedNetwork (MR-2)', () => {
        const agentPublicFiles: HarborBundleFile[] = [
            {
                Path: 'task.toml',
                Content: enc([
                    '[task]',
                    'name = "org/agent-public"',
                    '[environment]',
                    'allow_internet = false',
                    '[agent]',
                    'network_mode = "public"',
                    '',
                ].join('\n')),
            },
            { Path: 'instruction.md', Content: enc('# Agent public\n') },
        ];
        const agentWarn = ValidateHarborBundleFiles(agentPublicFiles);
        expect(agentWarn.IsValid).toBe(true);
        expect(agentWarn.Manifest?.Sandbox?.NetworkPolicy).toBe('allow');
        expect(agentWarn.Issues.some(i => i.Severity === 'warning' && i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);

        const agentStrict = ValidateHarborBundleFiles(agentPublicFiles, { RequireAirGappedNetwork: true });
        expect(agentStrict.IsValid).toBe(false);
        expect(agentStrict.Manifest?.Sandbox?.NetworkPolicy).toBe('allow');
        expect(agentStrict.Issues.some(i => i.Severity === 'error' && i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);

        const verifierPublicFiles: HarborBundleFile[] = [
            {
                Path: 'task.toml',
                Content: enc([
                    '[task]',
                    'name = "org/verifier-public"',
                    '[environment]',
                    'network_mode = "no-network"',
                    '[verifier]',
                    'network_mode = "public"',
                    '',
                ].join('\n')),
            },
            { Path: 'instruction.md', Content: enc('# Verifier public\n') },
        ];
        const verifierStrict = ValidateHarborBundleFiles(verifierPublicFiles, { RequireAirGappedNetwork: true });
        expect(verifierStrict.IsValid).toBe(false);
        expect(verifierStrict.Manifest?.Sandbox?.NetworkPolicy).toBe('allow');
        expect(verifierStrict.Issues.some(i => i.Severity === 'error' && i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);

        const verifierAllowlistFiles: HarborBundleFile[] = [
            {
                Path: 'task.toml',
                Content: enc([
                    '[task]',
                    'name = "org/verifier-allowlist"',
                    '[environment]',
                    'network_mode = "no-network"',
                    '[verifier]',
                    'network_mode = "allowlist"',
                    '',
                ].join('\n')),
            },
            { Path: 'instruction.md', Content: enc('# Verifier allowlist\n') },
        ];
        const verifierAllowlistStrict = ValidateHarborBundleFiles(verifierAllowlistFiles, { RequireAirGappedNetwork: true });
        expect(verifierAllowlistStrict.IsValid).toBe(false);
        expect(verifierAllowlistStrict.Manifest?.Sandbox?.NetworkPolicy).toBe('restricted');
        expect(verifierAllowlistStrict.Issues.some(i => i.Severity === 'error' && i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);

        // Agent override alone with no [sandbox] or [environment] still triggers NETWORK_NOT_AIR_GAPPED
        const agentOnlyStrict = ValidateHarborBundleFiles(
            [
                {
                    Path: 'task.toml',
                    Content: enc('[task]\nname = "org/agent-only"\n[agent]\nnetwork_mode = "public"\n'),
                },
                { Path: 'instruction.md', Content: enc('# Agent only\n') },
            ],
            { RequireAirGappedNetwork: true },
        );
        expect(agentOnlyStrict.IsValid).toBe(false);
        expect(agentOnlyStrict.Manifest?.Sandbox?.NetworkPolicy).toBe('allow');
        expect(agentOnlyStrict.Issues.some(i => i.Severity === 'error' && i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);

        // Single phase declaring no-network without a baseline fails closed under RequireAirGappedNetwork
        const agentAirGapOnlyStrict = ValidateHarborBundleFiles(
            [
                {
                    Path: 'task.toml',
                    Content: enc('[task]\nname = "org/agent-airgap-only"\n[agent]\nnetwork_mode = "no-network"\n'),
                },
                { Path: 'instruction.md', Content: enc('# Agent airgap only\n') },
            ],
            { RequireAirGappedNetwork: true },
        );
        expect(agentAirGapOnlyStrict.IsValid).toBe(false);
        expect(agentAirGapOnlyStrict.Issues.some(i => i.Severity === 'error' && i.Code === 'NETWORK_NOT_AIR_GAPPED')).toBe(true);

        // Both agent and verifier explicitly no-network (no baseline) passes strict air-gapped check
        const bothPhasesAirGap = ValidateHarborBundleFiles(
            [
                {
                    Path: 'task.toml',
                    Content: enc([
                        '[task]',
                        'name = "org/both-airgap"',
                        '[agent]',
                        'network_mode = "no-network"',
                        '[verifier]',
                        'network_mode = "no-network"',
                        '',
                    ].join('\n')),
                },
                { Path: 'instruction.md', Content: enc('# Both airgap\n') },
            ],
            { RequireAirGappedNetwork: true },
        );
        expect(bothPhasesAirGap.IsValid).toBe(true);
        expect(bothPhasesAirGap.Manifest?.Sandbox?.NetworkPolicy).toBe('none');
    });

    it('rejects 5,000 nested TOML array brackets cleanly with INVALID_TASK_TOML and no stack overflow (MR-3)', () => {
        const nested = `${'['.repeat(5000)}${']'.repeat(5000)}`;
        const report = ValidateHarborBundleFiles([
            { Path: 'task.toml', Content: enc(`[task]\nid = "deep-arr"\nx = ${nested}\n`) },
            { Path: 'instruction.md', Content: enc('# Deep array\n') },
        ]);
        expect(report.IsValid).toBe(false);
        expect(report.Issues.some(i => i.Code === 'INVALID_TASK_TOML')).toBe(true);
    });

    it('persists canonical bundleFiles in InputDefinition matching taskDigestSha256 (PR-3)', () => {
        const res = ImportHarborBundleFromFiles(
            [
                { Path: 'task.toml', Content: enc('[task]\nid = "bundle-persist"\n') },
                { Path: 'instruction.md', Content: enc('# Solve it\n') },
                { Path: 'tests/test.sh', Content: enc('#!/bin/sh\necho ok\n') },
            ],
        );
        expect(res.Validation.IsValid).toBe(true);
        const inputDef = JSON.parse(res.Mapping!.InputDefinition) as {
            taskDigestSha256: string;
            bundleFiles?: Array<{ Path: string; ContentBase64: string }>;
        };
        expect(inputDef.bundleFiles).toBeDefined();
        expect(inputDef.bundleFiles?.map(f => f.Path)).toEqual(['instruction.md', 'task.toml', 'tests/test.sh']);
        const recomputed = ComputeTaskDigestSha256(
            inputDef.bundleFiles!.map(f => ({ Path: f.Path, Content: new Uint8Array(Buffer.from(f.ContentBase64, 'base64')) })),
        );
        expect(recomputed).toBe(inputDef.taskDigestSha256);
    });
});
