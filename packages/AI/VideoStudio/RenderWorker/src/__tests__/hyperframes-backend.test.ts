import type * as childProcess from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as hyperframesEngine from '@hyperframes/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execFileSpy = vi.fn();
const getFfmpegBinarySpy = vi.fn<() => string | Promise<string>>();
const getFfprobeBinarySpy = vi.fn<() => string | Promise<string>>();

vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof childProcess>();
    return {
        ...actual,
        execFile: (...args: unknown[]) => {
            if (execFileSpy.getMockImplementation()) {
                return execFileSpy(...args);
            }
            return (actual.execFile as (...a: unknown[]) => unknown)(...args);
        },
    };
});

vi.mock('@hyperframes/engine', async (importOriginal) => {
    const actual = await importOriginal<typeof hyperframesEngine>();
    return {
        ...actual,
        getFfmpegBinary: () => {
            if (getFfmpegBinarySpy.getMockImplementation()) {
                return getFfmpegBinarySpy();
            }
            return actual.getFfmpegBinary();
        },
        getFfprobeBinary: () => {
            if (getFfprobeBinarySpy.getMockImplementation()) {
                return getFfprobeBinarySpy();
            }
            return actual.getFfprobeBinary();
        },
    };
});

import { HyperFramesRenderBackend } from '../hyperframes-backend.js';

type ExecFileCallback = (err: Error | null, result?: { stdout: string; stderr: string }) => void;
type ExecFileOptionsArg = childProcess.ExecFileOptions | null | undefined;

