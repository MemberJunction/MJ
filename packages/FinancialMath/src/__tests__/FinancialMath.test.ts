import { describe, expect, it } from 'vitest';
import {
  AddExact,
  AllocateExact,
  BuildAmortizationSchedule,
  CalculateDcfValuation,
  CholeskyDecompose,
  ConfidenceNorm,
  Correl,
  CovarianceP,
  CreateMulberry32,
  CreateXoshiro128StarStar,
  DayCountFraction,
  Db,
  Ddb,
  Effect,
  FinancialMathError,
  ForecastLinear,
  Fv,
  Intercept,
  Ipmt,
  Irr,
  LognormDist,
  LognormInv,
  Mirr,
  Nominal,
  NormDist,
  NormInv,
  NormSDist,
  NormSInv,
  Nper,
  Npv,
  PercentileExc,
  PercentileInc,
  Pmt,
  Ppmt,
  ProrateExact,
  Pv,
  QuartileInc,
  Rate,
  RoundDecimal,
  RunCorrelatedMonteCarlo,
  RunTornadoSensitivity,
  SampleDistribution,
  Sln,
  Slope,
  StdevP,
  StdevS,
  SubtractExact,
  VarP,
  VarS,
  Xirr,
  Xnpv,
} from '../index.js';

const GOLDEN_TOL = 1e-8;

