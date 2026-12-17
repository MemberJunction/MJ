import { describe, expect, it } from 'vitest';
import { ComputeCostCapOvershootUSD, ConcurrentSpendBudget, RunWithBoundedConcurrency } from '../BoundedConcurrency.js';

describe('ConcurrentSpendBudget & ComputeCostCapOvershootUSD (Finding 1364)', () => {
    it('computes non-negative overshoot cleanly while absorbing binary float noise', () => {
        expect(ComputeCostCapOvershootUSD(0.3, 0.1 + 0.2)).toBe(0);
        expect(ComputeCostCapOvershootUSD(0.030000000000000002, 0.03)).toBe(0);
        expect(ComputeCostCapOvershootUSD(0.035, 0.03)).toBe(0.005);
        expect(ComputeCostCapOvershootUSD(0.01, 0.05)).toBe(0);
        expect(ComputeCostCapOvershootUSD(NaN, 0.05)).toBe(0);
    });

    it('calibrates on 1st call when EstimatedCallCostUSD is omitted and bounds 8 workers to <=3 calls on 3x budget', async () => {
        let actualSpend = 0;
        let started = 0;
        const budget = new ConcurrentSpendBudget({
            MaxCostUSD: 0.03,
            GetActualSpend: () => actualSpend,
            IsCostUnknown: () => false,
        });

        await RunWithBoundedConcurrency(
            Array.from({ length: 10 }, (_, i) => i),
            8,
            async () => {
                const slot = await budget.AcquireReservation();
                if (slot.Kind !== 'acquired') return;
                started++;
                let callCost: number | undefined;
                try {
                    await new Promise((r) => setTimeout(r, 8));
                    callCost = 0.01;
                    actualSpend += callCost;
                } finally {
                    slot.Release(callCost);
                }
            },
        );

        expect(started).toBeLessThanOrEqual(3);
        expect(started).toBe(3);
        expect(budget.MaxObservedCallCostUSD).toBe(0.01);
        expect(budget.OvershootUSD).toBe(0);
    });

    it('wakes parked workers cleanly on AbortSignal or unknown_cost settlement', async () => {
        const controller = new AbortController();
        let actualSpend = 0;
        let unknownCost = false;
        const budget = new ConcurrentSpendBudget({
            MaxCostUSD: 0.05,
            GetActualSpend: () => actualSpend,
            IsCostUnknown: () => unknownCost,
            EstimatedCallCostUSD: 0.04,
        });

        const slot1 = await budget.AcquireReservation(controller.signal);
        expect(slot1.Kind).toBe('acquired');
        const parkedUnknown = budget.AcquireReservation(controller.signal);
        unknownCost = true;
        if (slot1.Kind === 'acquired') {
            slot1.Release(undefined);
        }
        expect(await parkedUnknown).toEqual({ Kind: 'unknown_cost' });

        unknownCost = false;
        actualSpend = 0;
        const budget2 = new ConcurrentSpendBudget({
            MaxCostUSD: 0.05,
            GetActualSpend: () => actualSpend,
            IsCostUnknown: () => false,
            EstimatedCallCostUSD: 0.04,
        });
        const holder = await budget2.AcquireReservation(controller.signal);
        expect(holder.Kind).toBe('acquired');
        const parkedAbort = budget2.AcquireReservation(controller.signal);
        controller.abort();
        expect(await parkedAbort).toEqual({ Kind: 'aborted' });
        if (holder.Kind === 'acquired') {
            holder.Release(0.04);
        }
    });
});
