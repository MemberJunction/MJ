import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CliHarnessError, CliHarnessQuotaError } from '../errors.js';

const mockSpawnState = vi.hoisted(() => ({
    nextChild: null as ChildProcessWithoutNullStreams | null,
}));

vi.mock('node:child_process', () => ({
    spawn: vi.fn(() => {
        if (!mockSpawnState.nextChild) {
            throw new Error('Test forgot to assign mockSpawnState.nextChild');
        }
        return mockSpawnState.nextChild;
    }),
}));

import { AntigravityAcpWorker } from '../AntigravityAcpWorker.js';

interface FakeChildControl {
    Child: ChildProcessWithoutNullStreams;
    Stdout: PassThrough;
    Stderr: PassThrough;
    ReceivedFrames: Array<Record<string, unknown>>;
    FailNextWriteWith: Error | null;
    KillAsExited: (exitCode: number | null) => void;
    SetOnFrame: (handler: (frame: Record<string, unknown>) => void) => void;
}

function createFakeAcpChild(): FakeChildControl {
    const emitter = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const receivedFrames: Array<Record<string, unknown>> = [];
    let onFrame: ((frame: Record<string, unknown>) => void) | null = null;
    let stdinBuffer = '';

    const control: FakeChildControl = {
        Child: null as unknown as ChildProcessWithoutNullStreams,
        Stdout: stdout,
        Stderr: stderr,
        ReceivedFrames: receivedFrames,
        FailNextWriteWith: null,
        KillAsExited: (exitCode: number | null) => {
            childObj.exitCode = exitCode;
            stdin.writable = false;
            emitter.emit('close', exitCode, null);
        },
        SetOnFrame: (handler) => {
            onFrame = handler;
        },
    };

    const stdin = new Writable({
        write(chunk, _encoding, callback) {
            if (control.FailNextWriteWith) {
                const err = control.FailNextWriteWith;
                control.FailNextWriteWith = null;
                callback(err);
                return;
            }
            stdinBuffer += chunk.toString('utf8');
            const lines = stdinBuffer.split(/\r?\n/);
            stdinBuffer = lines.pop() ?? '';
            for (const line of lines) {
                if (!line.trim()) continue;
                const parsed = JSON.parse(line) as Record<string, unknown>;
                receivedFrames.push(parsed);
                onFrame?.(parsed);
            }
            callback();
        },
    });

    const childObj = Object.assign(emitter, {
        stdin,
        stdout,
        stderr,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: vi.fn(() => true),
    }) as unknown as ChildProcessWithoutNullStreams;

    control.Child = childObj;
    return control;
}

function defaultWorkerOptions() {
    return {
        BinaryPath: 'agy',
        Model: 'gemini-4-neon-high',
        Env: {},
        Cwd: '/tmp',
        TurnTimeoutMs: 300_000, // 5-minute timeout to prove failures reject immediately without hanging
        VendorKey: 'Antigravity CLI',
    };
}

describe('AntigravityAcpWorker — liveness, stdin error, and session isolation', () => {
    beforeEach(() => {
        mockSpawnState.nextChild = null;
    });

    it('P1-1: rejects immediately (<100ms) when child dies between session/new and session/prompt', async () => {
        const fake = createFakeAcpChild();
        fake.SetOnFrame((frame) => {
            const id = frame['id'];
            const method = frame['method'];
            if (method === 'initialize') {
                fake.Stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } })}\n`);
            } else if (method === 'session/new') {
                fake.Stderr.write('fatal: worker crashed right after session/new\n');
                fake.Stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'sess-1' } })}\n`);
                // Child exits immediately before session/prompt can be written
                fake.KillAsExited(1);
            }
        });
        mockSpawnState.nextChild = fake.Child;

        const worker = await AntigravityAcpWorker.Create(defaultWorkerOptions());
        const startedAt = Date.now();
        await expect(worker.ExecuteTurn('Hello', undefined)).rejects.toBeInstanceOf(CliHarnessError);
        const elapsedMs = Date.now() - startedAt;

        expect(elapsedMs).toBeLessThan(100);
        await worker.Dispose();
    });

    it('P1-1: rejects immediately (<100ms) when stdin.write invokes its error callback', async () => {
        const fake = createFakeAcpChild();
        fake.SetOnFrame((frame) => {
            const id = frame['id'];
            const method = frame['method'];
            if (method === 'initialize') {
                fake.Stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } })}\n`);
            } else if (method === 'session/new') {
                fake.FailNextWriteWith = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
                fake.Stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 'sess-epipe' } })}\n`);
            }
        });
        mockSpawnState.nextChild = fake.Child;

        const worker = await AntigravityAcpWorker.Create(defaultWorkerOptions());
        const startedAt = Date.now();
        await expect(worker.ExecuteTurn('Trigger write error', undefined)).rejects.toBeInstanceOf(CliHarnessError);
        const elapsedMs = Date.now() - startedAt;

        expect(elapsedMs).toBeLessThan(100);
        await worker.Dispose();
    });

    it('P1-5: ignores stale session/update notifications with mismatched sessionId and captures non-JSON stdout tail on failure', async () => {
        const fake = createFakeAcpChild();
        let turnNum = 0;
        fake.SetOnFrame((frame) => {
            const id = frame['id'];
            const method = frame['method'];
            if (method === 'initialize') {
                fake.Stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } })}\n`);
            } else if (method === 'session/new') {
                turnNum += 1;
                fake.Stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: `sess-${turnNum}` } })}\n`);
            } else if (method === 'session/prompt' && turnNum === 1) {
                // Stale notification from another session must be ignored
                fake.Stdout.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                        sessionId: 'sess-stale-0',
                        update: { sessionUpdate: 'agent_message_chunk', content: { text: 'STALE BLEED ' } },
                    },
                })}\n`);
                // Matching active session notification must be captured
                fake.Stdout.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                        sessionId: 'sess-1',
                        update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Clean answer' } },
                    },
                })}\n`);
                fake.Stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: { model: 'gemini-4-neon-high' } })}\n`);
            } else if (method === 'session/prompt' && turnNum === 2) {
                // Non-JSON stdout error text before crash must be fed to ClassifyCliFailure
                fake.Stdout.write('HTTP 429: Subscription quota exceeded\n');
                fake.KillAsExited(1);
            }
        });
        mockSpawnState.nextChild = fake.Child;

        const worker = await AntigravityAcpWorker.Create(defaultWorkerOptions());
        const first = await worker.ExecuteTurn('First turn', undefined);
        expect(first.Content).toBe('Clean answer');
        expect(first.Content).not.toContain('STALE BLEED');

        await expect(worker.ExecuteTurn('Second turn', undefined)).rejects.toBeInstanceOf(CliHarnessQuotaError);
        await worker.Dispose();
    });
});