describe('decimal-money', () => {
  it('avoids IEEE-754 drift on subtraction, addition, and rounding', () => {
    expect(SubtractExact('13260.0325', '9049.065')).toBe(4210.9675);
    expect(AddExact(['0.1', '0.2'])).toBe(0.3);
    expect(RoundDecimal('1.005', 2, 'ROUND_HALF_UP')).toBe(1.01);
    expect(RoundDecimal('2.345', 2, 'ROUND_HALF_EVEN')).toBe(2.34);
    expect(RoundDecimal('2.355', 2, 'ROUND_HALF_EVEN')).toBe(2.36);
  });

  it('conserves exact minor units in AllocateExact for $100.00 / 3 and negative totals', () => {
    const thirds = AllocateExact('100.00', [1, 1, 1], 2);
    expect(thirds).toEqual([33.34, 33.33, 33.33]);
    expect(AddExact(thirds, 2)).toBe(100);

    const negThirds = AllocateExact('-100.00', [1, 1, 1], 2);
    expect(negThirds).toEqual([-33.34, -33.33, -33.33]);
    expect(AddExact(negThirds, 2)).toBe(-100);

    const uneven = AllocateExact('13260.0325', [3, 7, 11], 4);
    expect(AddExact(uneven, 4)).toBe(13260.0325);
  });

  it('validates AllocateExact error paths', () => {
    expect(() => AllocateExact(100, [], 2)).toThrow(FinancialMathError);
    expect(() => AllocateExact(100, [0, 0], 2)).toThrow(FinancialMathError);
    try {
      AllocateExact(100, [0, 0], 2);
    } catch (err) {
      expect((err as FinancialMathError).Code).toBe('#DIV/0!');
    }
    expect(() => AllocateExact(100, [1, -1], 2)).toThrow(FinancialMathError);
  });

  it('prorates amounts accurately and rejects zero denominator', () => {
    expect(ProrateExact('1000.00', 10, 30, 2)).toBe(333.33);
    expect(ProrateExact('12000.00', 15, 30, 2)).toBe(6000);
    expect(() => ProrateExact(100, 1, 0)).toThrow(FinancialMathError);
  });

  it('computes ACT/360, ACT/365, ACT/ACT, and 30/360 day count fractions', () => {
    expect(DayCountFraction('2025-01-01', '2025-07-01', 'ACT/365')).toBeCloseTo(181 / 365, 12);
    expect(DayCountFraction('2025-01-01', '2025-07-01', 'ACT/360')).toBeCloseTo(181 / 360, 12);
    expect(DayCountFraction('2024-01-01', '2025-01-01', 'ACT/ACT')).toBeCloseTo(1, 12);
    expect(DayCountFraction('2024-07-01', '2025-07-01', 'ACT/ACT')).toBeCloseTo(184 / 366 + 181 / 365, 12);
    expect(DayCountFraction('2025-01-31', '2025-03-31', '30/360')).toBeCloseTo(60 / 360, 12);
    expect(DayCountFraction('2025-07-01', '2025-01-01', 'ACT/365')).toBeCloseTo(-181 / 365, 12);
    expect(DayCountFraction('2024-02-29', '2024-03-01', 'ACT/365')).toBeCloseTo(1 / 365, 12);

    // Regression (F-6): impossible ISO calendar dates throw #VALUE! instead of rolling over.
    for (const badDate of ['2024-02-31', '2023-02-29', '2024-04-31', '2024-13-01']) {
      expect(() => DayCountFraction(badDate, '2024-03-31', 'ACT/365')).toThrow(FinancialMathError);
      try {
        DayCountFraction(badDate, '2024-03-31', 'ACT/365');
      } catch (err) {
        expect((err as FinancialMathError).Code).toBe('#VALUE!');
      }
    }
  });

  it('builds an exact amortization schedule zeroing ending balance to 0.00', () => {
    const result = BuildAmortizationSchedule({
      Principal: '250000.00',
      AnnualRate: '0.065',
      TotalPeriods: 360,
      PaymentsPerYear: 12,
      DecimalPlaces: 2,
      StartDate: '2026-01-01',
    });
    expect(result.Schedule).toHaveLength(360);
    expect(result.Schedule[0].Date).toBe('2026-01-01');
    expect(result.Schedule[1].Date).toBe('2026-02-01');
    expect(result.Schedule[359].EndingBalance).toBe(0);
    expect(result.TotalPrincipal).toBe(250000);
    expect(AddExact([result.TotalPrincipal, result.TotalInterest], 2)).toBe(result.TotalPayments);
    expect(result.ScheduledPayment).toBeCloseTo(1580.17, 2);

    const annuityDue = BuildAmortizationSchedule({
      Principal: '100000.00',
      AnnualRate: '0.05',
      TotalPeriods: 12,
      Timing: 1,
    });
    expect(annuityDue.Schedule[0].Interest).toBe(0);
    expect(annuityDue.Schedule[11].EndingBalance).toBe(0);
    expect(annuityDue.TotalPrincipal).toBe(100000);

    // Regression (F-8): 0% loan where rounded level payment exceeds exact quotient must never go negative.
    const zeroRate = BuildAmortizationSchedule({
      Principal: '100.00',
      AnnualRate: '0',
      TotalPeriods: 360,
      DecimalPlaces: 2,
    });
    expect(zeroRate.Schedule[359].EndingBalance).toBe(0);
    expect(zeroRate.TotalPrincipal).toBe(100);
    for (const row of zeroRate.Schedule) {
      expect(row.BeginningBalance).toBeGreaterThanOrEqual(0);
      expect(row.EndingBalance).toBeGreaterThanOrEqual(0);
      expect(row.Payment).toBeGreaterThanOrEqual(0);
      expect(row.PrincipalPaid).toBeGreaterThanOrEqual(0);
    }

    // Regression (F-8): oversized PaymentAmount override caps payoff at remaining balance.
    const earlyPayoff = BuildAmortizationSchedule({
      Principal: '1000.00',
      AnnualRate: '0.12',
      TotalPeriods: 6,
      PaymentAmount: '600.00',
      DecimalPlaces: 2,
    });
    expect(earlyPayoff.Schedule[5].EndingBalance).toBe(0);
    expect(earlyPayoff.TotalPrincipal).toBe(1000);
    for (const row of earlyPayoff.Schedule) {
      expect(row.BeginningBalance).toBeGreaterThanOrEqual(0);
      expect(row.EndingBalance).toBeGreaterThanOrEqual(0);
      expect(row.Payment).toBeGreaterThanOrEqual(0);
      expect(row.PrincipalPaid).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('tvm', () => {
  it('computes NPV, XNPV, IRR, XIRR, MIRR to <= 1e-8 against Excel golden values', () => {
    // Excel: =NPV(0.1, -10000, 3000, 4200, 6800) = 1188.4434123352225
    expect(Math.abs(Npv(0.1, [-10000, 3000, 4200, 6800]) - 1188.4434123352225)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Excel: =IRR({-70000,12000,15000,18000,21000,26000}) = 0.08663094803653162
    const irrVal = Irr([-70000, 12000, 15000, 18000, 21000, 26000]);
    expect(Math.abs(irrVal - 0.08663094803653162)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Npv(irrVal, [12000, 15000, 18000, 21000, 26000]) - 70000)).toBeLessThanOrEqual(1e-6);

    // Excel docs example for XIRR & XNPV
    const vals = [-10000, 2750, 4250, 3250, 2750];
    const dates = ['2008-01-01', '2008-03-01', '2008-10-30', '2009-02-15', '2009-04-01'];
    expect(Math.abs(Xnpv(0.09, vals, dates) - 2086.647602031535)).toBeLessThanOrEqual(GOLDEN_TOL);
    const xirrVal = Xirr(vals, dates);
    expect(Math.abs(xirrVal - 0.37336253351883136)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Xnpv(xirrVal, vals, dates))).toBeLessThanOrEqual(1e-6);

    // Regression (F-1): extreme positive roots above 100 must converge without hitting an artificial ceiling.
    const short14Dates = ['2025-01-01', '2025-01-15'];
    const short14Expected = Math.pow(1.2, 365 / 14) - 1;
    expect(Math.abs(Xirr([-100, 120], short14Dates) - short14Expected)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Xirr([-100, 120], short14Dates, short14Expected) - short14Expected)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Xnpv(Xirr([-100, 120], short14Dates), [-100, 120], short14Dates))).toBeLessThanOrEqual(1e-6);

    const short5Dates = ['2025-01-01', '2025-01-06'];
    const short5Expected = Math.pow(1.1, 365 / 5) - 1;
    expect(Math.abs(Xirr([-100, 110], short5Dates) - short5Expected)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Xnpv(Xirr([-100, 110], short5Dates), [-100, 110], short5Dates))).toBeLessThanOrEqual(1e-6);

    expect(Math.abs(Irr([-1, 1000]) - 999)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Irr([-1, 1000], 999) - 999)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Rate(1, -1000, 1) - 999)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Rate(1, -1000, 1, 0, 0, 999) - 999)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Regression (F-1): severe-loss roots arbitrarily close to -1 converge in log(1 + r) space.
    const loss5Dates = ['2025-01-01', '2025-01-06'];
    const loss5Expected = Math.pow(0.8, 365 / 5) - 1;
    expect(Math.abs(Xirr([-100, 80], loss5Dates) - loss5Expected)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Xirr([-100, 80], loss5Dates, loss5Expected) - loss5Expected)).toBeLessThanOrEqual(GOLDEN_TOL);

    const loss14Dates = ['2025-01-01', '2025-01-15'];
    const loss14Expected = Math.pow(0.5, 365 / 14) - 1;
    expect(Math.abs(Xirr([-100, 50], loss14Dates) - loss14Expected)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Xirr([-100, 50], loss14Dates, loss14Expected) - loss14Expected)).toBeLessThanOrEqual(GOLDEN_TOL);

    expect(Math.abs(Irr([-10_000_000, 1]) - -0.999_999_9)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Irr([-10_000_000, 1], -0.999_999_9) - -0.999_999_9)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Rate(1, 1, -10_000_000) - -0.999_999_9)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Unrepresentable deep-loss root (1 + r rounds to 0 in float64) still throws #NUM!.
    expect(() => Irr([-1e20, 1])).toThrow(FinancialMathError);
    try {
      Irr([-1e20, 1]);
    } catch (err) {
      expect((err as FinancialMathError).Code).toBe('#NUM!');
    }

    // Cash flows with sign changes but no real root must still throw #NUM!.
    expect(() => Irr([1, -1, 1])).toThrow(FinancialMathError);
    try {
      Irr([1, -1, 1]);
    } catch (err) {
      expect((err as FinancialMathError).Code).toBe('#NUM!');
    }

    // Regression (Cycle 6 F-1): same-day offsetting flows and runaway asymptotic tails must return #NUM!.
    const expectNumError = (fn: () => number): void => {
      expect(fn).toThrow(FinancialMathError);
      try {
        fn();
      } catch (err) {
        expect((err as FinancialMathError).Code).toBe('#NUM!');
      }
    };
    expectNumError(() => Xirr([-100, 100, 50, 60], ['2024-01-01', '2024-01-01', '2025-01-01', '2026-01-01']));
    expectNumError(() =>
      Xirr(
        [-1_000_000, 700_000, 300_000, 50_000, 60_000],
        ['2024-01-01', '2024-01-01', '2024-01-01', '2025-01-01', '2026-01-01']
      )
    );
    expectNumError(() => Xirr([-100, 100], ['2024-01-01', '2024-01-01']));
    expectNumError(() => Xirr([-0.3, 0.1, 0.2, 50, 60], ['2024-01-01', '2024-01-01', '2024-01-01', '2025-01-01', '2026-01-01']));
    expectNumError(() => Rate(12, 100, -100, 0, 1));

    // Regression (Cycle 6 F-1): same-day offsetting pair does not degrade genuine XIRR precision below 1e-8.
    const cleanXirr = Xirr([-1000, 1200], ['2025-01-01', '2026-01-01']);
    const offsetXirr = Xirr([-1e8, 1e8, -1000, 1200], ['2024-01-01', '2024-01-01', '2025-01-01', '2026-01-01']);
    expect(Math.abs(offsetXirr - cleanXirr)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(offsetXirr - 0.2)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Regression (Cycle 5 F-1): scale-invariant convergence across 18 orders of magnitude on multi-root series.
    const scales = [1e-9, 1, 1e3, 1e6, 1e9];
    const multiRoot5 = [-1, 0.5, 0.5, 0.5, -0.1];
    const irrBase5 = Irr(multiRoot5);
    expect(irrBase5).toBeGreaterThan(0.2);
    for (const k of scales) {
      const scaled = multiRoot5.map((v) => v * k);
      expect(Math.abs(Irr(scaled) - irrBase5)).toBeLessThanOrEqual(GOLDEN_TOL);
      expect(Math.abs(Irr(scaled, 0.1) - irrBase5)).toBeLessThanOrEqual(GOLDEN_TOL);
      expect(Irr(scaled, -0.8)).toBeLessThan(-0.8);
    }

    // Multi-root quadratic [-1, 2.3, -1.32] has exact roots 0.10 and 0.20; guess selects the intended root at all scales.
    const quadCf = [-1, 2.3, -1.32];
    for (const k of scales) {
      const scaled = quadCf.map((v) => v * k);
      expect(Math.abs(Irr(scaled, 0.3) - 0.2)).toBeLessThanOrEqual(GOLDEN_TOL);
      expect(Math.abs(Irr(scaled, 0.05) - 0.1)).toBeLessThanOrEqual(GOLDEN_TOL);
    }

    // XIRR scale invariance on a 6-flow multi-root series (default and explicit guesses).
    const xirrMultiCf = [-1, 0.4, 0.4, 0.4, 0.4, -0.5];
    const xirrMultiDates = ['2020-01-01', '2021-01-01', '2022-01-01', '2023-01-01', '2024-01-01', '2025-01-01'];
    const xirrBase = Xirr(xirrMultiCf, xirrMultiDates);
    const xirrNegBase = Xirr(xirrMultiCf, xirrMultiDates, -0.7);
    expect(xirrBase).toBeGreaterThan(0);
    expect(xirrNegBase).toBeLessThan(-0.3);
    for (const k of scales) {
      const scaled = xirrMultiCf.map((v) => v * k);
      expect(Math.abs(Xirr(scaled, xirrMultiDates) - xirrBase)).toBeLessThanOrEqual(GOLDEN_TOL);
      expect(Math.abs(Xirr(scaled, xirrMultiDates, 0.2) - xirrBase)).toBeLessThanOrEqual(GOLDEN_TOL);
      expect(Math.abs(Xirr(scaled, xirrMultiDates, -0.7) - xirrNegBase)).toBeLessThanOrEqual(GOLDEN_TOL);
    }

    // RATE scale invariance across 18 orders of magnitude.
    const rateBase = Rate(48, -200, 8000);
    for (const k of scales) {
      expect(Math.abs(Rate(48, -200 * k, 8000 * k) - rateBase)).toBeLessThanOrEqual(GOLDEN_TOL);
      expect(Math.abs(Rate(48, -200 * k, 8000 * k, 0, 0, 0.01) - rateBase)).toBeLessThanOrEqual(GOLDEN_TOL);
    }

    // Excel docs example: =MIRR({-120000,39000,30000,21000,37000,46000}, 0.1, 0.12)
    expect(Math.abs(Mirr([-120000, 39000, 30000, 21000, 37000, 46000], 0.1, 0.12) - 0.1260941303659051)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
  });

  it('terminates on underflowing RATE/IRR and rejects noise roots across n=1..480 (Cycle 7 F-1 & F-2)', () => {
    const expectNumError = (fn: () => number): void => {
      expect(fn).toThrow(FinancialMathError);
      try {
        fn();
      } catch (err) {
        expect((err as FinancialMathError).Code).toBe('#NUM!');
      }
    };

    // F-1: terminating log-space lower bracket search and trailing-zero IRR handling.
    expectNumError(() => Rate(21, 0, -100));
    expectNumError(() => Rate(60, 0, -100));
    expectNumError(() => Rate(360, 0, -100));
    expectNumError(() => Irr([100, -150, 100, ...Array<number>(30).fill(0)]));
    expect(Math.abs(Irr([-100, 60, 60, ...Array<number>(30).fill(0)], -1) - 0.13066238629)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Cycle 10 F-4: deep-loss IRR followed by many trailing or interior zeros still converges to -0.95.
    for (const trailingZeros of [0, 100, 300, 360, 500]) {
      const series = [-100, 5, ...Array<number>(trailingZeros).fill(0)];
      expect(Math.abs(Irr(series) - -0.95), `trailingZeros=${trailingZeros}`).toBeLessThanOrEqual(GOLDEN_TOL);
      expect(Math.abs(Irr(series, -0.9) - -0.95), `trailingZeros=${trailingZeros}, guess=-0.9`).toBeLessThanOrEqual(
        GOLDEN_TOL
      );
    }
    const interiorZerosSeries = [-100, ...Array<number>(350).fill(0), 100];
    expect(Math.abs(Irr(interiorZerosSeries) - 0)).toBeLessThanOrEqual(GOLDEN_TOL);

    // F-2: reject rounding-noise sign changes and identically-zero RATE(1, -pv, pv, 0, 1).
    for (const pv of [-1, -100, -1e6, -12345.67]) {
      for (let n = 1; n <= 480; n++) {
        expectNumError(() => Rate(n, -pv, pv, 0, 1));
      }
    }
    for (let q = 5; q < 240; q++) {
      const n = q * 0.25;
      if (Number.isInteger(n)) continue;
      expectNumError(() => Rate(n, 100, -100, 0, 1));
    }
    // Genuine large roots must still converge accurately.
    expect(Math.abs(Rate(1, -1e18, 1) - (1e18 - 1)) / 1e18).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Rate(1, -1e20, 1) - (1e20 - 1)) / 1e20).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Irr([-1, 1e18]) - (1e18 - 1)) / 1e18).toBeLessThanOrEqual(GOLDEN_TOL);
  }, 10_000);

  it('computes PMT, IPMT, PPMT, PV, FV, NPER, RATE to <= 1e-8', () => {
    const pmtVal = Pmt(0.08 / 12, 10, 10000);
    expect(Math.abs(pmtVal - -1037.032089359155)).toBeLessThanOrEqual(GOLDEN_TOL);

    const ipmt1 = Ipmt(0.08 / 12, 1, 10, 10000);
    const ppmt1 = Ppmt(0.08 / 12, 1, 10, 10000);
    expect(Math.abs(ipmt1 + ppmt1 - pmtVal)).toBeLessThanOrEqual(GOLDEN_TOL);
    // Independent amortization goldens for type = 0 (periods 1, 2, 5, 10)
    expect(Math.abs(ipmt1 - -66.666_666_666_666_67)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(ppmt1 - -970.365_422_692_497)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ipmt(0.08 / 12, 2, 10, 10000) - -60.197_563_848_716_69)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ppmt(0.08 / 12, 2, 10, 10000) - -976.834_525_510_447)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ipmt(0.08 / 12, 5, 10, 10000) - -40.530_339_302_654_36)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ppmt(0.08 / 12, 5, 10, 10000) - -996.501_750_056_509_2)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ipmt(0.08 / 12, 10, 10, 10000) - -6.867_762_181_185_738)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ppmt(0.08 / 12, 10, 10, 10000) - -1030.164_327_177_977_8)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Independent amortization goldens for type = 1 (periods 1, 2, 6, 12)
    expect(Ipmt(0.1 / 12, 1, 12, 10000, 0, 1)).toBe(0);
    expect(Math.abs(Ppmt(0.1 / 12, 1, 12, 10000, 0, 1) - -871.893_096_495_966)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ipmt(0.1 / 12, 2, 12, 10000, 0, 1) - -76.067_557_529_200_29)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ppmt(0.1 / 12, 2, 12, 10000, 0, 1) - -795.825_538_966_765_7)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ipmt(0.1 / 12, 6, 12, 10000, 0, 1) - -49.206_599_562_431_1)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ppmt(0.1 / 12, 6, 12, 10000, 0, 1) - -822.686_496_933_535)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ipmt(0.1 / 12, 12, 12, 10000, 0, 1) - -7.205_728_070_214_262)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ppmt(0.1 / 12, 12, 12, 10000, 0, 1) - -864.687_368_425_751_7)).toBeLessThanOrEqual(GOLDEN_TOL);

    expect(Math.abs(Pv(0.08 / 12, 10, pmtVal) - 10000)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Fv(0.06 / 12, 10, -200, -500, 1) - 2581.403374060134)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Nper(0.12 / 12, -100, -1000, 10000, 1) - 59.67386567429467)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Rate(48, -200, 8000) * 12 - 0.09241767016049825)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Pmt(0, 10, 1000)).toBe(-100);
    expect(Nper(0, -100, 1000)).toBe(10);

    // Regression (F-2): tiny non-zero rates avoid catastrophic cancellation via expm1/log1p.
    expect(Math.abs(Pmt(1e-12, 10, 1000) - -100.000_000_000_55)).toBeLessThanOrEqual(1e-11);
    expect(Math.abs(Pv(1e-10, 120, -100) - 11_999.999_927_4)).toBeLessThanOrEqual(1e-7);
    expect(Math.abs(Fv(1e-10, 120, -100) - 12_000.000_071_4)).toBeLessThanOrEqual(1e-7);
    expect(Math.abs(Nper(1e-12, -100, 1000) - 10.000_000_000_045)).toBeLessThanOrEqual(1e-10);

    // Chaining RATE -> PMT at near-zero effective rate remains exact.
    const zeroRate = Rate(10, -100, 1000);
    expect(Math.abs(zeroRate)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(Pmt(zeroRate, 10, 1000) - -100)).toBeLessThanOrEqual(1e-10);

    // Machine-epsilon rates (~1e-17) match zero-rate limits cleanly.
    const epsRate = (0.1 + 0.2 - 0.3) / 12;
    expect(Math.abs(Pmt(epsRate, 12, 1000) - -1000 / 12)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(Pmt(1e-17, 10, 1000) - -100)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(Pv(1e-17, 120, -100) - 12_000)).toBeLessThanOrEqual(1e-10);
    expect(Math.abs(Fv(1e-17, 120, -100) - 12_000)).toBeLessThanOrEqual(1e-10);
    expect(Math.abs(Nper(1e-17, -100, 1000) - 10)).toBeLessThanOrEqual(1e-10);
    expect(Math.abs(Rate(10, -100, 1000, 0, 0, 1e-12))).toBeLessThanOrEqual(1e-12);
  });

  it('computes SLN, DB, DDB, EFFECT, NOMINAL to <= 1e-8', () => {
    expect(Sln(30000, 7500, 10)).toBe(2250);
    // Excel docs: =DB(1000000, 100000, 6, 1, 7) = 186083.33333333334; period 7 = 15845.098473848071 (using 3-decimal rate 0.319)
    expect(Math.abs(Db(1_000_000, 100_000, 6, 1, 7) - 186_083.333_333_333_34)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Db(1_000_000, 100_000, 6, 7, 7) - 15_845.098_473_848_071)).toBeLessThanOrEqual(GOLDEN_TOL);
    // Excel docs: =DDB(2400, 300, 10, 1) = 480; closed-form fractional period 1.5 and salvage clamp at period 10.
    expect(Ddb(2400, 300, 10, 1)).toBe(480);
    expect(Math.abs(Ddb(2400, 300, 10, 1.5) - 429.325_051_679_959_2)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Ddb(2400, 300, 10, 10) - 22.122_547_200_000_156)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Ddb(1000, 200, 2, 1, 2)).toBe(800);
    expect(Ddb(1000, 200, 2, 2, 2)).toBe(0);
    expect(Math.abs(Effect(0.0525, 4) - 0.05354266737075866)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Nominal(Effect(0.0525, 4), 4) - 0.0525)).toBeLessThanOrEqual(GOLDEN_TOL);
  });

  it('throws typed FinancialMathError codes on unsolvable inputs', () => {
    expect(() => Irr([100, 200, 300])).toThrow(FinancialMathError);
    expect(() => Xnpv(-1, [-100, 200], ['2025-01-01', '2026-01-01'])).toThrow(FinancialMathError);
    expect(() => Mirr([100, 200], 0.1, 0.1)).toThrow(FinancialMathError);

    // Regression (F-13): Excel returns #NUM! when any date precedes dates[0].
    expect(() => Xnpv(0.1, [-100, 200], ['2025-06-01', '2025-01-01'])).toThrow(FinancialMathError);
    expect(() => Xirr([-100, 200], ['2025-06-01', '2025-01-01'])).toThrow(FinancialMathError);
    try {
      Xnpv(0.1, [-100, 200], ['2025-06-01', '2025-01-01']);
    } catch (err) {
      expect((err as FinancialMathError).Code).toBe('#NUM!');
    }

    // Regression (F-6): impossible ISO calendar dates throw #VALUE! in XNPV and XIRR.
    expect(() => Xnpv(0.1, [-100, 200], ['2024-02-31', '2024-03-31'])).toThrow(FinancialMathError);
    expect(() => Xirr([-100, 200], ['2024-02-31', '2024-03-31'])).toThrow(FinancialMathError);
    try {
      Xnpv(0.1, [-100, 200], ['2024-02-31', '2024-03-31']);
    } catch (err) {
      expect((err as FinancialMathError).Code).toBe('#VALUE!');
    }
  });

  it('computes DCF valuation with Gordon Growth, Exit Multiple, mid-year, and sensitivity grid', () => {
    const dcf = CalculateDcfValuation({
      FreeCashFlows: [100, 110, 121, 133.1, 146.41],
      Wacc: 0.1,
      TerminalMethod: 'gordon-growth',
      TerminalGrowthRate: 0.03,
      NetDebt: 500,
      ShareCount: 100,
      SensitivityWaccValues: [0.09, 0.1, 0.11],
      SensitivityGrowthValues: [0.02, 0.03],
    });
    const expectedTv = (146.41 * 1.03) / 0.07;
    expect(Math.abs(dcf.TerminalValue - expectedTv)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(dcf.EquityValue).toBeCloseTo(dcf.EnterpriseValue - 500, 8);
    expect(dcf.ImpliedSharePrice).toBeCloseTo(dcf.EquityValue / 100, 8);
    expect(dcf.SensitivityGrid?.EnterpriseValues).toHaveLength(3);
    expect(dcf.SensitivityGrid?.EnterpriseValues[1][1]).toBeCloseTo(dcf.EnterpriseValue, 8);

    const exitDcf = CalculateDcfValuation({
      FreeCashFlows: [100, 120],
      Wacc: 0.1,
      TerminalMethod: 'exit-multiple',
      ExitMultiple: 10,
      TerminalMetric: 200,
      MidYearConvention: true,
    });
    expect(exitDcf.TerminalValue).toBe(2000);
    expect(exitDcf.PresentValueOfExplicitFcfs).toBeCloseTo(100 / Math.sqrt(1.1) + 120 / Math.pow(1.1, 1.5), 8);
    expect(exitDcf.PresentValueOfTerminalValue).toBeCloseTo(2000 / Math.pow(1.1, 2), 8);

    // Regression (F-9): flat 100 perpetuity at 10% under mid-year Gordon Growth has analytic EV = 1000 * sqrt(1.1).
    const flatPerpetuity = CalculateDcfValuation({
      FreeCashFlows: [100, 100, 100, 100, 100],
      Wacc: 0.1,
      TerminalMethod: 'gordon-growth',
      TerminalGrowthRate: 0,
      MidYearConvention: true,
      SensitivityWaccValues: [0.1],
      SensitivityGrowthValues: [0],
    });
    const analyticEv = 1000 * Math.sqrt(1.1);
    expect(Math.abs(flatPerpetuity.EnterpriseValue - analyticEv)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((flatPerpetuity.SensitivityGrid?.EnterpriseValues[0][0] ?? 0) - analyticEv)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
  });
});

