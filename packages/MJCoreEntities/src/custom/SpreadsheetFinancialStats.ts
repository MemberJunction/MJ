import {
    ConfidenceNorm,
    Correl,
    CovarianceP,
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
    Pv,
    QuartileInc,
    Rate,
    Sln,
    Slope,
    StdevP,
    StdevS,
    VarP,
    VarS,
    Xirr,
    Xnpv
} from '@memberjunction/financial-math';

/** Scalar value shape compatible with `SpreadsheetEngine` cells. */
type CellScalar = string | number | boolean | null;

/** Callback surface provided by `SpreadsheetEngine` to evaluate arguments cleanly without duplicating AST code. */
export interface FinancialStatsEvalContext {
    ArgCount: number;
    IsArgProvided: (index: number) => boolean;
    EvalScalar: (index: number) => CellScalar;
    ToNumberOrError: (value: CellScalar) => number | string;
    ToBooleanOrError: (value: CellScalar) => boolean | string;
    ToDateOrError: (value: CellScalar) => Date | string;
    CollectRangeNumbers: (startIndex: number, endIndex?: number, coerceDirectScalars?: boolean) => number[] | string;
    ResolveFlatValues: (index: number) => CellScalar[];
    IsErrorOrSentinel: (value: CellScalar) => boolean;
}

const FINANCIAL_STATS_ALIASES: Readonly<Record<string, string>> = {
    STDEV: 'STDEV.S',
    STDEVP: 'STDEV.P',
    VAR: 'VAR.S',
    VARP: 'VAR.P',
    PERCENTILE: 'PERCENTILE.INC',
    QUARTILE: 'QUARTILE.INC',
    NORMDIST: 'NORM.DIST',
    NORMINV: 'NORM.INV',
    NORMSDIST: 'NORM.S.DIST',
    NORMSINV: 'NORM.S.INV',
    LOGNORMDIST: 'LOGNORM.DIST',
    FORECAST: 'FORECAST.LINEAR'
};

const SUPPORTED_FINANCIAL_STATS_FUNCTIONS: ReadonlySet<string> = new Set([
    // Financial (17)
    'NPV',
    'XNPV',
    'IRR',
    'XIRR',
    'MIRR',
    'PMT',
    'IPMT',
    'PPMT',
    'PV',
    'FV',
    'NPER',
    'RATE',
    'SLN',
    'DB',
    'DDB',
    'EFFECT',
    'NOMINAL',
    // Statistical & Distribution (19)
    'STDEV.S',
    'STDEV.P',
    'VAR.S',
    'VAR.P',
    'PERCENTILE.INC',
    'PERCENTILE.EXC',
    'QUARTILE.INC',
    'CORREL',
    'COVARIANCE.P',
    'NORM.DIST',
    'NORM.INV',
    'NORM.S.DIST',
    'NORM.S.INV',
    'LOGNORM.DIST',
    'LOGNORM.INV',
    'CONFIDENCE.NORM',
    'SLOPE',
    'INTERCEPT',
    'FORECAST.LINEAR'
]);

/**
 * Returns `true` if `fnName` (uppercase, prefix-stripped) is handled by this module.
 */
export function IsFinancialOrStatsFunction(fnName: string): boolean {
    const canonical = FINANCIAL_STATS_ALIASES[fnName] ?? fnName;
    return SUPPORTED_FINANCIAL_STATS_FUNCTIONS.has(canonical);
}

function runMath(fn: () => number): CellScalar {
    try {
        const result = fn();
        if (!Number.isFinite(result)) return '#NUM!';
        return result === 0 ? 0 : result;
    } catch (err) {
        if (err instanceof FinancialMathError) {
            return err.Code;
        }
        return '#NUM!';
    }
}

function readRequiredNumber(ctx: FinancialStatsEvalContext, idx: number): number | string {
    if (idx >= ctx.ArgCount) return '#VALUE!';
    if (!ctx.IsArgProvided(idx)) return 0;
    return ctx.ToNumberOrError(ctx.EvalScalar(idx));
}

function readOptionalNumber(ctx: FinancialStatsEvalContext, idx: number, fallback: number): number | string {
    if (idx >= ctx.ArgCount) return fallback;
    if (!ctx.IsArgProvided(idx)) return 0;
    return ctx.ToNumberOrError(ctx.EvalScalar(idx));
}

function readOptionalBoolean(ctx: FinancialStatsEvalContext, idx: number, fallback: boolean): boolean | string {
    if (idx >= ctx.ArgCount) return fallback;
    if (!ctx.IsArgProvided(idx)) return false;
    return ctx.ToBooleanOrError(ctx.EvalScalar(idx));
}

