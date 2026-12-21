import { describe, expect, it } from 'vitest';
import { RunWithObjectiveProgressPolicy } from '@memberjunction/actions';
import { RegisterObjectiveProgressAgent, ObjectiveProgressDeadline, ResolveProgressAwareLimits } from '../helpers/limits/ObjectiveProgress';

const hour = 3_600_000;
const id = 'c4b4687c-5895-40f9-b193-7ee295f62494';
const other = 'd3703366-fa7e-47d8-8953-2c87ae818309';
const Agent = { MaxCostPerRun: null, MaxTokensPerRun: null, MaxTimePerRun: null, TypeConfiguration: null };

describe('registered agent progress limits', () => {
    RegisterObjectiveProgressAgent(id, { InactivityTimeoutMs: hour });

    it('preserves ordinary defaults for unregistered agents and missing agent records', () => {
        const limits = ResolveProgressAwareLimits(other, { Agent }).Limits;
        expect(limits.Budgets.PerRun.MaxWallClockMs).toBe(2 * hour);
        expect(limits.Liveness.OuterMaxWallClockMs).toBe(72 * hour);
        expect(limits.Liveness.InactivityTimeoutMs).toBe(hour / 4);
        expect(ResolveProgressAwareLimits(id, {}).Limits.Budgets.PerRun.MaxWallClockMs).toBe(2 * hour);
    });

    it('resolves MaxTimePerRun metadata in seconds above the fallback, unlike an ordinary run request', () => {
        const Options = { EnforceConfiguredCeilings: true };
        for (const agentId of [id, other]) {
            const result = ResolveProgressAwareLimits(agentId, { Agent: { ...Agent, MaxTimePerRun: 9 * 3600 }, Options });
            expect(result.Limits.Budgets.PerRun.MaxWallClockMs).toBe(9 * hour);
            expect(result.Provenance['Budgets.PerRun.MaxWallClockMs'].SourceTier).toBe('AgentOrWorkflowMetadata');
        }
        const run = ResolveProgressAwareLimits(other, { Agent, RunParams: { maxExecutionTimeMs: 9 * hour }, Options });
        expect(run.Limits.Budgets.PerRun.MaxWallClockMs).toBe(2 * hour);
    });

    it('uses only the registered window and removes only fallback duration ceilings', async () => {
        const registered = ResolveProgressAwareLimits(id.toUpperCase(), { Agent });
        expect(registered.Limits.Budgets.PerRun.MaxWallClockMs).toBeNull();
        expect(registered.Limits.Liveness.InactivityTimeoutMs).toBe(hour);
        expect(ObjectiveProgressDeadline(registered)).toBe(0);
        expect(ObjectiveProgressDeadline(registered, undefined, 5000, 3000)).toBe(3000);
        await RunWithObjectiveProgressPolicy({ InactivityTimeoutMs: 4 * hour }, async () => {
            expect(ResolveProgressAwareLimits(id, { Agent }).Limits.Liveness.InactivityTimeoutMs).toBe(4 * hour);
            expect(ResolveProgressAwareLimits(other, { Agent }).Limits.Liveness.InactivityTimeoutMs).toBe(hour / 4);
        });
        expect(ResolveProgressAwareLimits(id, { Agent }).Limits.Liveness.InactivityTimeoutMs).toBe(hour);
    });

    it('does not lose an explicit policy, ancestor, caller, tenant or workflow limit', () => {
        const result = ResolveProgressAwareLimits(id, {
            Agent: { ...Agent, MaxTimePerRun: 6 * 3600 },
            MjConfigLimits: { Budgets: { PerRun: { MaxWallClockMs: 3 * hour } },
                Liveness: { OuterMaxWallClockMs: 4 * hour, InactivityTimeoutMs: hour / 2 } },
            UserPolicyLimitsOverride: { Budgets: { PerRun: { MaxWallClockMs: 5 * hour } } },
            RunParams: { maxExecutionTimeMs: 7 * hour },
        });
        expect(result.Limits.Budgets.PerRun.MaxWallClockMs).toBe(3 * hour);
        expect(ObjectiveProgressDeadline(result)).toBe(4 * hour);
        expect(result.Limits.Liveness.InactivityTimeoutMs).toBe(hour / 2);
        expect(ResolveProgressAwareLimits(id, { Agent, AncestorAgents: [{ ...Agent, MaxTimePerRun: 17 }] }).Limits.Budgets.PerRun.MaxWallClockMs).toBe(17_000);
        expect(ResolveProgressAwareLimits(id, { Agent, RunParams: { maxExecutionTimeMs: 7000 } }).Limits.Budgets.PerRun.MaxWallClockMs).toBe(7000);
        expect(ResolveProgressAwareLimits(id, { Agent, UserPolicyLimitsOverride: { Budgets: { PerRun: { MaxWallClockMs: 6000 } } } }).Limits.Budgets.PerRun.MaxWallClockMs).toBe(6000);
        expect(ResolveProgressAwareLimits(id, { Agent, RunOverride: { Budgets: { PerRun: { MaxWallClockMs: 8 * hour } } } }).Limits.Budgets.PerRun.MaxWallClockMs).toBe(8 * hour);
    });
});
