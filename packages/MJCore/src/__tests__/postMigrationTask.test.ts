import { describe, it, expect, beforeEach } from 'vitest';
import { MJGlobal, RegisterClassEx } from '@memberjunction/global';
import {
    BasePostMigrationTask,
    CollectPostMigrationTaskRegistrations,
    RunPostMigrationTasks,
    type PostMigrationTaskContext,
    type PostMigrationTaskExecutionOutcome,
} from '../generic/postMigrationTask';
import type { DatabaseProviderBase } from '../generic/databaseProviderBase';
import { UserInfo } from '../generic/securityInfo';

function makeContext(overrides: Partial<PostMigrationTaskContext> = {}): PostMigrationTaskContext {
    return {
        Provider: {} as DatabaseProviderBase,
        ContextUser: new UserInfo(undefined, { ID: '00000000-0000-0000-0000-000000000001', Name: 'System', Email: 'system@mj.local' }),
        Trigger: 'mj-migrate',
        ...overrides,
    };
}

describe('BasePostMigrationTask & RunPostMigrationTasks', () => {
    const executionLog: string[] = [];

    beforeEach(() => {
        executionLog.length = 0;
    });

    it('executes registered tasks in ascending (metadata.order, key) order, honors priority overrides, and aggregates mutated entities', async () => {
        @RegisterClassEx(BasePostMigrationTask, { key: 'TestTaskB', metadata: { order: 200 } })
        class TaskB extends BasePostMigrationTask {
            public readonly Name = 'Task B';
            public async Execute(): Promise<PostMigrationTaskExecutionOutcome> {
                executionLog.push('B');
                return { Success: true, Summary: 'Ran B', MutatedEntityNames: ['MJ: AI Prompts', 'MJ: AI Agents'] };
            }
        }

        @RegisterClassEx(BasePostMigrationTask, { key: 'TestTaskA', metadata: { order: 200 } })
        class TaskA extends BasePostMigrationTask {
            public readonly Name = 'Task A';
            public async Execute(): Promise<PostMigrationTaskExecutionOutcome> {
                executionLog.push('A');
                return { Success: true, Summary: 'Ran A', MutatedEntityNames: ['MJ: AI Agents'] };
            }
        }

        @RegisterClassEx(BasePostMigrationTask, { key: 'TestTaskEarly', priority: 1, metadata: { order: 50 } })
        class TaskEarlyLow extends BasePostMigrationTask {
            public readonly Name = 'Early Low';
            public async Execute(): Promise<PostMigrationTaskExecutionOutcome> {
                executionLog.push('EarlyLow');
                return { Success: true };
            }
        }

        @RegisterClassEx(BasePostMigrationTask, { key: 'TestTaskEarly', priority: 5, metadata: { order: 50 } })
        class TaskEarlyHigh extends BasePostMigrationTask {
            public readonly Name = 'Early High';
            public async Execute(): Promise<PostMigrationTaskExecutionOutcome> {
                executionLog.push('EarlyHigh');
                return { Success: true, Summary: 'Ran EarlyHigh', MutatedEntityNames: ['MJ: Application Settings'] };
            }
        }

        @RegisterClassEx(BasePostMigrationTask, { key: 'TestTaskSkipped', metadata: { order: 150 } })
        class TaskSkipped extends BasePostMigrationTask {
            public readonly Name = 'Task Skipped';
            public override ShouldRun(ctx: PostMigrationTaskContext): boolean {
                return ctx.Trigger === 'open-app-install';
            }
            public async Execute(): Promise<PostMigrationTaskExecutionOutcome> {
                executionLog.push('Skipped');
                return { Success: true };
            }
        }

        void TaskA;
        void TaskB;
        void TaskEarlyLow;
        void TaskEarlyHigh;
        void TaskSkipped;

        const registrations = CollectPostMigrationTaskRegistrations().filter((r) => r.Key.startsWith('TestTask'));
        expect(registrations.map((r) => `${r.Order}:${r.Key}`)).toEqual([
            '50:TestTaskEarly',
            '150:TestTaskSkipped',
            '200:TestTaskA',
            '200:TestTaskB',
        ]);

        const logs: string[] = [];
        const result = await RunPostMigrationTasks(makeContext({ Log: (m) => logs.push(m) }));
        expect(result.Success).toBe(true);
        expect(executionLog).toEqual(['EarlyHigh', 'A', 'B']);
        expect(result.MutatedEntityNames).toEqual([
            'MJ: Application Settings',
            'MJ: AI Agents',
            'MJ: AI Prompts',
        ]);
        const skippedResult = result.Tasks.find((t) => t.TaskKey === 'TestTaskSkipped');
        expect(skippedResult?.Ran).toBe(false);
        expect(skippedResult?.Success).toBe(true);
        expect(logs).toContain('Ran EarlyHigh');
    });

    it('isolates task failures and still runs subsequent tasks', async () => {
        @RegisterClassEx(BasePostMigrationTask, { key: 'ZFailFirst', metadata: { order: 900 } })
        class FailTask extends BasePostMigrationTask {
            public readonly Name = 'Fail Task';
            public async Execute(): Promise<PostMigrationTaskExecutionOutcome> {
                executionLog.push('FailTask');
                throw new Error('boom');
            }
        }

        @RegisterClassEx(BasePostMigrationTask, { key: 'ZAfterFail', metadata: { order: 910 } })
        class AfterFailTask extends BasePostMigrationTask {
            public readonly Name = 'After Fail Task';
            public async Execute(): Promise<PostMigrationTaskExecutionOutcome> {
                executionLog.push('AfterFailTask');
                return { Success: true, MutatedEntityNames: ['MJ: Templates'] };
            }
        }

        void FailTask;
        void AfterFailTask;

        const warnings: string[] = [];
        const result = await RunPostMigrationTasks(makeContext({ Warn: (m) => warnings.push(m) }));
        expect(result.Success).toBe(false);
        expect(executionLog).toContain('FailTask');
        expect(executionLog).toContain('AfterFailTask');
        expect(warnings.some((w) => w.includes('boom'))).toBe(true);
        expect(result.MutatedEntityNames).toContain('MJ: Templates');
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BasePostMigrationTask, 'ZFailFirst')).not.toBeNull();
    });
});
