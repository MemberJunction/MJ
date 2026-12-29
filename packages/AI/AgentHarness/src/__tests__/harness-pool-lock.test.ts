import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HarnessAccountPoolService, type HarnessAccountPoolOptions } from '../HarnessAccountPoolService.js';

const disk = vi.hoisted(() => ({ Full: false }));
vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    const writeFileSync: typeof actual.writeFileSync = (file, data, options) => {
        if (disk.Full && typeof file === 'number') {
            throw new Error('ENOSPC: no space left on device');
        }
        actual.writeFileSync(file, data, options);
    };
    return { ...actual, writeFileSync };
});

const DEAD_PID = 999999;

describe('HarnessAccountPoolService pool.json lock', () => {
    const service = HarnessAccountPoolService.Instance;
    let poolDir: string;
    let lockPath: string;

    beforeEach(() => {
        poolDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-pool-lock-'));
        lockPath = path.join(poolDir, 'pool.json.lock');
    });
    afterEach(() => { fs.rmSync(poolDir, { recursive: true, force: true }); });

    const lockRecord = (pid: number, nonce: string): string => JSON.stringify({ pid, acquiredAtMs: Date.now(), nonce });
    const options = (extra?: Partial<HarnessAccountPoolOptions>): HarnessAccountPoolOptions => ({
        poolDir, realHomeDir: poolDir, env: { HOME: poolDir }, ...extra,
    });

    it('waits for a live lock that another process takes during the stale check', () => {
        fs.writeFileSync(lockPath, lockRecord(DEAD_PID, 'dead'));
        const other = lockRecord(process.pid, 'other');
        let seenWhileOtherHolds: string | null = null;
        const isPidAlive = (pid: number): boolean => {
            if (pid === DEAD_PID) {
                fs.writeFileSync(lockPath, other);
                return false;
            }
            seenWhileOtherHolds = fs.readFileSync(lockPath, 'utf8');
            fs.unlinkSync(lockPath);
            return true;
        };
        service.SetStrategy('weighted', options({ isPidAlive }));
        expect(seenWhileOtherHolds).toBe(other);
        expect(fs.readdirSync(poolDir)).toEqual(['pool.json']);
    });

    it('releases only its own lock', () => {
        const other = lockRecord(process.pid, 'other');
        const original = service.SavePool;
        service.SavePool = (pool, opts) => {
            original.call(service, pool, opts);
            fs.writeFileSync(lockPath, other);
        };
        try {
            service.SetStrategy('weighted', options());
        } finally {
            service.SavePool = original;
        }
        expect(fs.readFileSync(lockPath, 'utf8')).toBe(other);
    });

    it('leaves no lock file when writing it fails', () => {
        disk.Full = true;
        try {
            expect(() => service.SetStrategy('weighted', options())).toThrow('ENOSPC');
        } finally {
            disk.Full = false;
        }
        expect(fs.existsSync(lockPath)).toBe(false);
    });

    it('takes over an empty lock file before the maximum wait', () => {
        fs.writeFileSync(lockPath, '');
        expect(service.SetStrategy('weighted', options()).strategy).toBe('weighted');
        expect(fs.existsSync(lockPath)).toBe(false);
    }, 10_000);

    it('lets timers run while an async lease request waits for the lock', async () => {
        service.SetIncludeOsDefaultLogin(false, options());
        const slot = service.AddSlot({ vendor: 'claude', slotId: 'claude-1' }, options());
        fs.writeFileSync(path.join(slot.slotDir, '.credentials.json'), '{}');
        fs.writeFileSync(lockPath, lockRecord(process.pid, 'other'));
        setTimeout(() => fs.unlinkSync(lockPath), 50);

        const lease = await service.AcquireSlotLeaseAsync({ vendor: 'claude' }, options());
        expect(lease?.slotId).toBe('claude-1');
        expect(fs.existsSync(lockPath)).toBe(false);
    });
});