describe('statistics', () => {
  it('computes descriptive statistics and percentiles/quartiles accurately', () => {
    const sample = [1345, 1301, 1368, 1322, 1310, 1370, 1318, 1350, 1303, 1299];
    expect(Math.abs(StdevS(sample) - 27.463_915_719_843_496)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(StdevP(sample) - 26.054_558_142_482_477)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(VarS(sample) - 754.266_666_666_666_7)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(VarP(sample) - 678.84)).toBeLessThanOrEqual(GOLDEN_TOL);

    const ordered = [1, 2, 3, 4];
    expect(PercentileInc(ordered, 0.3)).toBeCloseTo(1.9, 12);
    expect(PercentileExc([1, 2, 3, 4, 5, 6, 7, 8, 9], 0.25)).toBeCloseTo(2.5, 12);
    expect(QuartileInc([1, 2, 4, 7, 8, 9, 10, 12], 1)).toBeCloseTo(3.5, 12);
    expect(() => PercentileExc([1, 2, 3], 0.1)).toThrow(FinancialMathError);
  });

  it('computes CORREL, COVARIANCE.P, SLOPE, INTERCEPT, FORECAST.LINEAR accurately', () => {
    const xs = [3, 2, 4, 5, 6];
    const ys = [9, 7, 12, 15, 17];
    expect(Math.abs(Correl(xs, ys) - 0.997_054_485_501_581_5)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(CovarianceP(xs, ys) - 5.2)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Slope(ys, xs) - 2.6)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Intercept(ys, xs) - 1.6)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(ForecastLinear(10, ys, xs) - 27.6)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Constant Y with non-constant X is valid (slope = 0, intercept = constant Y).
    expect(Slope([0.1, 0.1, 0.1], [1, 2, 3])).toBe(0);
    expect(Intercept([0.1, 0.1, 0.1], [1, 2, 3])).toBeCloseTo(0.1, 12);
    expect(ForecastLinear(5, [0.1, 0.1, 0.1], [1, 2, 3])).toBeCloseTo(0.1, 12);

    // Regression (Cycle 5 F-2): constant arrays whose mean is not exact in float64 must throw #DIV/0!.
    const expectDivZero = (fn: () => number): void => {
      expect(fn).toThrow(FinancialMathError);
      try {
        fn();
      } catch (err) {
        expect((err as FinancialMathError).Code).toBe('#DIV/0!');
      }
    };
    for (const c of [0.1, 0.7]) {
      const constArr = [c, c, c];
      const varying = [1, 2, 4];
      expectDivZero(() => Slope(varying, constArr));
      expectDivZero(() => Intercept(varying, constArr));
      expectDivZero(() => ForecastLinear(5, varying, constArr));
      expectDivZero(() => Correl(varying, constArr));
      expectDivZero(() => Correl(constArr, varying));
      expectDivZero(() => Correl(constArr, constArr));
    }
  });

  it('computes normal, lognormal, and confidence interval functions to <= 1e-12 round-trip', () => {
    expect(Math.abs(NormSDist(0, true) - 0.5)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSDist(1.959_963_984_540_054, true) - 0.975)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(0.975) - 1.959_963_984_540_054)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(0.001) - -3.090_232_306_167_813)).toBeLessThanOrEqual(1e-12);
    // Regression (Cycle 14 F-4): upper-tail NormSInv matches scipy.stats.norm.ppf to <= 1e-12.
    expect(Math.abs(NormSInv(0.999999) - 4.753_424_308_817_087)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(1 - 1e-8) - 5.612_001_243_305_505)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(1 - 1e-10) - 6.361_340_889_697_422)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(1 - 1e-12) - 7.034_486_910_047_835_6)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(1 - 1e-14) - 7.650_730_905_155_642)).toBeLessThanOrEqual(1e-12);
    const upperP = 1 - 1e-10;
    expect(NormSInv(upperP)).toBe(-NormSInv(1 - upperP));
    expect(Math.abs(NormDist(42, 40, 1.5, true) - 0.908_788_780_274_132_1)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(NormDist(42, 40, 1.5, false) - 0.109_340_049_783_995_77)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(NormInv(0.908_788_780_274_132_1, 40, 1.5) - 42)).toBeLessThanOrEqual(1e-10);
    expect(Math.abs(LognormDist(4, 3.5, 1.2, true) - 0.039_083_555_706_800_495)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(LognormInv(LognormDist(4, 3.5, 1.2, true), 3.5, 1.2) - 4)).toBeLessThanOrEqual(1e-10);
    expect(Math.abs(ConfidenceNorm(0.05, 2.5, 50) - 0.692_951_912_174_838_7)).toBeLessThanOrEqual(GOLDEN_TOL);
  });
});