function collectPairedNumericArrays(
    ctx: FinancialStatsEvalContext,
    firstIdx: number,
    secondIdx: number
): { First: number[]; Second: number[] } | string {
    const aVals = ctx.ResolveFlatValues(firstIdx);
    const bVals = ctx.ResolveFlatValues(secondIdx);
    if (aVals.length !== bVals.length) return '#N/A';

    const first: number[] = [];
    const second: number[] = [];
    for (let i = 0; i < aVals.length; i++) {
        const av = aVals[i];
        const bv = bVals[i];
        if (ctx.IsErrorOrSentinel(av)) return av as string;
        if (ctx.IsErrorOrSentinel(bv)) return bv as string;
        if (typeof av === 'number' && Number.isFinite(av) && typeof bv === 'number' && Number.isFinite(bv)) {
            first.push(av);
            second.push(bv);
        }
    }
    return { First: first, Second: second };
}

function collectCashFlowsAndDates(
    ctx: FinancialStatsEvalContext,
    valuesIdx: number,
    datesIdx: number
): { Values: number[]; Dates: Date[] } | string {
    const rawVals = ctx.ResolveFlatValues(valuesIdx);
    const rawDates = ctx.ResolveFlatValues(datesIdx);
    if (rawVals.length === 0 || rawVals.length !== rawDates.length) return '#NUM!';

    const values: number[] = [];
    const dates: Date[] = [];
    for (let i = 0; i < rawVals.length; i++) {
        const v = rawVals[i];
        const d = rawDates[i];
        if (ctx.IsErrorOrSentinel(v)) return v as string;
        if (ctx.IsErrorOrSentinel(d)) return d as string;
        const num = ctx.ToNumberOrError(v);
        if (typeof num === 'string') return num;
        const dt = ctx.ToDateOrError(d);
        if (typeof dt === 'string') return dt;
        values.push(num);
        dates.push(dt);
    }
    return { Values: values, Dates: dates };
}

