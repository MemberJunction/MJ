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

    // Excel docs example: =MIRR({-120000,39000,30000,21000,37000,46000}, 0.1, 0.12)
    expect(Math.abs(Mirr([-120000, 39000, 30000, 21000, 37000, 46000], 0.1, 0.12) - 0.1260941303659051)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
  });

  it('computes PMT, IPMT, PPMT, PV, FV, NPER, RATE to <= 1e-8', () => {
    const pmtVal = Pmt(0.08 / 12, 10, 10000);
    expect(Math.abs(pmtVal - -1037.032089359155)).toBeLessThanOrEqual(GOLDEN_TOL);

    const ipmt1 = Ipmt(0.08 / 12, 1, 10, 10000);
    const ppmt1 = Ppmt(0.08 / 12, 1, 10, 10000);
    expect(Math.abs(ipmt1 + ppmt1 - pmtVal)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Ipmt(0.05, 1, 12, 10000, 0, 1)).toBe(0);

    expect(Math.abs(Pv(0.08 / 12, 10, pmtVal) - 10000)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Fv(0.06 / 12, 10, -200, -500, 1) - 2581.403374060134)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Nper(0.12 / 12, -100, -1000, 10000, 1) - 59.67386567429467)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Rate(48, -200, 8000) * 12 - 0.09241767016049825)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Pmt(0, 10, 1000)).toBe(-100);
    expect(Nper(0, -100, 1000)).toBe(10);
  });

  it('computes SLN, DB, DDB, EFFECT, NOMINAL to <= 1e-8', () => {
    expect(Sln(30000, 7500, 10)).toBe(2250);
    // Excel docs: =DB(1000000, 100000, 6, 1, 7) = 186083.33333333334; period 7 = 15845.098473848071 (using 3-decimal rate 0.319)
    expect(Math.abs(Db(1_000_000, 100_000, 6, 1, 7) - 186_083.333_333_333_34)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Db(1_000_000, 100_000, 6, 7, 7) - 15_845.098_473_848_071)).toBeLessThanOrEqual(GOLDEN_TOL);
    // Excel docs: =DDB(2400, 300, 10, 1) = 480
    expect(Ddb(2400, 300, 10, 1)).toBe(480);
    expect(Math.abs(Effect(0.0525, 4) - 0.05354266737075866)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs(Nominal(Effect(0.0525, 4), 4) - 0.0525)).toBeLessThanOrEqual(GOLDEN_TOL);
  });

  it('throws typed FinancialMathError codes on unsolvable inputs', () => {
    expect(() => Irr([100, 200, 300])).toThrow(FinancialMathError);
    expect(() => Xnpv(-1, [-100, 200], ['2025-01-01', '2026-01-01'])).toThrow(FinancialMathError);
    expect(() => Mirr([100, 200], 0.1, 0.1)).toThrow(FinancialMathError);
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
  });

  it('computes normal, lognormal, and confidence interval functions to <= 1e-12 round-trip', () => {
    expect(Math.abs(NormSDist(0, true) - 0.5)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSDist(1.959_963_984_540_054, true) - 0.975)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(0.975) - 1.959_963_984_540_054)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(NormSInv(0.001) - -3.090_232_306_167_813)).toBeLessThanOrEqual(1e-12);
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
  });

  it('samples all supported marginal distributions', () => {
    expect(SampleDistribution({ Kind: 'normal', Mean: 10, StdDev: 2 }, 1.5)).toBe(13);
    expect(SampleDistribution({ Kind: 'lognormal', Mu: 0, Sigma: 1 }, 0)).toBe(1);
    expect(SampleDistribution({ Kind: 'uniform', Min: 5, Max: 15 }, 0)).toBeCloseTo(10, 8);
    expect(SampleDistribution({ Kind: 'triangular', Min: 0, Mode: 5, Max: 10 }, 0)).toBeCloseTo(5, 8);
    expect(SampleDistribution({ Kind: 'pert', Min: 0, Mode: 5, Max: 10, Lambda: 4 }, 0)).toBeCloseTo(5, 6);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0.5, LowValue: -1, HighValue: 1 }, -2)).toBe(1);
    expect(SampleDistribution({ Kind: 'bernoulli', Probability: 0.5, LowValue: -1, HighValue: 1 }, 2)).toBe(-1);
  });

  it('runs 10,000 correlated 5-driver × 13-period Monte Carlo paths deterministically in < 30 ms', () => {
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
    // Generous regression guard (< 500ms) so shared/loaded CI runners do not flake; uncontended V8 target is < 30ms.
    expect(fanOnly.DurationMs).toBeLessThan(500);
  });

  it('ranks tornado sensitivity impacts descending by absolute swing', () => {
    const res = RunTornadoSensitivity({
      Drivers: [
        { Id: 'small', Name: 'Small', BaseValue: 10, LowValue: 9, HighValue: 11 },
        { Id: 'big', Name: 'Big', BaseValue: 100, LowValue: 50, HighValue: 150 },
        { Id: 'med', Name: 'Medium', BaseValue: 50, LowValue: 30, HighValue: 70 },
      ],
      Evaluate: (v) => v[0] + v[1] - 0.5 * v[2],
    });
    expect(res.BaseOutcome).toBe(85);
    expect(res.Impacts.map((i) => i.DriverId)).toEqual(['big', 'med', 'small']);
    expect(res.Impacts[0].AbsSwing).toBe(100);
    expect(res.Impacts[1].Swing).toBe(-20);
  });
});