describe('monte-carlo', () => {
  it('provides deterministic PRNGs', () => {
    const a1 = CreateMulberry32(123);
    const a2 = CreateMulberry32(123);
    expect([a1.Next(), a1.Next(), a1.Next()]).toEqual([a2.Next(), a2.Next(), a2.Next()]);

    const x1 = CreateXoshiro128StarStar(999);
    const x2 = CreateXoshiro128StarStar(999);
    expect([x1.Next(), x1.Next(), x1.Next()]).toEqual([x2.Next(), x2.Next(), x2.Next()]);
  });

  it('validates Cholesky decomposition symmetry and positive definiteness', () => {
    const lower = CholeskyDecompose([
      [1, 0.5],
      [0.5, 1],
    ]);
    expect(lower[0][0]).toBeCloseTo(1, 12);
    expect(lower[1][0]).toBeCloseTo(0.5, 12);
    expect(lower[1][1]).toBeCloseTo(Math.sqrt(0.75), 12);

    expect(() =>
      CholeskyDecompose([
        [1, 0.9],
        [0.1, 1],
      ])
    ).toThrow(FinancialMathError);
    expect(() =>
      CholeskyDecompose([
        [1, 1.5],
        [1.5, 1],
      ])
    ).toThrow(FinancialMathError);
    // Regression (F-6): reject non-unit diagonal matrices.
    expect(() =>
      CholeskyDecompose([
        [4, 0],
        [0, 9],
      ])
    ).toThrow(FinancialMathError);
  });

  it('samples all supported marginal distributions and validates parameters', () => {
    expect(SampleDistribution({ Kind: 'normal', Mean: 10, StdDev: 2 }, 1.5)).toBe(13);
    expect(SampleDistribution({ Kind: 'lognormal', Mu: 0, Sigma: 1 }, 0)).toBe(1);
    expect(SampleDistribution({ Kind: 'uniform', Min: 5, Max: 15 }, 0)).toBeCloseTo(10, 8);
    expect(SampleDistribution({ Kind: 'triangular', Min: 0, Mode: 5, Max: 10 }, 0)).toBeCloseTo(5, 8);
    expect(SampleDistribution({ Kind: 'pert', Min: 0, Mode: 5, Max: 10, Lambda: 4 }, 0)).toBeCloseTo(5, 6);
    // Regression (F-2): Bernoulli preserves positive copula correlation (large z -> high outcome).
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0.5, LowValue: -1, HighValue: 1 }, -2)).toBe(-1);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0.5, LowValue: -1, HighValue: 1 }, 2)).toBe(1);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0, LowValue: -1, HighValue: 1 }, 10)).toBe(-1);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 1, LowValue: -1, HighValue: 1 }, -10)).toBe(1);
    // Regression (F-16): Bernoulli keeps inverse CDF monotone in value even when HighValue < LowValue.
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0.3, LowValue: 0, HighValue: -1 }, -2)).toBe(-1);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0.3, LowValue: 0, HighValue: -1 }, 2)).toBe(0);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0, LowValue: 0, HighValue: -1 }, -2)).toBe(0);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 1, LowValue: 0, HighValue: -1 }, 2)).toBe(-1);

    // Regression (F-5): invalid distribution parameters throw FinancialMathError.
    expect(() => SampleDistribution({ Kind: 'triangular', Min: 0, Mode: 12, Max: 10 }, 0)).toThrow(FinancialMathError);
    expect(() => SampleDistribution({ Kind: 'normal', Mean: 0, StdDev: -1 }, 0)).toThrow(FinancialMathError);
    expect(() => SampleDistribution({ Kind: 'bernoulli', Probability: 7 }, 0)).toThrow(FinancialMathError);
    expect(() => SampleDistribution({ Kind: 'pert', Min: 5, Mode: 2, Max: 10 }, 0)).toThrow(FinancialMathError);
    expect(() => SampleDistribution({ Kind: 'pert', Min: 0, Mode: 5, Max: 10, Lambda: 0 }, 0)).toThrow(FinancialMathError);
    expect(() => SampleDistribution({ Kind: 'uniform', Min: 10, Max: 5 }, 0)).toThrow(FinancialMathError);
  });

  it('preserves positive correlation between Normal and Bernoulli drivers (F-2)', () => {
    const res = RunCorrelatedMonteCarlo({
      Paths: 4_000,
      Periods: 1,
      Seed: 777,
      Drivers: [
        { Id: 'norm', Name: 'Normal', Distribution: { Kind: 'normal', Mean: 0, StdDev: 1 }, Sign: 1 },
        { Id: 'bern', Name: 'Bernoulli', Distribution: { Kind: 'bernoulli', Probability: 0.5, LowValue: 0, HighValue: 1 }, Sign: 1 },
      ],
      CorrelationMatrix: [
        [1, 0.9],
        [0.9, 1],
      ],
    });
    const normCorr = res.DriverRankCorrelations.find((d) => d.DriverId === 'norm')?.SpearmanRho ?? 0;
    const bernCorr = res.DriverRankCorrelations.find((d) => d.DriverId === 'bern')?.SpearmanRho ?? 0;
    expect(normCorr).toBeGreaterThan(0.7);
    expect(bernCorr).toBeGreaterThan(0.7);
  });

  it('preserves positive correlation between Normal and Bernoulli drivers when HighValue < LowValue (F-16)', () => {
    const paths = 10_000;
    const normals: number[] = [];
    const bernoullis: number[] = [];
    RunCorrelatedMonteCarlo({
      Paths: paths,
      Periods: 1,
      Seed: 42,
      ComputeDriverRankCorrelations: false,
      Drivers: [
        { Id: 'norm', Name: 'Normal', Distribution: { Kind: 'normal', Mean: 0, StdDev: 1 }, Sign: 1 },
        { Id: 'bern', Name: 'Loss', Distribution: { Kind: 'bernoulli', Probability: 0.3, LowValue: 0, HighValue: -1 }, Sign: 1 },
      ],
      CorrelationMatrix: [
        [1, 0.9],
        [0.9, 1],
      ],
      EvaluatePeriod: (_t, driverValues, prevCash) => {
        normals.push(driverValues[0]);
        bernoullis.push(driverValues[1]);
        return prevCash + driverValues[0] + driverValues[1];
      },
    });

    let sumNB = 0;
    let lossCount = 0;
    for (let i = 0; i < paths; i++) {
      sumNB += normals[i] * bernoullis[i];
      if (bernoullis[i] === -1) lossCount++;
    }
    const meanNB = sumNB / paths;
    const empiricalP = lossCount / paths;
    expect(empiricalP).toBeCloseTo(0.3, 1);
    expect(meanNB).toBeGreaterThan(0.2);

    // Also verify exact analytical expectation at rho = 1 is positive (~+0.3477).
    let exactSum = 0;
    for (let i = 0; i < 4_000; i++) {
      const z = NormSInv((i + 0.5) / 4_000);
      exactSum += z * SampleDistribution({ Kind: 'bernoulli', Probability: 0.3, LowValue: 0, HighValue: -1 }, z);
    }
    expect(exactSum / 4_000).toBeGreaterThan(0.3);
  });

  it('matches SampleDistribution accurately across PERT shapes including extreme tails (F-18)', () => {
    const paths = 10_000;
    const seed = 12345;
    // Capture the exact Mulberry32 Box-Muller z sequence from a normal(0,1) driver run
    const zDraws: number[] = [];
    RunCorrelatedMonteCarlo({
      Paths: paths,
      Periods: 1,
      Seed: seed,
      ComputeDriverRankCorrelations: false,
      Drivers: [{ Id: 'z', Name: 'Z', Distribution: { Kind: 'normal', Mean: 0, StdDev: 1 } }],
      EvaluatePeriod: (_t, dv) => {
        zDraws.push(dv[0]);
        return dv[0];
      },
    });

    const shapes: Array<{ Min: number; Mode: number; Max: number; Lambda: number }> = [
      { Min: 0, Mode: 50, Max: 50, Lambda: 4 },
      { Min: 0, Mode: 0, Max: 50, Lambda: 4 },
      { Min: 0, Mode: 10, Max: 50, Lambda: 4 },
      { Min: 0, Mode: 25, Max: 50, Lambda: 4 },
      { Min: 0, Mode: 1, Max: 50, Lambda: 4 },
      { Min: 0, Mode: 49, Max: 50, Lambda: 4 },
    ];

    for (const s of shapes) {
      const mcValues: number[] = [];
      RunCorrelatedMonteCarlo({
        Paths: paths,
        Periods: 1,
        Seed: seed,
        ComputeDriverRankCorrelations: false,
        Drivers: [{ Id: 'p', Name: 'PERT', Distribution: { Kind: 'pert', ...s } }],
        EvaluatePeriod: (_t, dv) => {
          mcValues.push(dv[0]);
          return dv[0];
        },
      });
      const range = s.Max - s.Min;
      let maxRelErr = 0;
      for (let i = 0; i < paths; i++) {
        const exact = SampleDistribution({ Kind: 'pert', ...s }, zDraws[i]);
        const relErr = Math.abs(mcValues[i] - exact) / range;
        if (relErr > maxRelErr) maxRelErr = relErr;
      }
      expect(maxRelErr).toBeLessThan(1e-6);
    }

    // Verify fastNormSCdf accuracy on uniform driver across the same draws
    const unifValues: number[] = [];
    RunCorrelatedMonteCarlo({
      Paths: paths,
      Periods: 1,
      Seed: seed,
      ComputeDriverRankCorrelations: false,
      Drivers: [{ Id: 'u', Name: 'Uniform', Distribution: { Kind: 'uniform', Min: 0, Max: 1 } }],
      EvaluatePeriod: (_t, dv) => {
        unifValues.push(dv[0]);
        return dv[0];
      },
    });
    let maxUnifErr = 0;
    for (let i = 0; i < paths; i++) {
      const err = Math.abs(unifValues[i] - NormSDist(zDraws[i], true));
      if (err > maxUnifErr) maxUnifErr = err;
    }
    expect(maxUnifErr).toBeLessThan(1e-7);
  });

  it('matches TroughSummary and CashAtRisk with ComputeDriverRankCorrelations true vs false (F-1)', () => {
    const config = {
      Paths: 10_000,
      Periods: 13,
      Seed: 20261224,
      StartingCash: 1_200_000,
      CashFloor: 500_000,
      Drivers: [
        { Id: 'rev', Name: 'Core Revenue', Distribution: { Kind: 'normal' as const, Mean: 180_000, StdDev: 25_000 }, Sign: 1 as const },
        { Id: 'pipe', Name: 'Pipeline Collections', Distribution: { Kind: 'lognormal' as const, Mu: 10.8, Sigma: 0.3 }, Sign: 1 as const },
        { Id: 'payroll', Name: 'Payroll', Distribution: { Kind: 'normal' as const, Mean: 140_000, StdDev: 8_000 }, Sign: -1 as const },
        { Id: 'cogs', Name: 'COGS', Distribution: { Kind: 'normal' as const, Mean: 60_000, StdDev: 10_000 }, Sign: -1 as const },
        { Id: 'opex', Name: 'OpEx', Distribution: { Kind: 'normal' as const, Mean: 35_000, StdDev: 5_000 }, Sign: -1 as const },
      ],
      CorrelationMatrix: [
        [1.0, 0.5, 0.1, 0.4, 0.2],
        [0.5, 1.0, 0.0, 0.2, 0.1],
        [0.1, 0.0, 1.0, 0.2, 0.3],
        [0.4, 0.2, 0.2, 1.0, 0.2],
        [0.2, 0.1, 0.3, 0.2, 1.0],
      ],
    };

    // Warm-up JIT once before timing assertion (mirrors real V8 steady state)
    RunCorrelatedMonteCarlo({ ...config, Paths: 500 });
    const fanOnly = RunCorrelatedMonteCarlo({ ...config, ComputeDriverRankCorrelations: false });
    const run1 = RunCorrelatedMonteCarlo(config);
    const run2 = RunCorrelatedMonteCarlo(config);

    console.info(
      `[FinancialMath Benchmark] 10,000 × 5-driver × 13-period correlated MC: ${fanOnly.DurationMs.toFixed(2)} ms (fan+trough), ${run1.DurationMs.toFixed(2)} ms (with 5× Spearman)`
    );

    expect(run1.TroughSummary).toEqual(fanOnly.TroughSummary);
    expect(run1.CashAtRisk).toBe(fanOnly.CashAtRisk);
    // Minimum-of-path balance is mildly left-skewed (not aliased to a driver sum ~455k like before F-1).
    expect(Math.abs(run1.TroughSummary.P50 - run1.TroughSummary.Mean) / run1.TroughSummary.Mean).toBeLessThan(0.05);
    expect(run1.Periods).toBe(13);
    expect(run1.PeriodSummaries).toHaveLength(13);
    expect(run1.TroughSummary).toEqual(run2.TroughSummary);
    expect(run1.BreachProbability).toBe(run2.BreachProbability);
    expect(run1.TroughSummary.P10).toBeLessThanOrEqual(run1.TroughSummary.P50);
    expect(run1.TroughSummary.P50).toBeLessThanOrEqual(run1.TroughSummary.P90);
    expect(run1.CashAtRisk).toBeCloseTo(run1.TroughSummary.P50 - run1.TroughSummary.P10, 8);
    expect(run1.BreachProbability).toBeGreaterThanOrEqual(0);
    expect(run1.BreachProbability).toBeLessThanOrEqual(1);
    expect(run1.DriverRankCorrelations).toHaveLength(5);

    // Hand-computed discrete golden trough distribution: StartingCash=100, single Bernoulli(0.5, -20, +10), 1 period.
    const discrete = RunCorrelatedMonteCarlo({
      Paths: 4_000,
      Periods: 1,
      Seed: 42,
      StartingCash: 100,
      CashFloor: 90,
      Drivers: [{ Id: 'd', Name: 'Binary', Distribution: { Kind: 'bernoulli', Probability: 0.5, LowValue: -20, HighValue: 10 } }],
    });
    expect(discrete.TroughSummary.P10).toBe(80);
    expect(discrete.TroughSummary.P90).toBe(110);
    expect(discrete.BreachProbability).toBeCloseTo(0.5, 1);

    // PERT inverse-CDF LUT speed and mean accuracy check (F-10)
    const pertRun = RunCorrelatedMonteCarlo({
      Paths: 10_000,
      Periods: 1,
      Seed: 42,
      StartingCash: 0,
      Drivers: [{ Id: 'p', Name: 'PERT', Distribution: { Kind: 'pert', Min: 0, Mode: 10, Max: 50, Lambda: 4 } }],
    });
    const expectedPertMean = (0 + 4 * 10 + 50) / 6;
    expect(Math.abs(pertRun.TerminalSummary.Mean - expectedPertMean)).toBeLessThan(0.5);
    expect(pertRun.DurationMs).toBeLessThan(200);
    // Regression guard (< 500ms) for loaded CI runners on default config with Spearman.
    expect(run1.DurationMs).toBeLessThan(500);
  });

  it('ranks tornado sensitivity impacts by absolute swing and Spearman rank correlation (F-11)', () => {
    const res = RunTornadoSensitivity({
      Drivers: [
        { Id: 'small', Name: 'Small', BaseValue: 10, LowValue: 9, HighValue: 11 },
        { Id: 'big', Name: 'Big', BaseValue: 100, LowValue: 50, HighValue: 150 },
        { Id: 'med', Name: 'Medium', BaseValue: 50, LowValue: 30, HighValue: 70 },
      ],
      Evaluate: (v) => v[0] + v[1] - 0.5 * v[2],
      RankSamples: 512,
      Seed: 42,
    });
    expect(res.BaseOutcome).toBe(85);
    expect(res.Impacts.map((i) => i.DriverId)).toEqual(['big', 'med', 'small']);
    expect(res.Impacts[0].AbsSwing).toBe(100);
    expect(res.Impacts[1].Swing).toBe(-20);
    expect(res.Impacts[0].SpearmanRho).toBeGreaterThan(0.9);
    expect(res.Impacts[1].SpearmanRho).toBeLessThan(0);
    expect(res.RankCorrelations.map((r) => r.DriverId)).toEqual(['big', 'med', 'small']);
  });

  it('rejects non-finite simulation parameters and out-of-range CashAtRiskQuantile (F-5)', () => {
    const baseDriver = {
      Id: 'rev',
      Name: 'Revenue',
      Distribution: { Kind: 'normal' as const, Mean: 100, StdDev: 10 },
    };

    expect(() =>
      RunCorrelatedMonteCarlo({ Paths: 10, Periods: 2, StartingCash: Number.NaN, Drivers: [baseDriver] })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunCorrelatedMonteCarlo({ Paths: 10, Periods: 2, CashFloor: Number.NaN, Drivers: [baseDriver] })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunCorrelatedMonteCarlo({ Paths: 10, Periods: 2, CashAtRiskQuantile: Number.NaN, Drivers: [baseDriver] })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunCorrelatedMonteCarlo({ Paths: 10, Periods: 2, CashAtRiskQuantile: -0.01, Drivers: [baseDriver] })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunCorrelatedMonteCarlo({ Paths: 10, Periods: 2, CashAtRiskQuantile: 1.01, Drivers: [baseDriver] })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunCorrelatedMonteCarlo({
        Paths: 10,
        Periods: 2,
        Drivers: [{ ...baseDriver, Sign: Number.NaN }],
      })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunCorrelatedMonteCarlo({
        Paths: 10,
        Periods: 2,
        Drivers: [{ ...baseDriver, PeriodWeights: [1, Number.POSITIVE_INFINITY] }],
      })
    ).toThrow(FinancialMathError);
  });

  it('rejects non-finite simulated cash from EvaluatePeriod or lognormal overflow with #NUM! (F-2)', () => {
    let capturedErr: unknown;
    try {
      RunCorrelatedMonteCarlo({
        Paths: 100,
        Periods: 4,
        Seed: 42,
        StartingCash: 100,
        CashFloor: 0,
        Drivers: [{ Id: 'd', Name: 'Shock', Distribution: { Kind: 'normal', Mean: 0, StdDev: 60 } }],
        EvaluatePeriod: (_t, driverValues, prevCash) => {
          const next = prevCash + driverValues[0];
          return next < 0 ? Number.NaN : next;
        },
      });
    } catch (err) {
      capturedErr = err;
    }
    expect(capturedErr).toBeInstanceOf(FinancialMathError);
    expect((capturedErr as FinancialMathError).Code).toBe('#NUM!');
    expect((capturedErr as FinancialMathError).message).toMatch(/path \d+, period \d+/);

    let overflowErr: unknown;
    try {
      RunCorrelatedMonteCarlo({
        Paths: 100,
        Periods: 2,
        Seed: 7,
        StartingCash: 100,
        CashFloor: 0,
        Drivers: [{ Id: 'ln', Name: 'Overflow', Distribution: { Kind: 'lognormal', Mu: 705, Sigma: 3 } }],
      });
    } catch (err) {
      overflowErr = err;
    }
    expect(overflowErr).toBeInstanceOf(FinancialMathError);
    expect((overflowErr as FinancialMathError).Code).toBe('#NUM!');
    expect((overflowErr as FinancialMathError).message).toMatch(/path \d+, period \d+/);
  });

  it('rejects PeriodWeights whose length differs from Periods with #VALUE! (F-2)', () => {
    const baseDriver = {
      Id: 'rev',
      Name: 'Revenue',
      Distribution: { Kind: 'normal' as const, Mean: 100, StdDev: 10 },
    };

    let shortErr: unknown;
    try {
      RunCorrelatedMonteCarlo({
        Paths: 10,
        Periods: 3,
        Drivers: [{ ...baseDriver, PeriodWeights: [0] }],
      });
    } catch (err) {
      shortErr = err;
    }
    expect(shortErr).toBeInstanceOf(FinancialMathError);
    expect((shortErr as FinancialMathError).Code).toBe('#VALUE!');

    let longErr: unknown;
    try {
      RunCorrelatedMonteCarlo({
        Paths: 10,
        Periods: 2,
        Drivers: [{ ...baseDriver, PeriodWeights: [1, 1, 1] }],
      });
    } catch (err) {
      longErr = err;
    }
    expect(longErr).toBeInstanceOf(FinancialMathError);
    expect((longErr as FinancialMathError).Code).toBe('#VALUE!');
  });

  it('rejects non-finite Tornado inputs and Evaluate outcomes (F-2)', () => {
    const validDrivers = [{ Id: 'a', Name: 'A', BaseValue: 10, LowValue: 5, HighValue: 15 }];

    expect(() =>
      RunTornadoSensitivity({
        Drivers: [{ Id: 'a', Name: 'A', BaseValue: Number.NaN, LowValue: 5, HighValue: 15 }],
        Evaluate: (v) => v[0],
      })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunTornadoSensitivity({
        Drivers: [{ Id: 'a', Name: 'A', BaseValue: 10, LowValue: Number.NEGATIVE_INFINITY, HighValue: 15 }],
        Evaluate: (v) => v[0],
      })
    ).toThrow(FinancialMathError);
    expect(() =>
      RunTornadoSensitivity({
        Drivers: [{ Id: 'a', Name: 'A', BaseValue: 10, LowValue: 5, HighValue: Number.POSITIVE_INFINITY }],
        Evaluate: (v) => v[0],
      })
    ).toThrow(FinancialMathError);

    // Base outcome NaN
    expect(() =>
      RunTornadoSensitivity({
        Drivers: validDrivers,
        Evaluate: () => Number.NaN,
      })
    ).toThrow(FinancialMathError);

    // Rank sample outcome NaN
    let rankErr: unknown;
    try {
      RunTornadoSensitivity({
        Drivers: validDrivers,
        Evaluate: (v) => (v[0] > 10 && v[0] < 14 ? Number.NaN : v[0]),
        RankSamples: 64,
        Seed: 42,
      });
    } catch (err) {
      rankErr = err;
    }
    expect(rankErr).toBeInstanceOf(FinancialMathError);
    expect((rankErr as FinancialMathError).Code).toBe('#NUM!');

    // Low/High swing outcome NaN
    let lowHighErr: unknown;
    try {
      RunTornadoSensitivity({
        Drivers: validDrivers,
        Evaluate: (v) => (v[0] === 5 ? Number.NaN : v[0]),
        RankSamples: 16,
        Seed: 42,
      });
    } catch (err) {
      lowHighErr = err;
    }
    expect(lowHighErr).toBeInstanceOf(FinancialMathError);
    expect((lowHighErr as FinancialMathError).Code).toBe('#NUM!');
  });
});