function evalFinancialFunction(fn: string, ctx: FinancialStatsEvalContext): CellScalar | undefined {
    switch (fn) {
        case 'NPV': {
            if (ctx.ArgCount < 2) return '#VALUE!';
            const rate = readRequiredNumber(ctx, 0);
            if (typeof rate === 'string') return rate;
            const cfs = ctx.CollectRangeNumbers(1, ctx.ArgCount, true);
            if (typeof cfs === 'string') return cfs;
            return runMath(() => Npv(rate, cfs));
        }
        case 'XNPV': {
            if (ctx.ArgCount < 3) return '#VALUE!';
            const rate = readRequiredNumber(ctx, 0);
            if (typeof rate === 'string') return rate;
            const pair = collectCashFlowsAndDates(ctx, 1, 2);
            if (typeof pair === 'string') return pair;
            return runMath(() => Xnpv(rate, pair.Values, pair.Dates));
        }
        case 'IRR': {
            if (ctx.ArgCount < 1) return '#VALUE!';
            const cfs = ctx.CollectRangeNumbers(0, 1, false);
            if (typeof cfs === 'string') return cfs;
            const guess = readOptionalNumber(ctx, 1, 0.1);
            if (typeof guess === 'string') return guess;
            return runMath(() => Irr(cfs, guess));
        }
        case 'XIRR': {
            if (ctx.ArgCount < 2) return '#VALUE!';
            const pair = collectCashFlowsAndDates(ctx, 0, 1);
            if (typeof pair === 'string') return pair;
            const guess = readOptionalNumber(ctx, 2, 0.1);
            if (typeof guess === 'string') return guess;
            return runMath(() => Xirr(pair.Values, pair.Dates, guess));
        }
        case 'MIRR': {
            if (ctx.ArgCount < 3) return '#VALUE!';
            const cfs = ctx.CollectRangeNumbers(0, 1, false);
            if (typeof cfs === 'string') return cfs;
            const finRate = readRequiredNumber(ctx, 1);
            if (typeof finRate === 'string') return finRate;
            const reRate = readRequiredNumber(ctx, 2);
            if (typeof reRate === 'string') return reRate;
            return runMath(() => Mirr(cfs, finRate, reRate));
        }
        case 'PMT':
        case 'PV':
        case 'FV':
        case 'NPER': {
            const a0 = readRequiredNumber(ctx, 0);
            const a1 = readRequiredNumber(ctx, 1);
            const a2 = readRequiredNumber(ctx, 2);
            if (typeof a0 === 'string') return a0;
            if (typeof a1 === 'string') return a1;
            if (typeof a2 === 'string') return a2;
            const a3 = readOptionalNumber(ctx, 3, 0);
            const a4 = readOptionalNumber(ctx, 4, 0);
            if (typeof a3 === 'string') return a3;
            if (typeof a4 === 'string') return a4;
            if (fn === 'PMT') return runMath(() => Pmt(a0, a1, a2, a3, a4));
            if (fn === 'PV') return runMath(() => Pv(a0, a1, a2, a3, a4));
            if (fn === 'FV') return runMath(() => Fv(a0, a1, a2, a3, a4));
            return runMath(() => Nper(a0, a1, a2, a3, a4));
        }
        case 'IPMT':
        case 'PPMT': {
            const rate = readRequiredNumber(ctx, 0);
            const per = readRequiredNumber(ctx, 1);
            const nper = readRequiredNumber(ctx, 2);
            const pv = readRequiredNumber(ctx, 3);
            if (typeof rate === 'string') return rate;
            if (typeof per === 'string') return per;
            if (typeof nper === 'string') return nper;
            if (typeof pv === 'string') return pv;
            const fv = readOptionalNumber(ctx, 4, 0);
            const type = readOptionalNumber(ctx, 5, 0);
            if (typeof fv === 'string') return fv;
            if (typeof type === 'string') return type;
            return fn === 'IPMT'
                ? runMath(() => Ipmt(rate, per, nper, pv, fv, type))
                : runMath(() => Ppmt(rate, per, nper, pv, fv, type));
        }
        case 'RATE': {
            const nper = readRequiredNumber(ctx, 0);
            const pmtVal = readRequiredNumber(ctx, 1);
            const pv = readRequiredNumber(ctx, 2);
            if (typeof nper === 'string') return nper;
            if (typeof pmtVal === 'string') return pmtVal;
            if (typeof pv === 'string') return pv;
            const fv = readOptionalNumber(ctx, 3, 0);
            const type = readOptionalNumber(ctx, 4, 0);
            const guess = readOptionalNumber(ctx, 5, 0.1);
            if (typeof fv === 'string') return fv;
            if (typeof type === 'string') return type;
            if (typeof guess === 'string') return guess;
            return runMath(() => Rate(nper, pmtVal, pv, fv, type, guess));
        }
        case 'SLN': {
            const cost = readRequiredNumber(ctx, 0);
            const salvage = readRequiredNumber(ctx, 1);
            const life = readRequiredNumber(ctx, 2);
            if (typeof cost === 'string') return cost;
            if (typeof salvage === 'string') return salvage;
            if (typeof life === 'string') return life;
            return runMath(() => Sln(cost, salvage, life));
        }
        case 'DB':
        case 'DDB': {
            const cost = readRequiredNumber(ctx, 0);
            const salvage = readRequiredNumber(ctx, 1);
            const life = readRequiredNumber(ctx, 2);
            const period = readRequiredNumber(ctx, 3);
            if (typeof cost === 'string') return cost;
            if (typeof salvage === 'string') return salvage;
            if (typeof life === 'string') return life;
            if (typeof period === 'string') return period;
            if (fn === 'DB') {
                const month = readOptionalNumber(ctx, 4, 12);
                if (typeof month === 'string') return month;
                return runMath(() => Db(cost, salvage, life, period, month));
            }
            const factor = readOptionalNumber(ctx, 4, 2);
            if (typeof factor === 'string') return factor;
            return runMath(() => Ddb(cost, salvage, life, period, factor));
        }
        case 'EFFECT':
        case 'NOMINAL': {
            const rate = readRequiredNumber(ctx, 0);
            const npery = readRequiredNumber(ctx, 1);
            if (typeof rate === 'string') return rate;
            if (typeof npery === 'string') return npery;
            return fn === 'EFFECT' ? runMath(() => Effect(rate, npery)) : runMath(() => Nominal(rate, npery));
        }
        default:
            return undefined;
    }
}

