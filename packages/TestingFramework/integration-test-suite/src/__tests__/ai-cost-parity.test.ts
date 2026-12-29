/**
 * AC11 compares two reads of the prompt runs. These tests move the data between the reads, which a
 * live database does only now and then.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunQuery, RunView } from '@memberjunction/core';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import { AiCostChecks } from '../checks/ai-cost.checks';

const ac11 = AiCostChecks.find((check) => check.Id === 'ai-cost.AC11')!;

/** Runs AC11. `baseCounts` and `hourlyCounts` hold the count of each read in order; the last one repeats. */
async function runAC11(baseCounts: number[], hourlyCounts: number[]): Promise<number> {
    const next = (counts: number[]): number => (counts.length > 1 ? counts.shift()! : counts[0]);
    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async () => {
        const count = next(baseCounts);
        return {
            Success: true, Results: [], RowCount: 0, TotalRowCount: count, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '',
            AggregateResults: [
                { alias: 'TotalCost', expression: 'SUM(Cost)', value: count },
                { alias: 'TotalCount', expression: 'COUNT(*)', value: count },
            ],
        };
    });
    const query = vi.spyOn(RunQuery.prototype, 'RunQuery').mockImplementation(async () => {
        const count = next(hourlyCounts);
        return {
            QueryID: '', QueryName: 'AIUsageHourly', Success: true, Results: [{ Runs: count, OwnCost: count }],
            RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '',
        };
    });
    await ac11.Fn({} as IntegrationCheckContext);
    return query.mock.calls.length;
}

describe('ai-cost.AC11', () => {
    afterEach(() => vi.restoreAllMocks());

    it('passes on the first read when both sides agree', async () => {
        expect(await runAC11([797], [797])).toBe(1);
    });

    it('reads again when a prompt run completes between the two reads', async () => {
        expect(await runAC11([797, 798], [798])).toBe(2);
    });

    it('fails on the first steady read when the query really miscounts', async () => {
        await expect(runAC11([797], [798])).rejects.toThrow('must equal the completed non-parent prompt runs');
        expect(RunQuery.prototype.RunQuery).toHaveBeenCalledTimes(1);
    });

    it('fails when prompt runs never stop completing', async () => {
        await expect(runAC11([1, 2, 3, 4, 5, 6, 7], [1])).rejects.toThrow('kept completing during all 5 reads');
    });
});
