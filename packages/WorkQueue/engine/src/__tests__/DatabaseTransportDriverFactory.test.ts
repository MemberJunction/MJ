import { describe, it, expect, afterEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { SetProductionStatus } from '@memberjunction/core';
import { TRANSPORT_ROW_FIXTURE } from '@memberjunction/work-queue-base/testing';
import { BaseTransportDriverFactory } from '../transports/BaseTransportDriverFactory';
import { DatabaseTransportDriverFactory } from '../transports/database/DatabaseTransportDriverFactory';
import { DatabaseTransportDriver } from '../transports/database/DatabaseTransportDriver';
import { MJWorkLogger } from '../logging/MJWorkLogger';
import { RecordingExecutor, TestDeps } from './fakes';

describe('DatabaseTransportDriverFactory', () => {
    it('is registered under the Database driver class', () => {
        const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseTransportDriverFactory>(BaseTransportDriverFactory, 'Database');
        expect(resolution.Resolved).toBe(true);
        expect(resolution.Instance).toBeInstanceOf(DatabaseTransportDriverFactory);
    });

    it('builds a Database driver from the deps executor', async () => {
        const executor = new RecordingExecutor();
        const driver = await new DatabaseTransportDriverFactory().Create(TRANSPORT_ROW_FIXTURE, TestDeps(executor));
        expect(driver).toBeInstanceOf(DatabaseTransportDriver);
        expect(driver.Name).toBe('Database');
    });
});

describe('MJWorkLogger', () => {
    const originalNodeEnv = process.env.NODE_ENV;

    afterEach(() => {
        SetProductionStatus(false);
        if (originalNodeEnv === undefined) {
            delete process.env.NODE_ENV;
        } else {
            process.env.NODE_ENV = originalNodeEnv;
        }
        vi.restoreAllMocks();
    });

    it('implements every WorkLogger method without throwing', () => {
        const logger = new MJWorkLogger('[Test]');
        expect(() => {
            logger.Info('info', { a: 1 });
            logger.Warn('warn');
            logger.Error('error', new Error('boom'));
        }).not.toThrow();
    });

    it('emits Info and Warn output when NODE_ENV=production', () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        process.env.NODE_ENV = 'production';
        SetProductionStatus(true);

        const logger = new MJWorkLogger('[mj queue work]');
        logger.Info('Host started', { Running: 1 });
        logger.Warn('Handler slow', { DeliveryID: 'd1' });

        expect(logSpy).toHaveBeenCalledWith('[mj queue work] Host started {"Running":1}');
        expect(errorSpy).toHaveBeenCalledWith('[WARNING] [mj queue work] Handler slow {"DeliveryID":"d1"}');
    });
});
