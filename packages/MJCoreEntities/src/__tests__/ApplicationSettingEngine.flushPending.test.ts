import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { ApplicationSettingEngine } from '../engines/ApplicationSettingEngine';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

describe('ApplicationSettingEngine.FlushPendingSettings in-flight synchronization', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('awaits an in-flight flush even when _pendingSettings is already empty', async () => {
        const provider = {
            InstanceConnectionString: 'mssql://application-setting-flush-in-flight',
        } as unknown as IMetadataProvider;
        const engine = ApplicationSettingEngine.GetProviderInstance(provider, ApplicationSettingEngine) as ApplicationSettingEngine;

        const saveV1 = deferred<boolean>();
        const setSettingSpy = vi.spyOn(engine, 'SetSetting').mockImplementation(() => saveV1.promise);

        engine.SetSettingDebounced('theme', 'dark');

        const firstFlush = engine.FlushPendingSettings();
        expect(setSettingSpy).toHaveBeenCalledTimes(1);

        let secondFlushResolved = false;
        const secondFlush = engine.FlushPendingSettings().then(() => {
            secondFlushResolved = true;
        });

        await Promise.resolve();
        await Promise.resolve();

        try {
            expect(secondFlushResolved).toBe(false);
        } finally {
            saveV1.resolve(true);
            await Promise.all([firstFlush, secondFlush]);
        }

        expect(secondFlushResolved).toBe(true);
    });

    it('awaits both the in-flight flush and any settings queued while it was running', async () => {
        const provider = {
            InstanceConnectionString: 'mssql://application-setting-flush-chained',
        } as unknown as IMetadataProvider;
        const engine = ApplicationSettingEngine.GetProviderInstance(provider, ApplicationSettingEngine) as ApplicationSettingEngine;

        const saveV1 = deferred<boolean>();
        const saveV2 = deferred<boolean>();
        let call = 0;
        const savedValues: string[] = [];
        vi.spyOn(engine, 'SetSetting').mockImplementation((_name: string, value: string) => {
            savedValues.push(value);
            return ++call === 1 ? saveV1.promise : saveV2.promise;
        });

        engine.SetSettingDebounced('theme', 'v1');
        const firstFlush = engine.FlushPendingSettings();

        engine.SetSettingDebounced('theme', 'v2');

        let secondFlushResolved = false;
        const secondFlush = engine.FlushPendingSettings().then(() => {
            secondFlushResolved = true;
        });

        saveV1.resolve(true);
        await firstFlush;
        await Promise.resolve();
        await Promise.resolve();

        expect(secondFlushResolved).toBe(false);
        expect(savedValues).toEqual(['v1', 'v2']);

        saveV2.resolve(true);
        await secondFlush;

        expect(secondFlushResolved).toBe(true);
    });
});