function evalStatisticalFunction(fn: string, ctx: FinancialStatsEvalContext): CellScalar | undefined {
    switch (fn) {
        case 'STDEV.S':
        case 'STDEV.P':
        case 'VAR.S':
        case 'VAR.P': {
            const nums = ctx.CollectRangeNumbers(0, ctx.ArgCount, true);
            if (typeof nums === 'string') return nums;
            if (fn === 'STDEV.S') return runMath(() => StdevS(nums));
            if (fn === 'STDEV.P') return runMath(() => StdevP(nums));
            if (fn === 'VAR.S') return runMath(() => VarS(nums));
            return runMath(() => VarP(nums));
        }
        case 'PERCENTILE.INC':
        case 'PERCENTILE.EXC':
        case 'QUARTILE.INC': {
            if (ctx.ArgCount < 2) return '#VALUE!';
            const nums = ctx.CollectRangeNumbers(0, 1, false);
            if (typeof nums === 'string') return nums;
            const param = readRequiredNumber(ctx, 1);
            if (typeof param === 'string') return param;
            if (fn === 'PERCENTILE.INC') return runMath(() => PercentileInc(nums, param));
            if (fn === 'PERCENTILE.EXC') return runMath(() => PercentileExc(nums, param));
            return runMath(() => QuartileInc(nums, param));
        }
        case 'CORREL':
        case 'COVARIANCE.P':
        case 'SLOPE':
        case 'INTERCEPT': {
            if (ctx.ArgCount < 2) return '#VALUE!';
            const pair = collectPairedNumericArrays(ctx, 0, 1);
            if (typeof pair === 'string') return pair;
            if (fn === 'CORREL') return runMath(() => Correl(pair.First, pair.Second));
            if (fn === 'COVARIANCE.P') return runMath(() => CovarianceP(pair.First, pair.Second));
            if (fn === 'SLOPE') return runMath(() => Slope(pair.First, pair.Second));
            return runMath(() => Intercept(pair.First, pair.Second));
        }
        case 'FORECAST.LINEAR': {
            if (ctx.ArgCount < 3) return '#VALUE!';
            const x = readRequiredNumber(ctx, 0);
            if (typeof x === 'string') return x;
            const pair = collectPairedNumericArrays(ctx, 1, 2);
            if (typeof pair === 'string') return pair;
            return runMath(() => ForecastLinear(x, pair.First, pair.Second));
        }
        case 'NORM.DIST':
        case 'LOGNORM.DIST': {
            const x = readRequiredNumber(ctx, 0);
            const mean = readRequiredNumber(ctx, 1);
            const stdDev = readRequiredNumber(ctx, 2);
            if (typeof x === 'string') return x;
            if (typeof mean === 'string') return mean;
            if (typeof stdDev === 'string') return stdDev;
            const cumulative = readOptionalBoolean(ctx, 3, true);
            if (typeof cumulative === 'string') return cumulative;
            return fn === 'NORM.DIST'
                ? runMath(() => NormDist(x, mean, stdDev, cumulative))
                : runMath(() => LognormDist(x, mean, stdDev, cumulative));
        }
        case 'NORM.INV':
        case 'LOGNORM.INV': {
            const prob = readRequiredNumber(ctx, 0);
            const mean = readRequiredNumber(ctx, 1);
            const stdDev = readRequiredNumber(ctx, 2);
            if (typeof prob === 'string') return prob;
            if (typeof mean === 'string') return mean;
            if (typeof stdDev === 'string') return stdDev;
            return fn === 'NORM.INV'
                ? runMath(() => NormInv(prob, mean, stdDev))
                : runMath(() => LognormInv(prob, mean, stdDev));
        }
        case 'NORM.S.DIST': {
            const z = readRequiredNumber(ctx, 0);
            if (typeof z === 'string') return z;
            const cumulative = readOptionalBoolean(ctx, 1, true);
            if (typeof cumulative === 'string') return cumulative;
            return runMath(() => NormSDist(z, cumulative));
        }
        case 'NORM.S.INV': {
            const prob = readRequiredNumber(ctx, 0);
            if (typeof prob === 'string') return prob;
            return runMath(() => NormSInv(prob));
        }
        case 'CONFIDENCE.NORM': {
            const alpha = readRequiredNumber(ctx, 0);
            const stdDev = readRequiredNumber(ctx, 1);
            const size = readRequiredNumber(ctx, 2);
            if (typeof alpha === 'string') return alpha;
            if (typeof stdDev === 'string') return stdDev;
            if (typeof size === 'string') return size;
            return runMath(() => ConfidenceNorm(alpha, stdDev, size));
        }
        default:
            return undefined;
    }
}

/**
 * Evaluate any supported Excel financial or statistical function (including legacy aliases),
 * delegating all numerical computation to `@memberjunction/financial-math`.
 */
export function EvaluateFinancialOrStatsFunction(
    fnName: string,
    ctx: FinancialStatsEvalContext
): CellScalar | undefined {
    const canonical = FINANCIAL_STATS_ALIASES[fnName] ?? fnName;
    if (!SUPPORTED_FINANCIAL_STATS_FUNCTIONS.has(canonical)) {
        return undefined;
    }
    const fin = evalFinancialFunction(canonical, ctx);
    if (fin !== undefined) return fin;
    return evalStatisticalFunction(canonical, ctx);
}
