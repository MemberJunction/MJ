import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock all external dependencies
vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: unknown) => target,
    RequiresSubclass: () => () => undefined,
    UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase(),
    SafeJSONParse: (value: string) => {
        try {
            return JSON.parse(value);
        } catch {
            return null;
        }
    }
}));

vi.mock('@memberjunction/core', () => ({
    ValidationResult: class {
        Success = false;
        Errors: Array<{ Source: string; Message: string; Value: unknown; Type: string }> = [];
    },
    UserInfo: class { ID = 'user-1' },
    Metadata: vi.fn().mockImplementation(() => ({
        GetEntityObject: vi.fn().mockResolvedValue({
            Load: vi.fn().mockResolvedValue(true)
        }),
        Provider: {}
    })),
    LogError: vi.fn(),
    LogStatusEx: vi.fn(),
    IsVerboseLoggingEnabled: vi.fn(() => false),
    ValidationErrorInfo: class {
        constructor(public Source: string, public Message: string, public Value: unknown, public Type: string) {}
    },
    ValidationErrorType: { Failure: 'Failure' }
}));

vi.mock('@memberjunction/actions', () => ({
    ActionEngineServer: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Actions: [],
            CheckRunAuthorization: vi.fn().mockResolvedValue(null),
            ActionParams: [],
            RunAction: vi.fn().mockResolvedValue({
                Success: true,
                Message: 'Action completed',
                Result: { ResultCode: 'OK' },
                Params: []
            })
        }
    }
}));

vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
    SQLServerDataProvider: class {
        ExecuteSQL = vi.fn();
    }
}));

vi.mock('@memberjunction/scheduling-base-types', () => ({
    ScheduledJobResult: class {},
    NotificationContent: class {},
    ActionJobConfiguration: class {}
}));

vi.mock('@memberjunction/actions-base', () => ({
    ActionParam: class {}
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobRunEntity: class {},
    MJScheduledJobTypeEntity: class {}
}));

import type { IMetadataProvider } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionScheduledJobDriver } from '../drivers/ActionScheduledJobDriver';

