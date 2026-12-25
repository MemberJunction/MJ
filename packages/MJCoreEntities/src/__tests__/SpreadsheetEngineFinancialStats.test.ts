import { describe, expect, it } from 'vitest';
import { SpreadsheetEngine } from '../custom/SpreadsheetEngine';

const GOLDEN_TOL = 1e-8;

function evalFormula(
  formula: string,
  cells: Record<string, string | number | boolean | null> = {}
): string | number | boolean | null {
  const engine = SpreadsheetEngine.Instance;
  const wb = engine.CreateEmptyWorkbook('FinStats Test', ['Sheet1'], 30, 10);
  const sheet = wb.Worksheets[0];
  for (const [addr, val] of Object.entries(cells)) {
    engine.SetCell(wb, sheet.SheetID, addr, { Value: val }, false);
  }
  engine.SetCell(wb, sheet.SheetID, 'Z1', { Formula: formula }, false);
  engine.EvaluateWorkbook(wb);
  return sheet.Cells['Z1']?.ComputedValue ?? null;
}

describe('SpreadsheetEngine — Financial & Statistical Functions', () => {
  it('evaluates all 17 Excel financial functions to <= 1e-8 precision', () => {
    const cfRange = { A1: -70000, A2: 12000, A3: 15000, A4: 18000, A5: 21000, A6: 26000 };

    expect(Math.abs((evalFormula('=NPV(0.1, -10000, 3000, 4200, 6800)') as number) - 1188.4434123352225)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=IRR(A1:A6)', cfRange) as number) - 0.08663094803653162)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );

    const xCells = {
      A1: -10000,
      A2: 2750,
      A3: 4250,
      A4: 3250,
      A5: 2750,
      B1: '2008-01-01',
      B2: '2008-03-01',
      B3: '2008-10-30',
      B4: '2009-02-15',
      B5: '2009-04-01',
    };
    expect(Math.abs((evalFormula('=XNPV(0.09, A1:A5, B1:B5)', xCells) as number) - 2086.647602031535)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=XIRR(A1:A5, B1:B5)', xCells) as number) - 0.37336253351883136)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );

    // Date serials via DATE() formula also work seamlessly
    const engine = SpreadsheetEngine.Instance;
    const wb = engine.CreateEmptyWorkbook('XirrDates', ['Sheet1'], 10, 5);
    const sheet = wb.Worksheets[0];
    [-10000, 2750, 4250, 3250, 2750].forEach((v, i) => engine.SetCell(wb, sheet.SheetID, `A${i + 1}`, { Value: v }, false));
    ['=DATE(2008,1,1)', '=DATE(2008,3,1)', '=DATE(2008,10,30)', '=DATE(2009,2,15)', '=DATE(2009,4,1)'].forEach((f, i) =>
      engine.SetCell(wb, sheet.SheetID, `B${i + 1}`, { Formula: f }, false)
    );
    engine.SetCell(wb, sheet.SheetID, 'C1', { Formula: '=XIRR(A1:A5, B1:B5)' }, false);
    engine.EvaluateWorkbook(wb);
    expect(Math.abs((sheet.Cells['C1']?.ComputedValue as number) - 0.37336253351883136)).toBeLessThanOrEqual(GOLDEN_TOL);

    const mirrCells = { A1: -120000, A2: 39000, A3: 30000, A4: 21000, A5: 37000, A6: 46000 };
    expect(Math.abs((evalFormula('=MIRR(A1:A6, 0.1, 0.12)', mirrCells) as number) - 0.1260941303659051)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );

    expect(Math.abs((evalFormula('=PMT(0.08/12, 10, 10000)') as number) - -1037.032089359155)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    const ipmt = evalFormula('=IPMT(0.08/12, 1, 10, 10000)') as number;
    const ppmt = evalFormula('=PPMT(0.08/12, 1, 10, 10000)') as number;
    const pmt = evalFormula('=PMT(0.08/12, 10, 10000)') as number;
    expect(Math.abs(ipmt + ppmt - pmt)).toBeLessThanOrEqual(GOLDEN_TOL);

    expect(Math.abs((evalFormula('=PV(0.08/12, 10, -1037.032089359155)') as number) - 10000)).toBeLessThanOrEqual(1e-6);
    expect(Math.abs((evalFormula('=FV(0.06/12, 10, -200, -500, 1)') as number) - 2581.403374060134)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=NPER(0.12/12, -100, -1000, 10000, 1)') as number) - 59.67386567429467)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=RATE(48, -200, 8000)*12') as number) - 0.09241767016049825)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );

    // Regression (F-1): extreme positive roots above 100 converge through SpreadsheetEngine.
    const short14Expected = Math.pow(1.2, 365 / 14) - 1;
    expect(
      Math.abs(
        (evalFormula('=XIRR(A1:A2, B1:B2)', {
          A1: -100,
          A2: 120,
          B1: '2025-01-01',
          B2: '2025-01-15',
        }) as number) - short14Expected
      )
    ).toBeLessThanOrEqual(GOLDEN_TOL);
    const short5Expected = Math.pow(1.1, 365 / 5) - 1;
    expect(
      Math.abs(
        (evalFormula('=XIRR(A1:A2, B1:B2)', {
          A1: -100,
          A2: 110,
          B1: '2025-01-01',
          B2: '2025-01-06',
        }) as number) - short5Expected
      )
    ).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=IRR(A1:A2)', { A1: -1, A2: 1000 }) as number) - 999)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=RATE(1, -1000, 1)') as number) - 999)).toBeLessThanOrEqual(GOLDEN_TOL);

    // Regression (F-1): severe-loss roots near -1 converge through SpreadsheetEngine.
    const loss5Expected = Math.pow(0.8, 365 / 5) - 1;
    expect(
      Math.abs(
        (evalFormula('=XIRR(A1:A2, B1:B2)', {
          A1: -100,
          A2: 80,
          B1: '2025-01-01',
          B2: '2025-01-06',
        }) as number) - loss5Expected
      )
    ).toBeLessThanOrEqual(GOLDEN_TOL);
    const loss14Expected = Math.pow(0.5, 365 / 14) - 1;
    expect(
      Math.abs(
        (evalFormula('=XIRR(A1:A2, B1:B2)', {
          A1: -100,
          A2: 50,
          B1: '2025-01-01',
          B2: '2025-01-15',
        }) as number) - loss14Expected
      )
    ).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(
      Math.abs((evalFormula('=IRR(A1:A2)', { A1: -10_000_000, A2: 1 }) as number) - -0.999_999_9)
    ).toBeLessThanOrEqual(GOLDEN_TOL);

    // Regression (Cycle 5 F-1): $1B-scale multi-root IRR/XIRR/RATE match unscaled results to <= 1e-8.
    const baseIrrBillion = evalFormula('=IRR(A1:A5)', { A1: -100, A2: 50, A3: 50, A4: 50, A5: -10 }) as number;
    const billionIrr = evalFormula('=IRR(A1:A5)', {
      A1: -1e9,
      A2: 5e8,
      A3: 5e8,
      A4: 5e8,
      A5: -1e8,
    }) as number;
    expect(billionIrr).toBeGreaterThan(0.2);
    expect(Math.abs(billionIrr - baseIrrBillion)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(
      Math.abs(
        (evalFormula('=IRR(A1:A3, 0.3)', { A1: -1e11, A2: 2.3e11, A3: -1.32e11 }) as number) - 0.2
      )
    ).toBeLessThanOrEqual(GOLDEN_TOL);
    const baseRate = evalFormula('=RATE(48, -200, 8000)') as number;
    expect(Math.abs((evalFormula('=RATE(48, -200000000, 8000000000)') as number) - baseRate)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=RATE(48, -0.0000002, 0.000008)') as number) - baseRate)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );

    // Regression (F-2): tiny non-zero rates in formulas do not cancel or throw #NUM!.
    expect(Math.abs((evalFormula('=PMT((0.1+0.2-0.3)/12, 12, 1000)') as number) - -1000 / 12)).toBeLessThanOrEqual(
      1e-10
    );
    expect(Math.abs((evalFormula('=PMT(1E-12, 10, 1000)') as number) - -100.000_000_000_55)).toBeLessThanOrEqual(1e-11);
    expect(Math.abs((evalFormula('=PV(1E-10, 120, -100)') as number) - 11_999.999_927_4)).toBeLessThanOrEqual(1e-7);
    expect(Math.abs((evalFormula('=FV(1E-10, 120, -100)') as number) - 12_000.000_071_4)).toBeLessThanOrEqual(1e-7);
    expect(Math.abs((evalFormula('=NPER(1E-12, -100, 1000)') as number) - 10.000_000_000_045)).toBeLessThanOrEqual(
      1e-10
    );

    expect(evalFormula('=SLN(30000, 7500, 10)')).toBe(2250);
    expect(Math.abs((evalFormula('=DB(1000000, 100000, 6, 1, 7)') as number) - 186083.33333333334)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(evalFormula('=DDB(2400, 300, 10, 1)')).toBe(480);
    expect(Math.abs((evalFormula('=EFFECT(0.0525, 4)') as number) - 0.05354266737075866)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=NOMINAL(0.05354266737075866, 4)') as number) - 0.0525)).toBeLessThanOrEqual(GOLDEN_TOL);
  });

  it('evaluates all 19 Excel statistical & distribution functions plus legacy aliases', () => {
    // Include text, boolean, and blank cells to prove range filtering matches AVERAGE/MEDIAN
    const sampleCells: Record<string, string | number | boolean | null> = {
      A1: 1345,
      A2: 1301,
      A3: 1368,
      A4: 1322,
      A5: 1310,
      A6: 1370,
      A7: 1318,
      A8: 1350,
      A9: 1303,
      A10: 1299,
      A11: 'ignored text',
      A12: true,
      A13: null,
    };

    expect(Math.abs((evalFormula('=STDEV.S(A1:A13)', sampleCells) as number) - 27.463915719843496)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=STDEV(A1:A13)', sampleCells) as number) - 27.463915719843496)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=STDEV.P(A1:A13)', sampleCells) as number) - 26.054558142482477)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=STDEVP(A1:A13)', sampleCells) as number) - 26.054558142482477)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=VAR.S(A1:A13)', sampleCells) as number) - 754.2666666666667)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=VAR(A1:A13)', sampleCells) as number) - 754.2666666666667)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=VAR.P(A1:A13)', sampleCells) as number) - 678.84)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=VARP(A1:A13)', sampleCells) as number) - 678.84)).toBeLessThanOrEqual(GOLDEN_TOL);

    const pCells = { A1: 1, A2: 2, A3: 3, A4: 4, A5: 5, A6: 6, A7: 7, A8: 8, A9: 9 };
    expect(evalFormula('=PERCENTILE.INC(A1:A4, 0.3)', pCells)).toBeCloseTo(1.9, 10);
    expect(evalFormula('=PERCENTILE(A1:A4, 0.3)', pCells)).toBeCloseTo(1.9, 10);
    expect(evalFormula('=PERCENTILE.EXC(A1:A9, 0.25)', pCells)).toBeCloseTo(2.5, 10);
    expect(evalFormula('=QUARTILE.INC(A1:A9, 1)', pCells)).toBeCloseTo(3, 10);
    expect(evalFormula('=QUARTILE(A1:A9, 1)', pCells)).toBeCloseTo(3, 10);

    const regCells = { A1: 3, A2: 2, A3: 4, A4: 5, A5: 6, B1: 9, B2: 7, B3: 12, B4: 15, B5: 17 };
    expect(Math.abs((evalFormula('=CORREL(A1:A5, B1:B5)', regCells) as number) - 0.9970544855015815)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=COVARIANCE.P(A1:A5, B1:B5)', regCells) as number) - 5.2)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=SLOPE(B1:B5, A1:A5)', regCells) as number) - 2.6)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=INTERCEPT(B1:B5, A1:A5)', regCells) as number) - 1.6)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=FORECAST.LINEAR(10, B1:B5, A1:A5)', regCells) as number) - 27.6)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=FORECAST(10, B1:B5, A1:A5)', regCells) as number) - 27.6)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );

    expect(Math.abs((evalFormula('=NORM.DIST(42, 40, 1.5, TRUE)') as number) - 0.9087887802741321)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=NORMDIST(42, 40, 1.5, FALSE)') as number) - 0.10934004978399577)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=NORM.INV(0.9087887802741321, 40, 1.5)') as number) - 42)).toBeLessThanOrEqual(1e-8);
    expect(Math.abs((evalFormula('=NORMINV(0.9087887802741321, 40, 1.5)') as number) - 42)).toBeLessThanOrEqual(1e-8);
    expect(Math.abs((evalFormula('=NORM.S.DIST(1.959963984540054, TRUE)') as number) - 0.975)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=NORMSDIST(1.959963984540054)') as number) - 0.975)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=NORM.S.INV(0.975)') as number) - 1.959963984540054)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=NORMSINV(0.975)') as number) - 1.959963984540054)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=LOGNORM.DIST(4, 3.5, 1.2, TRUE)') as number) - 0.039083555706800495)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=LOGNORMDIST(4, 3.5, 1.2)') as number) - 0.039083555706800495)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=LOGNORM.INV(0.039083555706800495, 3.5, 1.2)') as number) - 4)).toBeLessThanOrEqual(
      1e-7
    );
    expect(Math.abs((evalFormula('=CONFIDENCE.NORM(0.05, 2.5, 50)') as number) - 0.6929519121748387)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
  });

  it('propagates Excel error codes cleanly and never leaks NaN or exceptions', () => {
    expect(evalFormula('=IRR(A1:A3)', { A1: 100, A2: 200, A3: 300 })).toBe('#NUM!');
    expect(evalFormula('=NPV(-1, 100, 200)')).toBe('#DIV/0!');
    expect(evalFormula('=NORM.S.INV(0)')).toBe('#NUM!');
    expect(evalFormula('=NORM.S.INV(1)')).toBe('#NUM!');
    expect(evalFormula('=STDEV.S(10)')).toBe('#DIV/0!');
    expect(evalFormula('=CORREL(A1:A3, B1:B2)', { A1: 1, A2: 2, A3: 3, B1: 1, B2: 2 })).toBe('#N/A');
    expect(evalFormula('=IFERROR(IRR(A1:A3), -999)', { A1: 100, A2: 200, A3: 300 })).toBe(-999);
    expect(evalFormula('=STDEV.S(A1:A2)', { A1: 1, A2: '#DIV/0!' })).toBe('#DIV/0!');
    // Regression (F-13): XNPV and XIRR return #NUM! when any date precedes the first date.
    expect(evalFormula('=XNPV(0.1, A1:A2, B1:B2)', { A1: -100, A2: 200, B1: '2025-06-01', B2: '2025-01-01' })).toBe('#NUM!');
    expect(evalFormula('=XIRR(A1:A2, B1:B2)', { A1: -100, A2: 200, B1: '2025-06-01', B2: '2025-01-01' })).toBe('#NUM!');
    // Regression (F-6): impossible ISO calendar dates return #VALUE!.
    expect(evalFormula('=XNPV(0.1, A1:A2, B1:B2)', { A1: -100, A2: 200, B1: '2024-02-31', B2: '2024-03-31' })).toBe(
      '#VALUE!'
    );
    expect(evalFormula('=XIRR(A1:A2, B1:B2)', { A1: -100, A2: 200, B1: '2024-02-31', B2: '2024-03-31' })).toBe('#VALUE!');

    // Regression (Cycle 5 F-2): constant 0.1 and 0.7 arrays return #DIV/0! in SLOPE, INTERCEPT, FORECAST.LINEAR, CORREL.
    for (const c of [0.1, 0.7]) {
      const cells = { A1: 1, A2: 2, A3: 4, B1: c, B2: c, B3: c };
      expect(evalFormula('=SLOPE(A1:A3, B1:B3)', cells)).toBe('#DIV/0!');
      expect(evalFormula('=INTERCEPT(A1:A3, B1:B3)', cells)).toBe('#DIV/0!');
      expect(evalFormula('=FORECAST.LINEAR(5, A1:A3, B1:B3)', cells)).toBe('#DIV/0!');
      expect(evalFormula('=FORECAST(5, A1:A3, B1:B3)', cells)).toBe('#DIV/0!');
      expect(evalFormula('=CORREL(A1:A3, B1:B3)', cells)).toBe('#DIV/0!');
      expect(evalFormula('=CORREL(B1:B3, A1:A3)', cells)).toBe('#DIV/0!');
      expect(evalFormula('=CORREL(B1:B3, B1:B3)', cells)).toBe('#DIV/0!');
    }

    // Regression (Cycle 6 F-1): same-day offsetting XIRR flows and RATE(12,100,-100,0,1) return #NUM! (catchable by IFERROR).
    expect(
      evalFormula('=XIRR(A1:A4, B1:B4)', {
        A1: -100,
        A2: 100,
        A3: 50,
        A4: 60,
        B1: '2024-01-01',
        B2: '2024-01-01',
        B3: '2025-01-01',
        B4: '2026-01-01',
      })
    ).toBe('#NUM!');
    expect(
      evalFormula('=IFERROR(XIRR(A1:A4, B1:B4), -999)', {
        A1: -100,
        A2: 100,
        A3: 50,
        A4: 60,
        B1: '2024-01-01',
        B2: '2024-01-01',
        B3: '2025-01-01',
        B4: '2026-01-01',
      })
    ).toBe(-999);
    expect(
      evalFormula('=XIRR(A1:A5, B1:B5)', {
        A1: -1_000_000,
        A2: 700_000,
        A3: 300_000,
        A4: 50_000,
        A5: 60_000,
        B1: '2024-01-01',
        B2: '2024-01-01',
        B3: '2024-01-01',
        B4: '2025-01-01',
        B5: '2026-01-01',
      })
    ).toBe('#NUM!');
    expect(
      evalFormula('=XIRR(A1:A2, B1:B2)', {
        A1: -100,
        A2: 100,
        B1: '2024-01-01',
        B2: '2024-01-01',
      })
    ).toBe('#NUM!');
    expect(evalFormula('=RATE(12, 100, -100, 0, 1)')).toBe('#NUM!');
    expect(evalFormula('=IFERROR(RATE(12, 100, -100, 0, 1), -999)')).toBe(-999);
    expect(
      Math.abs(
        (evalFormula('=XIRR(A1:A4, B1:B4)', {
          A1: -1e8,
          A2: 1e8,
          A3: -1000,
          A4: 1200,
          B1: '2024-01-01',
          B2: '2024-01-01',
          B3: '2025-01-01',
          B4: '2026-01-01',
        }) as number) - 0.2
      )
    ).toBeLessThanOrEqual(GOLDEN_TOL);
  });

  it('terminates and handles Cycle 7 F-1 underflow and F-2 noise-root RATE/IRR regressions', () => {
    // F-1: RATE with pmt=0, fv=0 and nper >= 21 must return #NUM! instead of hanging.
    expect(evalFormula('=RATE(21, 0, -100)')).toBe('#NUM!');
    expect(evalFormula('=IFERROR(RATE(60, 0, -100), -999)')).toBe(-999);
    expect(evalFormula('=RATE(360, 0, -100)')).toBe('#NUM!');

    // F-1: IRR with 30 trailing zeros must terminate (both #NUM! and valid root with guess = -1).
    const engine = SpreadsheetEngine.Instance;
    const wb = engine.CreateEmptyWorkbook('ZeroPadIrr', ['Sheet1'], 40, 5);
    const sheet = wb.Worksheets[0];
    const noRootFlows = [100, -150, 100, ...Array<number>(30).fill(0)];
    noRootFlows.forEach((v, i) => engine.SetCell(wb, sheet.SheetID, `A${i + 1}`, { Value: v }, false));
    const validFlows = [-100, 60, 60, ...Array<number>(30).fill(0)];
    validFlows.forEach((v, i) => engine.SetCell(wb, sheet.SheetID, `B${i + 1}`, { Value: v }, false));
    engine.SetCell(wb, sheet.SheetID, 'C1', { Formula: '=IRR(A1:A33)' }, false);
    engine.SetCell(wb, sheet.SheetID, 'C2', { Formula: '=IRR(B1:B33, -1)' }, false);
    engine.EvaluateWorkbook(wb);
    expect(sheet.Cells['C1']?.ComputedValue).toBe('#NUM!');
    expect(Math.abs((sheet.Cells['C2']?.ComputedValue as number) - 0.13066238629)).toBeLessThanOrEqual(GOLDEN_TOL);

    // F-2: RATE(n, 100, -100, 0, 1) must return #NUM! for every integer n=1..480 and fractional n.
    expect(evalFormula('=RATE(1, 100, -100, 0, 1)')).toBe('#NUM!');
    expect(evalFormula('=RATE(3, 100, -100, 0, 1)')).toBe('#NUM!');
    expect(evalFormula('=IFERROR(RATE(6, 100, -100, 0, 1), -999)')).toBe(-999);
    const sweepWb = engine.CreateEmptyWorkbook('RateNoiseSweep', ['Sheet1'], 500, 5);
    const sweepSheet = sweepWb.Worksheets[0];
    for (let n = 1; n <= 480; n++) {
      engine.SetCell(sweepWb, sweepSheet.SheetID, `A${n}`, { Formula: `=RATE(${n}, 100, -100, 0, 1)` }, false);
    }
    const fracNs = [1.25, 2.25, 3.5];
    fracNs.forEach((n, idx) => {
      engine.SetCell(sweepWb, sweepSheet.SheetID, `B${idx + 1}`, { Formula: `=RATE(${n}, 100, -100, 0, 1)` }, false);
    });
    engine.EvaluateWorkbook(sweepWb);
    for (let n = 1; n <= 480; n++) {
      expect(sweepSheet.Cells[`A${n}`]?.ComputedValue, `RATE(${n}, 100, -100, 0, 1)`).toBe('#NUM!');
    }
    fracNs.forEach((n, idx) => {
      expect(sweepSheet.Cells[`B${idx + 1}`]?.ComputedValue, `RATE(${n}, 100, -100, 0, 1)`).toBe('#NUM!');
    });
  }, 10_000);

  it('treats explicit empty arguments as 0 in TVM formulas (F-3)', () => {
    expect(Math.abs((evalFormula('=FV(0.05,10,,-1000)') as number) - 1628.894626777442)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=PV(0.05,10,,1000)') as number) - -613.9132535407591)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=PMT(0.05,10,,1000)') as number) - -79.50457496545661)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=RATE(10,,-1000,2000)') as number) - 0.07177346253629313)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=NPER(0.05,,-1000,2000)') as number) - 14.206699082890461)).toBeLessThanOrEqual(GOLDEN_TOL);
  });

  it('treats explicit trailing-comma empty optional args as FALSE/0 while preserving omitted defaults (F-17)', () => {
    // Trailing comma boolean arg -> FALSE (PDF), not omitted default TRUE (CDF)
    expect(Math.abs((evalFormula('=NORM.DIST(42,40,1.5,)') as number) - 0.10934004978399577)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=NORM.S.DIST(1,)') as number) - 0.24197072451914337)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(evalFormula('=LOGNORM.DIST(4,3.5,1.2,)')).toBeCloseTo(
      evalFormula('=LOGNORM.DIST(4,3.5,1.2,FALSE)') as number,
      10
    );

    // Omitted trailing args on legacy aliases remain cumulative (TRUE)
    expect(Math.abs((evalFormula('=NORMSDIST(1)') as number) - 0.8413447460685429)).toBeLessThanOrEqual(GOLDEN_TOL);
    expect(Math.abs((evalFormula('=LOGNORMDIST(4,3.5,1.2)') as number) - 0.039083555706800495)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );

    // Trailing comma numeric optional arg -> 0 (matches Excel #NUM! for DB month=0 and DDB factor=0)
    expect(evalFormula('=DB(10000,1000,5,1)')).toBe(3690);
    expect(evalFormula('=DB(10000,1000,5,1,)')).toBe('#NUM!');
    expect(evalFormula('=DDB(2400,300,10,1)')).toBe(480);
    expect(evalFormula('=DDB(2400,300,10,1,)')).toBe('#NUM!');

    // Trailing comma guess -> 0 still converges for IRR / XIRR / RATE
    const cfRange = { A1: -70000, A2: 12000, A3: 15000, A4: 18000, A5: 21000, A6: 26000 };
    expect(Math.abs((evalFormula('=IRR(A1:A6,)', cfRange) as number) - 0.08663094803653162)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    const xCells = {
      A1: -10000,
      A2: 2750,
      A3: 4250,
      A4: 3250,
      A5: 2750,
      B1: '2008-01-01',
      B2: '2008-03-01',
      B3: '2008-10-30',
      B4: '2009-02-15',
      B5: '2009-04-01',
    };
    expect(Math.abs((evalFormula('=XIRR(A1:A5, B1:B5,)', xCells) as number) - 0.37336253351883136)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
    expect(Math.abs((evalFormula('=RATE(48, -200, 8000,,,)') as number) * 12 - 0.09241767016049825)).toBeLessThanOrEqual(
      GOLDEN_TOL
    );
  });

  it('prefixes modern statistical functions with _xlfn. on .xlsx export and strips on re-import (F-7)', () => {
    const engine = SpreadsheetEngine.Instance;
    const wb = engine.CreateEmptyWorkbook('OoxmlFinStats', ['Sheet1'], 10, 5);
    const sheet = wb.Worksheets[0];
    [1, 2, 3, 4].forEach((v, i) => engine.SetCell(wb, sheet.SheetID, `A${i + 1}`, { Value: v }, false));
    engine.SetCell(wb, sheet.SheetID, 'B1', { Formula: '=STDEV.S(A1:A4)' }, false);
    engine.SetCell(wb, sheet.SheetID, 'B2', { Formula: '=NORM.S.INV(0.975)' }, false);
    engine.SetCell(wb, sheet.SheetID, 'B3', { Formula: '=PERCENTILE.INC(A1:A4, 0.5)' }, false);
    engine.SetCell(wb, sheet.SheetID, 'B4', { Formula: '=FORECAST.LINEAR(5, A1:A4, A1:A4)' }, false);
    engine.EvaluateWorkbook(wb);

    const exported = engine.ExportToXlsxBytes(wb, false);
    const files = engine.ExtractZipArchive(exported);
    const sheetXml = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml')!);
    expect(sheetXml).toContain('<f>_xlfn.STDEV.S(A1:A4)</f>');
    expect(sheetXml).toContain('<f>_xlfn.NORM.S.INV(0.975)</f>');
    expect(sheetXml).toContain('<f>_xlfn.PERCENTILE.INC(A1:A4, 0.5)</f>');
    expect(sheetXml).toContain('<f>_xlfn.FORECAST.LINEAR(5, A1:A4, A1:A4)</f>');

    const reimported = engine.ImportFromXlsxBytes(exported);
    expect(reimported.Worksheets[0].Cells['B1']?.Formula).toBe('=STDEV.S(A1:A4)');
    expect(reimported.Worksheets[0].Cells['B2']?.Formula).toBe('=NORM.S.INV(0.975)');
  });

  it('converges on deep-loss IRR over a 361-row range with trailing zeros (Cycle 10 F-4)', () => {
    const engine = SpreadsheetEngine.Instance;
    const wb = engine.CreateEmptyWorkbook('IrrTrailingZeros', ['Sheet1'], 370, 5);
    const sheet = wb.Worksheets[0];
    engine.SetCell(wb, sheet.SheetID, 'A1', { Value: -100000 }, false);
    engine.SetCell(wb, sheet.SheetID, 'A2', { Value: 5000 }, false);
    for (let r = 3; r <= 361; r++) {
      engine.SetCell(wb, sheet.SheetID, `A${r}`, { Value: 0 }, false);
    }
    engine.SetCell(wb, sheet.SheetID, 'B1', { Formula: '=IRR(A1:A361)' }, false);
    engine.EvaluateWorkbook(wb);
    expect(Math.abs((sheet.Cells['B1']?.ComputedValue as number) - -0.95)).toBeLessThanOrEqual(GOLDEN_TOL);

    engine.SetCell(wb, sheet.SheetID, 'A2', { Value: 12000 }, false);
    engine.EvaluateWorkbook(wb);
    expect(Math.abs((sheet.Cells['B1']?.ComputedValue as number) - -0.88)).toBeLessThanOrEqual(GOLDEN_TOL);
  });
});