describe('HyperFramesRenderBackend.Health', () => {
    let tempRoot = '';
    let fakeBrowserPath = '';
    let prevChromePath: string | undefined;

    beforeEach(async () => {
        tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-hf-health-test-'));
        fakeBrowserPath = path.join(tempRoot, 'fake-chrome-headless-shell');
        await fs.writeFile(fakeBrowserPath, '#!/bin/sh\n', 'utf8');

        prevChromePath = process.env.CHROME_PATH;
        process.env.CHROME_PATH = fakeBrowserPath;

        getFfmpegBinarySpy.mockImplementation(() => '/opt/bin/ffmpeg');
        getFfprobeBinarySpy.mockImplementation(() => '/opt/bin/ffprobe');
    });

    afterEach(async () => {
        execFileSpy.mockReset();
        getFfmpegBinarySpy.mockReset();
        getFfprobeBinarySpy.mockReset();

        if (prevChromePath === undefined) {
            delete process.env.CHROME_PATH;
        } else {
            process.env.CHROME_PATH = prevChromePath;
        }
        if (tempRoot) {
            await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
            tempRoot = '';
        }
    });

    it('returns Healthy: true with Errors: [] when HyperFrames, Chromium, ffmpeg, and ffprobe are all operational', async () => {
        const probedBinaries: Array<{ bin: string; args: string[] }> = [];
        execFileSpy.mockImplementation(
            (bin: string, args: readonly string[], _options: ExecFileOptionsArg, cb: ExecFileCallback) => {
                probedBinaries.push({ bin, args: [...args] });
                if (bin === fakeBrowserPath) {
                    cb(null, { stdout: 'Chromium 146.0.0.0\n', stderr: '' });
                } else if (bin === '/opt/bin/ffmpeg') {
                    cb(null, { stdout: 'ffmpeg version 7.1 Copyright (c) 2000-2024\n', stderr: '' });
                } else if (bin === '/opt/bin/ffprobe') {
                    cb(null, { stdout: 'ffprobe version 7.1 Copyright (c) 2007-2024\n', stderr: '' });
                } else {
                    cb(new Error(`Unexpected binary probe: ${bin}`));
                }
            },
        );

        const backend = new HyperFramesRenderBackend();
        const health = await backend.Health();

        expect(health.Healthy).toBe(true);
        expect(health.Errors).toEqual([]);
        expect(health.NodeVersion).toBe(process.version);
        expect(health.HyperFramesVersion.length).toBeGreaterThan(0);
        expect(health.ChromiumVersion).toBe('Chromium 146.0.0.0');
        expect(health.FfmpegVersion).toBe('ffmpeg version 7.1 Copyright (c) 2000-2024');
        expect(probedBinaries).toContainEqual({ bin: '/opt/bin/ffprobe', args: ['-version'] });
    });

    it('returns Healthy: false with an ffprobe error when ffmpeg works but ffprobe is missing (ENOENT)', async () => {
        execFileSpy.mockImplementation(
            (bin: string, _args: readonly string[], _options: ExecFileOptionsArg, cb: ExecFileCallback) => {
                if (bin === fakeBrowserPath) {
                    cb(null, { stdout: 'Chromium 146.0.0.0\n', stderr: '' });
                } else if (bin === '/opt/bin/ffmpeg') {
                    cb(null, { stdout: 'ffmpeg version 7.1\n', stderr: '' });
                } else if (bin === '/opt/bin/ffprobe') {
                    cb(new Error('spawn /opt/bin/ffprobe ENOENT'));
                } else {
                    cb(new Error(`Unexpected binary probe: ${bin}`));
                }
            },
        );

        const backend = new HyperFramesRenderBackend();
        const health = await backend.Health();

        expect(health.Healthy).toBe(false);
        expect(health.ChromiumVersion).toBe('Chromium 146.0.0.0');
        expect(health.FfmpegVersion).toBe('ffmpeg version 7.1');
        expect(health.Errors).toHaveLength(1);
        expect(health.Errors[0]).toMatch(/^ffprobe check failed:/);
        expect(health.Errors[0]).toContain('ENOENT');
    });

    it('falls back to PATH ffprobe when getFfprobeBinary() throws and fails cleanly when PATH ffprobe is unavailable', async () => {
        getFfprobeBinarySpy.mockImplementation(() => {
            throw new Error('ffprobe binary resolution failed');
        });
        execFileSpy.mockImplementation(
            (bin: string, _args: readonly string[], _options: ExecFileOptionsArg, cb: ExecFileCallback) => {
                if (bin === fakeBrowserPath) {
                    cb(null, { stdout: 'Chromium 146.0.0.0\n', stderr: '' });
                } else if (bin === '/opt/bin/ffmpeg') {
                    cb(null, { stdout: 'ffmpeg version 7.1\n', stderr: '' });
                } else if (bin === 'ffprobe') {
                    cb(new Error('spawn ffprobe ENOENT'));
                } else {
                    cb(new Error(`Unexpected binary probe: ${bin}`));
                }
            },
        );

        const backend = new HyperFramesRenderBackend();
        const health = await backend.Health();

        expect(health.Healthy).toBe(false);
        expect(health.Errors).toHaveLength(1);
        expect(health.Errors[0]).toMatch(/^ffprobe check failed:/);
        expect(health.Errors[0]).toContain('spawn ffprobe ENOENT');
    });

    it('succeeds when getFfprobeBinary() throws if fallback PATH ffprobe is operational', async () => {
        const probedBinaries: Array<{ bin: string; args: string[] }> = [];
        getFfprobeBinarySpy.mockImplementation(() => {
            throw new Error('ffprobe-static not installed');
        });
        execFileSpy.mockImplementation(
            (bin: string, args: readonly string[], _options: ExecFileOptionsArg, cb: ExecFileCallback) => {
                probedBinaries.push({ bin, args: [...args] });
                if (bin === fakeBrowserPath) {
                    cb(null, { stdout: 'Chromium 146.0.0.0\n', stderr: '' });
                } else if (bin === '/opt/bin/ffmpeg') {
                    cb(null, { stdout: 'ffmpeg version 7.1\n', stderr: '' });
                } else if (bin === 'ffprobe') {
                    cb(null, { stdout: 'ffprobe version 7.1\n', stderr: '' });
                } else {
                    cb(new Error(`Unexpected binary probe: ${bin}`));
                }
            },
        );

        const backend = new HyperFramesRenderBackend();
        const health = await backend.Health();

        expect(health.Healthy).toBe(true);
        expect(health.Errors).toEqual([]);
        expect(probedBinaries).toContainEqual({ bin: 'ffprobe', args: ['-version'] });
    });

    it('reports both ffmpeg and ffprobe errors when neither binary can execute', async () => {
        execFileSpy.mockImplementation(
            (bin: string, _args: readonly string[], _options: ExecFileOptionsArg, cb: ExecFileCallback) => {
                if (bin === fakeBrowserPath) {
                    cb(null, { stdout: 'Chromium 146.0.0.0\n', stderr: '' });
                } else if (bin === '/opt/bin/ffmpeg') {
                    cb(new Error('spawn /opt/bin/ffmpeg ENOENT'));
                } else if (bin === '/opt/bin/ffprobe') {
                    cb(new Error('spawn /opt/bin/ffprobe ENOENT'));
                } else {
                    cb(new Error(`Unexpected binary probe: ${bin}`));
                }
            },
        );

        const backend = new HyperFramesRenderBackend();
        const health = await backend.Health();

        expect(health.Healthy).toBe(false);
        expect(health.FfmpegVersion).toBeUndefined();
        expect(health.Errors).toHaveLength(2);
        expect(health.Errors.some((e) => e.startsWith('ffmpeg check failed:'))).toBe(true);
        expect(health.Errors.some((e) => e.startsWith('ffprobe check failed:'))).toBe(true);
    });
});
