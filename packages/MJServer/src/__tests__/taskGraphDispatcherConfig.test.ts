import { describe, it, expect } from 'vitest';
import { DispatcherConfigOverrides, TaskGraphDispatcherSchema } from '../taskGraphDispatcherConfig.js';

describe('taskGraphDispatcher config', () => {
    it('leaves every dispatcher default in place when nothing is set', () => {
        expect(DispatcherConfigOverrides(TaskGraphDispatcherSchema.parse({}))).toEqual({});
    });

    it('maps the settings a host sets onto the dispatcher config keys', () => {
        const settings = TaskGraphDispatcherSchema.parse({ maxConcurrentTasks: '20', pollIntervalSeconds: 2 });
        expect(DispatcherConfigOverrides(settings)).toEqual({ MaxConcurrentTasks: 20, PollIntervalSeconds: 2 });
    });

    it('refuses a concurrency that is not a positive whole number', () => {
        expect(TaskGraphDispatcherSchema.safeParse({ maxConcurrentTasks: 0 }).success).toBe(false);
        expect(TaskGraphDispatcherSchema.safeParse({ maxConcurrentTasks: 2.5 }).success).toBe(false);
    });
});
