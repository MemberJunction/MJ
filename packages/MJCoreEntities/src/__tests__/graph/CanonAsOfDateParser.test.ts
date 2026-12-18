import { describe, expect, it } from 'vitest';
import { ParseCanonAsOfDate } from '../../graph/CanonAsOfDateParser';
import { IsConceptEffectiveAsOf } from '../../graph/EffectiveDateFilter';

const NOW = new Date('2026-12-14T15:30:00.000Z');

describe('CanonAsOfDateParser', () => {
    describe('ParseCanonAsOfDate — single explicit dates & periods', () => {
        it('should parse ISO, named (MDY and DMY), and US slash dates as YYYY-MM-DD strings', () => {
            const iso = ParseCanonAsOfDate('What were dues as of 2024-03-15?', { Now: NOW });
            expect(iso.Source).toBe('explicit');
            expect(iso.Granularity).toBe('day');
            expect(iso.AsOfDate).toBe('2024-03-15');
            expect(iso.IsHistorical).toBe(true);
            expect(iso.IsFuture).toBe(false);
            expect(iso.MultipleDatesDetected).toBe(false);

            const mdy = ParseCanonAsOfDate('What are the dues as of Jan 1, 2027?', { Now: NOW });
            expect(mdy.Source).toBe('explicit');
            expect(mdy.AsOfDate).toBe('2027-01-01');
            expect(mdy.IsHistorical).toBe(false);
            expect(mdy.IsFuture).toBe(true);

            const dmy = ParseCanonAsOfDate('Effective 15 March 2025, what is the fee?', { Now: NOW });
            expect(dmy.Source).toBe('explicit');
            expect(dmy.AsOfDate).toBe('2025-03-15');
            expect(dmy.IsHistorical).toBe(true);

            const slash = ParseCanonAsOfDate('Rules on 03/15/2024?', { Now: NOW });
            expect(slash.Source).toBe('explicit');
            expect(slash.AsOfDate).toBe('2024-03-15');
        });

        it('should reject invalid calendar dates like 2024-02-30', () => {
            const invalid = ParseCanonAsOfDate('What happened on 2024-02-30?', { Now: NOW });
            expect(invalid.Source).toBe('default');
            expect(invalid.AllPeriods).toEqual([]);
        });

        it('should parse month+year and quarters (calendar and fiscal)', () => {
            const mon = ParseCanonAsOfDate('What was the policy in March 2025?', { Now: NOW });
            expect(mon.Source).toBe('explicit');
            expect(mon.Granularity).toBe('month');
            expect(mon.AsOfDate).toBe('2025-03-31');

            const calQ = ParseCanonAsOfDate('Retention for Q3 2025?', { Now: NOW });
            expect(calQ.Source).toBe('explicit');
            expect(calQ.Granularity).toBe('quarter');
            expect(calQ.AsOfDate).toBe('2025-09-30');

            // July 1 fiscal year: Q1 FY26 = Jul 1 2025 .. Sep 30 2025
            const fisQ = ParseCanonAsOfDate('Show Q1 FY26 revenue', { Now: NOW, FiscalYearStartMonth: 7 });
            expect(fisQ.Source).toBe('explicit');
            expect(fisQ.Granularity).toBe('quarter');
            expect(fisQ.PeriodStart?.toISOString().slice(0, 10)).toBe('2025-07-01');
            expect(fisQ.PeriodEnd?.toISOString().slice(0, 10)).toBe('2025-09-30');
            expect(fisQ.AsOfDate).toBe('2025-09-30');

            const fyQ = ParseCanonAsOfDate('Show FY26 Q4 retention', { Now: NOW, FiscalYearStartMonth: 7 });
            expect(fyQ.Source).toBe('explicit');
            expect(fyQ.PeriodStart?.toISOString().slice(0, 10)).toBe('2026-04-01');
            expect(fyQ.PeriodEnd?.toISOString().slice(0, 10)).toBe('2026-06-30');
            expect(fyQ.AsOfDate).toBe('2026-06-30');
        });

        it('should honor standard US fiscal-year naming across Jan, Jul, and Oct start months', () => {
            const jan = ParseCanonAsOfDate('What were FY25 dues?', { Now: NOW, FiscalYearStartMonth: 1 });
            expect(jan.PeriodStart?.toISOString().slice(0, 10)).toBe('2025-01-01');
            expect(jan.PeriodEnd?.toISOString().slice(0, 10)).toBe('2025-12-31');
            expect(jan.AsOfDate).toBe('2025-12-31');

            const jul = ParseCanonAsOfDate('What were FY25 dues?', { Now: NOW, FiscalYearStartMonth: 7 });
            expect(jul.PeriodStart?.toISOString().slice(0, 10)).toBe('2024-07-01');
            expect(jul.PeriodEnd?.toISOString().slice(0, 10)).toBe('2025-06-30');
            expect(jul.AsOfDate).toBe('2025-06-30');

            const oct = ParseCanonAsOfDate('What were FY 2025 dues?', { Now: NOW, FiscalYearStartMonth: 10 });
            expect(oct.PeriodStart?.toISOString().slice(0, 10)).toBe('2024-10-01');
            expect(oct.PeriodEnd?.toISOString().slice(0, 10)).toBe('2025-09-30');
            expect(oct.AsOfDate).toBe('2025-09-30');
        });

        it('should parse context-guarded calendar years and relative phrases (past, current, future)', () => {
            const past = ParseCanonAsOfDate('What were membership dues in 2024?', { Now: NOW });
            expect(past.Source).toBe('explicit');
            expect(past.Granularity).toBe('year');
            expect(past.AsOfDate).toBe('2024-12-31');
            expect(past.IsHistorical).toBe(true);

            const domain = ParseCanonAsOfDate('What is the 2025 dues schedule?', { Now: NOW });
            expect(domain.Source).toBe('explicit');
            expect(domain.AsOfDate).toBe('2025-12-31');

            const future = ParseCanonAsOfDate('What are the dues starting in 2027?', { Now: NOW });
            expect(future.Source).toBe('explicit');
            expect(future.AsOfDate).toBe('2027-12-31');
            expect(future.IsFuture).toBe(true);

            const lastYr = ParseCanonAsOfDate('What was the renewal policy last year?', { Now: NOW });
            expect(lastYr.Source).toBe('explicit');
            expect(lastYr.AsOfDate).toBe('2025-12-31');

            const nextYr = ParseCanonAsOfDate('What changes next year?', { Now: NOW });
            expect(nextYr.Source).toBe('explicit');
            expect(nextYr.AsOfDate).toBe('2027-12-31');
            expect(nextYr.IsFuture).toBe(true);

            // With Now = 2026-12-14 and FiscalYearStartMonth = 7, current FY is FY27 (2026-07-01..2027-06-30), so prior FY is FY26 (2025-07-01..2026-06-30)
            const priorFy = ParseCanonAsOfDate('Show prior fiscal year retention', { Now: NOW, FiscalYearStartMonth: 7 });
            expect(priorFy.Source).toBe('explicit');
            expect(priorFy.Granularity).toBe('fiscal_year');
            expect(priorFy.AsOfDate).toBe('2026-06-30');
        });

        it('should clamp in-progress periods to Now under end-clamped and honor start/end/midpoint anchors', () => {
            const activeClamped = ParseCanonAsOfDate('What are the 2026 dues?', { Now: NOW, RangeAnchor: 'end-clamped' });
            expect(activeClamped.Source).toBe('explicit');
            expect(activeClamped.AsOfDate).toBeInstanceOf(Date);
            expect((activeClamped.AsOfDate as Date).getTime()).toBe(NOW.getTime());
            expect(activeClamped.IsHistorical).toBe(false);
            expect(activeClamped.IsFuture).toBe(false);

            const start = ParseCanonAsOfDate('What were dues in 2024?', { Now: NOW, RangeAnchor: 'start' });
            expect(start.AsOfDate).toBe('2024-01-01');

            const end = ParseCanonAsOfDate('What are the 2026 dues?', { Now: NOW, RangeAnchor: 'end' });
            expect(end.AsOfDate).toBe('2026-12-31');

            const mid = ParseCanonAsOfDate('What were dues in 2025?', { Now: NOW, RangeAnchor: 'midpoint' });
            expect(mid.AsOfDate).toBe('2025-07-02');
        });

        it('should integrate cleanly with EffectiveDateFilter full-UTC-day overlap semantics', () => {
            const parsed = ParseCanonAsOfDate('What are the dues as of Jan 1, 2027?', { Now: NOW });
            // Concept effective starting 2027-01-01T12:00:00Z MUST be active on date-only '2027-01-01'
            expect(IsConceptEffectiveAsOf(new Date('2027-01-01T12:00:00.000Z'), null, parsed.AsOfDate)).toBe(true);
            expect(IsConceptEffectiveAsOf(new Date('2027-01-02T00:00:00.000Z'), null, parsed.AsOfDate)).toBe(false);
        });
    });

    describe('ParseCanonAsOfDate — multi-date comparisons, ranges, and deduplication', () => {
        it('should fall back to default with MultipleDatesDetected=true and AllPeriods on multi-date comparisons', () => {
            const fyComp = ParseCanonAsOfDate('Compare FY24 vs FY25 retention', { Now: NOW, FiscalYearStartMonth: 7 });
            expect(fyComp.Source).toBe('default');
            expect(fyComp.MultipleDatesDetected).toBe(true);
            expect(fyComp.AsOfDate).toBeInstanceOf(Date);
            expect((fyComp.AsOfDate as Date).getTime()).toBe(NOW.getTime());
            expect(fyComp.AllPeriods).toHaveLength(2);
            expect(fyComp.AllPeriods.map((p) => p.AsOfDate)).toEqual(['2024-06-30', '2025-06-30']);

            const yrComp = ParseCanonAsOfDate('Compare 2024 vs 2026 dues', { Now: NOW });
            expect(yrComp.Source).toBe('default');
            expect(yrComp.MultipleDatesDetected).toBe(true);
            expect(yrComp.AllPeriods.map((p) => p.AsOfDate)).toEqual(['2024-12-31', '2026-12-31'].map((d, i) => (i === 1 ? NOW : d)));
        });

        it('should expand hyphenated FY and calendar-year ranges as multi-date', () => {
            const fyRange = ParseCanonAsOfDate('Show FY22–FY26 retention table', { Now: NOW, FiscalYearStartMonth: 7 });
            expect(fyRange.Source).toBe('default');
            expect(fyRange.MultipleDatesDetected).toBe(true);
            expect(fyRange.AllPeriods).toHaveLength(5);
            expect(fyRange.AllPeriods.map((p) => p.MatchedText)).toEqual(['FY2022', 'FY2023', 'FY2024', 'FY2025', 'FY2026']);

            const yrRange = ParseCanonAsOfDate('Dues history 2022-2025', { Now: NOW });
            expect(yrRange.Source).toBe('default');
            expect(yrRange.MultipleDatesDetected).toBe(true);
            expect(yrRange.AllPeriods).toHaveLength(4);
            expect(yrRange.AllPeriods.map((p) => p.AsOfDate)).toEqual(['2022-12-31', '2023-12-31', '2024-12-31', '2025-12-31']);
        });

        it('should deduplicate repeated mentions of the exact same period into a single explicit result', () => {
            const dup = ParseCanonAsOfDate('In 2024 what was the 2024 dues rate?', { Now: NOW });
            expect(dup.Source).toBe('explicit');
            expect(dup.MultipleDatesDetected).toBe(false);
            expect(dup.AsOfDate).toBe('2024-12-31');
            expect(dup.AllPeriods).toHaveLength(1);
        });
    });

    describe('ParseCanonAsOfDate — false-positive guards', () => {
        it('should ignore standard codes, currency amounts, section numbers, and plain counts', () => {
            const samples = [
                'What does ASTM D2024 say about steel?',
                'Check ISO 2024-2025 compliance',
                'Read Section 2025 rules in the bylaws',
                'Is the fee $2025 for enterprise?',
                'We have 2000 members in Texas',
                'How does our renewal policy work?',
                '',
                null,
            ];
            for (const q of samples) {
                const res = ParseCanonAsOfDate(q, { Now: NOW });
                expect(res.Source, `Expected default for "${String(q)}"`).toBe('default');
                expect(res.MultipleDatesDetected, `Expected false for "${String(q)}"`).toBe(false);
                expect(res.AllPeriods, `Expected empty AllPeriods for "${String(q)}"`).toEqual([]);
            }
        });
    });

    describe('ParseCanonAsOfDate — adversarial edge cases (F3, F8)', () => {
        it('F3: detects multi-date lists, non-adjacent comparisons, inverted ranges, quarter/month ranges, and short year spans', () => {
            const cases: Array<{ q: string; expectedCount: number }> = [
                { q: 'Show membership dues for 2024, 2025, and 2026', expectedCount: 3 },
                { q: 'Were dues higher in 2024 or 2025?', expectedCount: 2 },
                { q: 'Compare 2024 dues vs 2025', expectedCount: 2 },
                { q: 'Dues in 2026-2022', expectedCount: 2 },
                { q: 'Show Q1-Q2 2025 retention', expectedCount: 2 },
                { q: 'Show Jan-Mar 2025 revenue', expectedCount: 3 },
                { q: 'What changed in 2024-25?', expectedCount: 2 },
            ];
            for (const { q, expectedCount } of cases) {
                const res = ParseCanonAsOfDate(q, { Now: NOW });
                expect(res.Source, `Expected default for "${q}"`).toBe('default');
                expect(res.MultipleDatesDetected, `Expected MultipleDatesDetected=true for "${q}"`).toBe(true);
                expect(res.AllPeriods, `Expected ${expectedCount} periods for "${q}"`).toHaveLength(expectedCount);
            }
        });

        it('F3: parses "Q1 of 2025" and "YYYY/MM/DD", and blocks invalid dates & SKU/UUID substrings from falling back to year', () => {
            const qOf = ParseCanonAsOfDate('What were dues in Q1 of 2025?', { Now: NOW });
            expect(qOf.Source).toBe('explicit');
            expect(qOf.Granularity).toBe('quarter');
            expect(qOf.AsOfDate).toBe('2025-03-31');

            const isoSlash = ParseCanonAsOfDate('Dues in 2024/03/15', { Now: NOW });
            expect(isoSlash.Source).toBe('explicit');
            expect(isoSlash.Granularity).toBe('day');
            expect(isoSlash.AsOfDate).toBe('2024-03-15');

            const blockedSamples = [
                'As of 2025-02-29',
                'Dues in 2025/02/29',
                'Check SKU ABC-2025-01-01',
                'Record 12345678-2025-01-01-000000000000',
                'Record 12345678-2024-2025-000000000000',
                'Section 2024 and 2025',
            ];
            for (const q of blockedSamples) {
                const res = ParseCanonAsOfDate(q, { Now: NOW });
                expect(res.Source, `Expected default for "${q}"`).toBe('default');
                expect(res.MultipleDatesDetected, `Expected false for "${q}"`).toBe(false);
                expect(res.AllPeriods, `Expected empty AllPeriods for "${q}"`).toEqual([]);
            }
        });

        it('F8: supports year 2100 boundary, relative days/months, and fiscal-year-aware relative quarters', () => {
            const boundRange = ParseCanonAsOfDate('Data 1950-2100', { Now: NOW });
            expect(boundRange.Source).toBe('default');
            expect(boundRange.MultipleDatesDetected).toBe(true);
            expect(boundRange.AllPeriods.map((p) => p.MatchedText)).toEqual(['1950', '2100']);

            const yest = ParseCanonAsOfDate('What were dues yesterday?', { Now: NOW });
            expect(yest.Source).toBe('explicit');
            expect(yest.AsOfDate).toBe('2026-12-13');
            expect(yest.IsHistorical).toBe(true);

            const lastMon = ParseCanonAsOfDate('Show last month retention', { Now: NOW });
            expect(lastMon.Source).toBe('explicit');
            expect(lastMon.Granularity).toBe('month');
            expect(lastMon.AsOfDate).toBe('2026-11-30');

            // With Now = 2026-12-14 and FiscalYearStartMonth = 7: current fiscal Q2 is Oct-Dec 2026, so last fiscal quarter is Q1 (Jul-Sep 2026)
            const lastFq = ParseCanonAsOfDate('Show last fiscal quarter retention', { Now: NOW, FiscalYearStartMonth: 7 });
            expect(lastFq.Source).toBe('explicit');
            expect(lastFq.Granularity).toBe('quarter');
            expect(lastFq.PeriodStart?.toISOString().slice(0, 10)).toBe('2026-07-01');
            expect(lastFq.PeriodEnd?.toISOString().slice(0, 10)).toBe('2026-09-30');
        });

        it('PR review fixes: before/prior-to/since/after years, multilingual en vs EN, YYYY-MM vs short year spans, and calendar vs fiscal relative quarters', () => {
            // "before YYYY" / "prior to YYYY" -> end of preceding year (YYYY - 1)-12-31
            const beforeYr = ParseCanonAsOfDate('What were membership dues before 2024?', { Now: NOW });
            expect(beforeYr.Source).toBe('explicit');
            expect(beforeYr.AsOfDate).toBe('2023-12-31');
            expect(beforeYr.IsHistorical).toBe(true);

            const priorToYr = ParseCanonAsOfDate('Rules prior to 2024 dues', { Now: NOW });
            expect(priorToYr.Source).toBe('explicit');
            expect(priorToYr.AsOfDate).toBe('2023-12-31');

            // "since YYYY" / "after YYYY" -> fail safe to default (never drop 2025/2026 concepts)
            for (const q of [
                'What changed in our policy since 2024?',
                'What policies apply after 2024?',
                'Changes since 2024 policy',
                'Rules after 2024 dues',
            ]) {
                const res = ParseCanonAsOfDate(q, { Now: NOW });
                expect(res.Source, `Expected default for "${q}"`).toBe('default');
                expect(res.AllPeriods, `Expected empty AllPeriods for "${q}"`).toEqual([]);
            }

            // Multilingual lowercase "en" (FR/ES) parses, while uppercase standard "EN 2024" stays rejected
            const fr = ParseCanonAsOfDate('Quelles etaient les cotisations en 2024?', { Now: NOW });
            expect(fr.Source).toBe('explicit');
            expect(fr.AsOfDate).toBe('2024-12-31');

            const es = ParseCanonAsOfDate('Cuales eran las cuotas en 2024?', { Now: NOW });
            expect(es.Source).toBe('explicit');
            expect(es.AsOfDate).toBe('2024-12-31');

            const euStd = ParseCanonAsOfDate('Does this meet EN 2024 requirements?', { Now: NOW });
            expect(euStd.Source).toBe('default');
            expect(euStd.AllPeriods).toEqual([]);

            // ISO YYYY-MM parses as month (never collides with 2-year span), while 2024-25 stays a 2-year span
            const ym2025 = ParseCanonAsOfDate('Policy effective in 2025-06?', { Now: NOW });
            expect(ym2025.Source).toBe('explicit');
            expect(ym2025.Granularity).toBe('month');
            expect(ym2025.AsOfDate).toBe('2025-06-30');

            const ym2010 = ParseCanonAsOfDate('Audit for 2010-12', { Now: NOW });
            expect(ym2010.Source).toBe('explicit');
            expect(ym2010.Granularity).toBe('month');
            expect(ym2010.AsOfDate).toBe('2010-12-31');

            const ym2005 = ParseCanonAsOfDate('Report 2005-06', { Now: NOW });
            expect(ym2005.Source).toBe('explicit');
            expect(ym2005.Granularity).toBe('month');
            expect(ym2005.AsOfDate).toBe('2005-06-30');

            // Relative quarter consistency: with FiscalYearStartMonth = 2 (Feb start), on Dec 14 2026:
            // calendar last quarter = Jul-Sep 2026; fiscal last quarter (Q3 FY27) = Aug-Oct 2026
            const calQ = ParseCanonAsOfDate('Show last quarter retention', { Now: NOW, FiscalYearStartMonth: 2 });
            expect(calQ.PeriodStart?.toISOString().slice(0, 10)).toBe('2026-07-01');
            expect(calQ.PeriodEnd?.toISOString().slice(0, 10)).toBe('2026-09-30');

            const fisQ = ParseCanonAsOfDate('Show last fiscal quarter retention', { Now: NOW, FiscalYearStartMonth: 2 });
            expect(fisQ.PeriodStart?.toISOString().slice(0, 10)).toBe('2026-08-01');
            expect(fisQ.PeriodEnd?.toISOString().slice(0, 10)).toBe('2026-10-31');
        });
    });
});
