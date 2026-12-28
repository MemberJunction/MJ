import { describe, it, expect, afterEach, vi } from 'vitest';
import {
    LogEntry,
    LogStatus,
    LogStatusEx,
    RegisterLogSink,
    SetProductionStatus,
    SetVerboseLogging,
    SeverityType,
} from '../generic/logging';

describe('LogStatusEx production visibility', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const unsubscribers: Array<() => void> = [];

    afterEach(() => {
        unsubscribers.splice(0).forEach((u) => u());
        SetProductionStatus(false);
        SetVerboseLogging(false);
        if (originalNodeEnv === undefined) {
            delete process.env.NODE_ENV;
        } else {
            process.env.NODE_ENV = originalNodeEnv;
        }
        vi.restoreAllMocks();
    });

    it('keeps LogStatus and default LogStatusEx suppressed when production status is active', () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        process.env.NODE_ENV = 'production';
        SetProductionStatus(true);

        LogStatus('suppressed status');
        LogStatusEx({ message: 'suppressed status ex' });

        expect(logSpy).not.toHaveBeenCalled();
    });

    it('emits LogStatusEx to console.log in production when includeInProduction is true', () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const entries: LogEntry[] = [];
        unsubscribers.push(RegisterLogSink((entry) => entries.push(entry)));

        process.env.NODE_ENV = 'production';
        SetProductionStatus(true);

        LogStatusEx({
            message: '[mj queue work] Host started',
            severity: SeverityType.Info,
            includeInProduction: true,
        });

        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith('[mj queue work] Host started');
        expect(entries.some((e) => e.message === '[mj queue work] Host started' && e.severity === 'info')).toBe(true);
    });

    it('still honors verboseOnly gate even when includeInProduction is true', () => {
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        process.env.NODE_ENV = 'production';
        SetProductionStatus(true);
        SetVerboseLogging(false);

        LogStatusEx({
            message: 'verbose-only in production',
            verboseOnly: true,
            includeInProduction: true,
        });

        expect(logSpy).not.toHaveBeenCalled();
    });
});