describe('ActionScheduledJobDriver', () => {
    let driver: ActionScheduledJobDriver;

    beforeEach(() => {
        driver = new ActionScheduledJobDriver();
        vi.clearAllMocks();
    });

    describe('ValidateConfiguration', () => {
        it('should return success for valid configuration with ActionID', () => {
            const schedule = {
                Configuration: JSON.stringify({ ActionID: 'action-123' })
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(true);
            expect(result.Errors).toHaveLength(0);
        });

        it('should fail when ActionID is missing', () => {
            const schedule = {
                Configuration: JSON.stringify({})
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(false);
            expect(result.Errors.length).toBeGreaterThan(0);
            expect(result.Errors[0].Source).toBe('Configuration.ActionID');
        });

        it('should fail when Configuration is not valid JSON', () => {
            const schedule = {
                Configuration: 'not json'
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(false);
            expect(result.Errors.length).toBeGreaterThan(0);
        });

        it('should fail when Configuration is missing entirely', () => {
            const schedule = { Configuration: null };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(false);
        });

        it('should validate Params array structure', () => {
            const schedule = {
                Configuration: JSON.stringify({
                    ActionID: 'action-123',
                    Params: [
                        { ActionParamID: 'p1', ValueType: 'Static', Value: 'test' }
                    ]
                })
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(true);
        });

        it('should fail when Params element is missing ActionParamID', () => {
            const schedule = {
                Configuration: JSON.stringify({
                    ActionID: 'action-123',
                    Params: [
                        { ValueType: 'Static', Value: 'test' }
                    ]
                })
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(false);
            expect(result.Errors.some(
                (e: { Source: string }) => e.Source.includes('ActionParamID')
            )).toBe(true);
        });

        it('should fail when Params element has invalid ValueType', () => {
            const schedule = {
                Configuration: JSON.stringify({
                    ActionID: 'action-123',
                    Params: [
                        { ActionParamID: 'p1', ValueType: 'Invalid', Value: 'test' }
                    ]
                })
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(false);
            expect(result.Errors.some(
                (e: { Source: string }) => e.Source.includes('ValueType')
            )).toBe(true);
        });

        it('should accept SQL Statement as valid ValueType', () => {
            const schedule = {
                Configuration: JSON.stringify({
                    ActionID: 'action-123',
                    Params: [
                        { ActionParamID: 'p1', ValueType: 'SQL Statement', Value: 'SELECT 1' }
                    ]
                })
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(true);
        });

        it('should succeed with no Params', () => {
            const schedule = {
                Configuration: JSON.stringify({ ActionID: 'action-123' })
            };
            const result = driver.ValidateConfiguration(schedule);
            expect(result.Success).toBe(true);
        });
    });

    describe('FormatNotification', () => {
        it('should format success notification correctly', () => {
            const context = {
                Schedule: { ID: 'schedule-1', Name: 'Test Job' },
                Run: {},
                ContextUser: {},
                Provider: {} as IMetadataProvider
            };
            const result = {
                Success: true,
                Details: { ResultCode: 'OK' }
            };
            const notification = driver.FormatNotification(
                context as Parameters<typeof driver.FormatNotification>[0],
                result as Parameters<typeof driver.FormatNotification>[1]
            );
            expect(notification.Subject).toContain('Completed');
            expect(notification.Subject).toContain('Test Job');
            expect(notification.Priority).toBe('Normal');
        });

        it('should format failure notification with High priority', () => {
            const context = {
                Schedule: { ID: 'schedule-1', Name: 'Failing Job' },
                Run: {},
                ContextUser: {},
                Provider: {} as IMetadataProvider
            };
            const result = {
                Success: false,
                ErrorMessage: 'Something went wrong',
                Details: {}
            };
            const notification = driver.FormatNotification(
                context as Parameters<typeof driver.FormatNotification>[0],
                result as Parameters<typeof driver.FormatNotification>[1]
            );
            expect(notification.Subject).toContain('Failed');
            expect(notification.Subject).toContain('Failing Job');
            expect(notification.Priority).toBe('High');
            expect(notification.Body).toContain('Something went wrong');
        });

        it('should include metadata in notification', () => {
            const context = {
                Schedule: { ID: 'schedule-abc', Name: 'Metadata Job' },
                Run: {},
                ContextUser: {},
                Provider: {} as IMetadataProvider
            };
            const result = {
                Success: true,
                Details: { ResultCode: 'SUCCESS' }
            };
            const notification = driver.FormatNotification(
                context as Parameters<typeof driver.FormatNotification>[0],
                result as Parameters<typeof driver.FormatNotification>[1]
            );
            expect(notification.Metadata).toBeDefined();
            expect(notification.Metadata.ScheduleID).toBe('schedule-abc');
            expect(notification.Metadata.JobType).toBe('Action');
        });
    });
});

describe('ActionScheduledJobDriver.Execute — run ID and heartbeat reach the action (#5938)', () => {
    it('passes Context { ScheduledJobRunID, Heartbeat } to RunAction', async () => {
        const engine = ActionEngineServer.Instance as unknown as { Actions: Array<Record<string, unknown>>; RunAction: ReturnType<typeof vi.fn> };
        engine.Actions = [{ ID: 'act-1', Name: 'Steward Feature Pipeline Version' }];
        // Set the result here: restoreMocks (vitest.shared.ts) can clear the factory's resolved value
        // before this test runs, depending on which test files share the worker.
        engine.RunAction.mockResolvedValue({ Success: true, Message: 'Action completed', Result: { ResultCode: 'OK' }, Params: [] });
        const heartbeat = vi.fn().mockResolvedValue(undefined);
        const driver = new ActionScheduledJobDriver();

        await driver.Execute({
            Schedule: { ID: 'job-1', OwnerUserID: 'user-1', Configuration: JSON.stringify({ ActionID: 'act-1', Params: [] }) },
            Run: { ID: 'run-42' },
            ContextUser: { ID: 'user-1', IsActive: true },
            heartbeat,
        } as never);

        const call = engine.RunAction.mock.calls[engine.RunAction.mock.calls.length - 1][0] as { Context: { ScheduledJobRunID: string; Heartbeat: () => void } };
        expect(call.Context.ScheduledJobRunID).toBe('run-42');
        heartbeat.mockClear();
        call.Context.Heartbeat();
        expect(heartbeat).toHaveBeenCalledTimes(1);
    });

    it('resolves schedule OwnerUserID and executes under the owner UserInfo instead of daemon ContextUser', async () => {
        Object.assign(ActionEngineServer.Instance, {
            Actions: [{ ID: 'act-lr', Name: 'Refresh and Snapshot Artifact' }] as typeof ActionEngineServer.Instance.Actions,
        });
        const runActionMock = vi.mocked(ActionEngineServer.Instance.RunAction);
        runActionMock.mockResolvedValue({ Success: true, Message: 'Done', Result: { ResultCode: 'SUCCESS' }, Params: [] });

        const ownerUser = { ID: 'owner-user-1', Name: 'Alice Owner', IsActive: true };
        const daemonUser = { ID: 'system-daemon', Name: 'System', IsActive: true };
        const prevCache = (globalThis as { ___SINGLETON__UserCache?: object }).___SINGLETON__UserCache;
        (globalThis as { ___SINGLETON__UserCache?: object }).___SINGLETON__UserCache = {
            FindUser: vi.fn().mockResolvedValue(ownerUser),
        };
        try {
            const driver = new ActionScheduledJobDriver();
            await driver.Execute({
                Schedule: {
                    ID: 'job-lr-1',
                    Name: 'Hourly Brief',
                    OwnerUserID: 'owner-user-1',
                    Configuration: JSON.stringify({ ActionID: 'act-lr', Params: [] }),
                },
                Run: { ID: 'run-lr-1' },
                ContextUser: daemonUser,
            } as Parameters<ActionScheduledJobDriver['Execute']>[0]);

            const lastCall = runActionMock.mock.calls[runActionMock.mock.calls.length - 1][0] as {
                ContextUser: { ID: string };
            };
            expect(lastCall.ContextUser.ID).toBe('owner-user-1');
        } finally {
            (globalThis as { ___SINGLETON__UserCache?: object }).___SINGLETON__UserCache = prevCache;
        }
    });

    it('fails closed without running action when schedule OwnerUserID is inactive', async () => {
        const runActionMock = vi.mocked(ActionEngineServer.Instance.RunAction);
        runActionMock.mockClear();
        const prevCache = (globalThis as { ___SINGLETON__UserCache?: object }).___SINGLETON__UserCache;
        (globalThis as { ___SINGLETON__UserCache?: object }).___SINGLETON__UserCache = {
            FindUser: vi.fn().mockResolvedValue({ ID: 'owner-inactive', IsActive: false }),
        };
        try {
            const driver = new ActionScheduledJobDriver();
            await expect(
                driver.Execute({
                    Schedule: {
                        ID: 'job-lr-2',
                        Name: 'Disabled Owner Brief',
                        OwnerUserID: 'owner-inactive',
                        Configuration: JSON.stringify({ ActionID: 'act-lr', Params: [] }),
                    },
                    Run: { ID: 'run-lr-2' },
                    ContextUser: { ID: 'system-daemon', IsActive: true },
                } as Parameters<ActionScheduledJobDriver['Execute']>[0]),
            ).rejects.toThrow(/inactive/i);
            expect(runActionMock).not.toHaveBeenCalled();
        } finally {
            (globalThis as { ___SINGLETON__UserCache?: object }).___SINGLETON__UserCache = prevCache;
        }
    });
});


it('refuses before preparing scheduled SQL parameters', async () => {
    const engine = ActionEngineServer.Instance;
    Object.assign(engine, { Actions: [{ ID: 'act-1', Name: 'Scheduled' }] });
    vi.mocked(engine.CheckRunAuthorization).mockResolvedValueOnce({ ActionID: 'act-1', Reason: 'denied' });
    vi.mocked(engine.RunAction).mockClear();
    const driver = new ActionScheduledJobDriver();
    const prepare = vi.fn();
    Object.defineProperty(driver, 'processParams', { value: prepare });
    const result = await driver.Execute({
        Schedule: { ID: 'job', OwnerUserID: 'owner', Configuration: JSON.stringify({ ActionID: 'act-1', Params: [{ ValueType: 'SQL Statement' }] }) },
        Run: {}, Provider: {}, ContextUser: { ID: 'owner', IsActive: true }
    } as Parameters<ActionScheduledJobDriver['Execute']>[0]);
    expect(result.Success).toBe(false);
    expect(prepare).not.toHaveBeenCalled();
    expect(engine.RunAction).not.toHaveBeenCalled();
});
