/**
 * Step 9 v2 (Converged) — Stage 2A: Zero-PII Shannon Information Field & Ordered Temporal Kink Detector.
 *
 * Pure information-theoretic primitives formalizing "Objects as Functions of Objects" in Shannon bits
 * BEFORE any LLM investigator writes its first SQL query:
 *
 *   1. Univariate Entropy Residual (`H(X)`, `H_norm(X)`, `PeakSurplus`):
 *      - `H(X) = 0` -> Dead / constant channel (Track E hygiene candidate)
 *      - High `PeakSurplus` on dates/numerics -> Sentinel placeholder mode collapse or zero-mass headers
 *   2. Ordered Temporal Regime Kink Detector:
 *      - Bulk migration spikes (`ratioToMedian >= 8` and `spikePct >= 15%`)
 *      - Abrupt historical start cliffs (missing upstream legacy era -> `UK_valley` candidate)
 *      - Future sentinel dates (`year > currentYear + 5`)
 *   3. Functional Conditional Entropy & Mutual Information (`I(X;Y)`, `H(Y|X)`, `U(Y|X)`, `AsymmetricSpreadBits`):
 *      - Strictly enforces `k >= kFloor` (default `k = 10`) anonymity and email/PII suppression BEFORE
 *        any bucket label enters an output signal!
 *      - Surfaces 0%-vs-100% category exclusions along edges (`near-deterministic-exclusion`),
 *        asymmetric flag-vs-child contradictions (`H(Y|X=1) ≈ 0` while `H(Y|X=0) >> 0`),
 *        and clean regime splits across columns, lifted hub/catalog codes, and Edge Survival Indicators `E_{u->v}`.
 */

import { IsSensitiveColumnName, ScrubPIIFromText } from './Sanitizer.js';

export type UnivariateAnomalyKind = 'dead-or-constant' | 'sentinel-mode-collapse' | 'zero-or-negative-mass';

export interface BucketCount {
    Label: string;
    Count: number;
}

export interface UnivariateEntropySignal {
    Table: string;
    Column: string;
    DataType: string;
    TotalRows: number;
    NonNullRows: number;
    DistinctCount: number;
    EntropyBits: number;
    NormalizedEntropy: number;
    PeakSurplus: number;
    AnomalyKind: UnivariateAnomalyKind;
    AnomalyScoreBits: number;
    TopBuckets: BucketCount[];
    MinVal?: string;
    MaxVal?: string;
}

export type TemporalKinkKind = 'migration-spike' | 'abrupt-start-cliff' | 'future-sentinel-tail';

export interface TemporalRegimeKink {
    Table: string;
    Column: string;
    KinkType: TemporalKinkKind;
    SpikeMonth: string;
    SpikeCount: number;
    SpikePct: number;
    MedianMonthCount: number;
    RatioToMedian: number;
    MinMonth: string;
    MaxMonth: string;
    ScoreBits: number;
}

export type FunctionalRegimeKind =
    | 'near-deterministic-exclusion'
    | 'asymmetric-flag-contradiction'
    | 'regime-split';

export interface ContingencyCell {
    X: string;
    Y: string;
    Count: number;
}

export interface FunctionalBreakdownRow {
    X: string;
    Rows: number;
    DominantY: string;
    DominantPct: number;
    CondEntropyBits: number;
}

export interface FunctionalInfoSignal {
    Scope: 'intra-table' | 'edge-survival' | 'lifted-catalog' | 'lifted-hub';
    Regime: FunctionalRegimeKind;
    Score: number;
    Table: string;
    PredictorX: string;
    TargetY: string;
    MutualInfoBits: number;
    CondEntropyYGivenX: number;
    UncertaintyCoeffU: number;
    AsymmetricSpreadBits: number;
    Breakdown: FunctionalBreakdownRow[];
}

export interface VerifiedEdgeSurvival {
    FromTable: string;
    FromCol: string;
    ToTable: string;
    ToCol: string;
    FromRows: number;
    MatchedFromRows: number;
    SurvivalRate: number;
}

export interface PartInformationField {
    PartId: string;
    PartLabel: string;
    Tables: string[];
    DeadOrConstantByTable: Record<string, string[]>;
    UnivariateSurprises: UnivariateEntropySignal[];
    TemporalKinks: TemporalRegimeKink[];
    VerifiedEdges: VerifiedEdgeSurvival[];
    FunctionalSignals: FunctionalInfoSignal[];
}

export interface OrgInformationField {
    DatabaseName: string;
    ComputedAt: string;
    Parts: PartInformationField[];
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const EXTRA_NOISE_COL_RE =
    /(?:^|_)(?:createdby|modifiedby|updatedby|username|login|userid|email|phone|mobile|fax|street|address|zipcode|postal|firstname|lastname|middlename|fullname|ssn|taxid|password|secret|token|notes?|comments?|description|memo|body|html|url|website|avatar|photo|image)(?:$|_)/i;

/** Returns true if a column name should never be profiled for categorical/string values (Zero-PII + anti-prose). */
export function IsExcludedFromCategoricalProfiling(columnName: string): boolean {
    return IsSensitiveColumnName(columnName) || EXTRA_NOISE_COL_RE.test(columnName);
}

/** Sanitizes a single categorical bucket label under k-anonymity & PII-scrubbing rules. */
export function SanitizeBucketLabel(rawLabel: string, count: number, kFloor = 10): string {
    if (count < kFloor) return `<suppressed_k${kFloor}>`;
    const trimmed = rawLabel.trim();
    if (!trimmed) return '<empty>';
    if (EMAIL_RE.test(trimmed)) return '<redacted_pii>';
    const scrubbed = ScrubPIIFromText(trimmed);
    if (scrubbed.ScrubCount > 0) return '<redacted_pii>';
    return trimmed.length > 48 ? `${trimmed.slice(0, 44)}…` : trimmed;
}

function shannonEntropy(counts: readonly number[]): number {
    let total = 0;
    for (const c of counts) if (c > 0) total += c;
    if (total <= 0) return 0;
    let h = 0;
    for (const c of counts) {
        if (c <= 0) continue;
        const p = c / total;
        h -= p * Math.log2(p);
    }
    return h;
}

/**
 * Pure closed-form Univariate Entropy Residual classifier:
 * detects dead/constant channels (`H = 0`), sentinel mode collapse on high-cardinality date/numeric
 * domains, and non-trivial zero/negative masses on numeric measures.
 */
export function ComputeUnivariateEntropyResidual(params: {
    Table: string;
    Column: string;
    DataType: string;
    TotalRows: number;
    NonNullRows: number;
    DistinctCount: number;
    TopBuckets: readonly BucketCount[];
    MinVal?: string;
    MaxVal?: string;
    KFloor?: number;
}): UnivariateEntropySignal | null {
    const { Table, Column, DataType, TotalRows, NonNullRows, DistinctCount, TopBuckets, MinVal, MaxVal } = params;
    const kFloor = params.KFloor ?? 10;
    if (TotalRows < 25) return null;

    // 1. Dead or constant channel (H = 0 bits)
    if (NonNullRows === 0 || DistinctCount <= 1) {
        const sanitizedTop = TopBuckets.slice(0, 3).map((b) => ({
            Label: SanitizeBucketLabel(b.Label, b.Count, kFloor),
            Count: b.Count,
        }));
        return {
            Table,
            Column,
            DataType,
            TotalRows,
            NonNullRows,
            DistinctCount,
            EntropyBits: 0,
            NormalizedEntropy: 0,
            PeakSurplus: 1,
            AnomalyKind: 'dead-or-constant',
            AnomalyScoreBits: Number(Math.log2(Math.max(2, TotalRows)).toFixed(3)),
            TopBuckets: sanitizedTop,
            MinVal,
            MaxVal,
        };
    }

    const counts = TopBuckets.map((b) => b.Count);
    const sumTop = counts.reduce((s, c) => s + c, 0);
    const remainder = Math.max(0, NonNullRows - sumTop);
    const fullCounts = remainder > 0 ? [...counts, remainder] : counts;
    const h = shannonEntropy(fullCounts);
    const hMax = Math.log2(Math.max(2, DistinctCount));
    const hNorm = hMax > 0 ? h / hMax : 0;
    const top1Share = counts.length > 0 && NonNullRows > 0 ? counts[0] / NonNullRows : 0;
    const uniformShare = 1 / Math.max(1, DistinctCount);
    const peakSurplus = Math.max(0, top1Share - uniformShare);

    const sanitizedTop = TopBuckets.slice(0, 6).map((b) => ({
        Label: SanitizeBucketLabel(b.Label, b.Count, kFloor),
        Count: b.Count,
    }));

    const isDate = /date|time/i.test(DataType);
    const isNumeric = /int|decimal|numeric|money|float|real/i.test(DataType);

    // 2. Non-trivial zero or negative mass on numeric measure columns (e.g., QUANTITY = 0 structural headers)
    if (isNumeric && DistinctCount >= 4) {
        const zeroOrNeg = TopBuckets.filter((b) => {
            const num = Number(b.Label);
            return Number.isFinite(num) && num <= 0;
        }).reduce((s, b) => s + b.Count, 0);
        const share = NonNullRows > 0 ? zeroOrNeg / NonNullRows : 0;
        if (zeroOrNeg >= kFloor && share >= 0.02 && share <= 0.95) {
            return {
                Table,
                Column,
                DataType,
                TotalRows,
                NonNullRows,
                DistinctCount,
                EntropyBits: Number(h.toFixed(3)),
                NormalizedEntropy: Number(hNorm.toFixed(3)),
                PeakSurplus: Number(share.toFixed(3)),
                AnomalyKind: 'zero-or-negative-mass',
                AnomalyScoreBits: Number((share * Math.log2(Math.max(2, NonNullRows))).toFixed(3)),
                TopBuckets: sanitizedTop,
                MinVal,
                MaxVal,
            };
        }
    }

    // 3. Sentinel mode collapse (e.g., 1992-06-15 or 1976-01-01 capturing massive share on a multi-value domain)
    const top1IsTrivialUnit = isNumeric && TopBuckets.length > 0 && (TopBuckets[0].Label === '0' || TopBuckets[0].Label === '1');
    if (
        ((isDate && DistinctCount >= 10) || (isNumeric && DistinctCount >= 25 && !top1IsTrivialUnit)) &&
        top1Share >= 0.15 &&
        peakSurplus >= 0.14
    ) {
        const scoreBits = Number((peakSurplus * Math.log2(Math.max(2, DistinctCount))).toFixed(3));
        return {
            Table,
            Column,
            DataType,
            TotalRows,
            NonNullRows,
            DistinctCount,
            EntropyBits: Number(h.toFixed(3)),
            NormalizedEntropy: Number(hNorm.toFixed(3)),
            PeakSurplus: Number(peakSurplus.toFixed(3)),
            AnomalyKind: 'sentinel-mode-collapse',
            AnomalyScoreBits: scoreBits,
            TopBuckets: sanitizedTop,
            MinVal,
            MaxVal,
        };
    }

    return null;
}

/**
 * Pure closed-form Ordered Temporal Regime Kink Detector:
 * scans ordered `YYYY-MM` monthly row counts for bulk migration spikes, abrupt start cliffs,
 * and impossible future sentinel tails.
 */
export function DetectOrderedTemporalKinks(params: {
    Table: string;
    Column: string;
    MonthlyCounts: ReadonlyArray<{ Month: string; Count: number }>;
    CurrentYear?: number;
}): TemporalRegimeKink[] {
    const { Table, Column, MonthlyCounts } = params;
    const currentYear = params.CurrentYear ?? new Date().getUTCFullYear();
    const sorted = [...MonthlyCounts]
        .filter((m) => /^\d{4}-\d{2}$/.test(m.Month) && m.Count > 0)
        .sort((a, b) => a.Month.localeCompare(b.Month));
    if (sorted.length < 3) return [];

    const total = sorted.reduce((s, m) => s + m.Count, 0);
    if (total < 50) return [];

    const minMonth = sorted[0].Month;
    const maxMonth = sorted[sorted.length - 1].Month;
    const countsSorted = sorted.map((m) => m.Count).sort((a, b) => a - b);
    const median = Math.max(1, countsSorted[Math.floor(countsSorted.length / 2)]);
    const out: TemporalRegimeKink[] = [];

    // 1. Future sentinel tail (e.g., year 3036 or 9999)
    const futureRows = sorted.filter((m) => Number(m.Month.slice(0, 4)) > currentYear + 5);
    if (futureRows.length > 0) {
        const futCount = futureRows.reduce((s, m) => s + m.Count, 0);
        const topFut = futureRows.reduce((a, b) => (b.Count > a.Count ? b : a));
        out.push({
            Table,
            Column,
            KinkType: 'future-sentinel-tail',
            SpikeMonth: topFut.Month,
            SpikeCount: futCount,
            SpikePct: Number(((futCount / total) * 100).toFixed(2)),
            MedianMonthCount: median,
            RatioToMedian: Number((topFut.Count / median).toFixed(1)),
            MinMonth: minMonth,
            MaxMonth: maxMonth,
            ScoreBits: Number((Math.log2(1 + futCount) + 4).toFixed(2)),
        });
    }

    // 2. Bulk migration / cutover density spike
    const peak = sorted.reduce((a, b) => (b.Count > a.Count ? b : a));
    const ratio = peak.Count / median;
    const spikePct = (peak.Count / total) * 100;
    if (ratio >= 8 && spikePct >= 15 && sorted.length >= 4) {
        out.push({
            Table,
            Column,
            KinkType: 'migration-spike',
            SpikeMonth: peak.Month,
            SpikeCount: peak.Count,
            SpikePct: Number(spikePct.toFixed(1)),
            MedianMonthCount: median,
            RatioToMedian: Number(ratio.toFixed(1)),
            MinMonth: minMonth,
            MaxMonth: maxMonth,
            ScoreBits: Number((Math.log2(ratio) * (spikePct / 20)).toFixed(2)),
        });
    }

    // 3. Abrupt start cliff (first month already carries >= 2x median volume with >= 100 rows)
    const first = sorted[0];
    if (first.Count >= 100 && first.Count / median >= 2.5 && first.Month !== peak.Month && sorted.length >= 6) {
        out.push({
            Table,
            Column,
            KinkType: 'abrupt-start-cliff',
            SpikeMonth: first.Month,
            SpikeCount: first.Count,
            SpikePct: Number(((first.Count / total) * 100).toFixed(1)),
            MedianMonthCount: median,
            RatioToMedian: Number((first.Count / median).toFixed(1)),
            MinMonth: minMonth,
            MaxMonth: maxMonth,
            ScoreBits: Number(Math.log2(1 + first.Count / median).toFixed(2)),
        });
    }

    return out;
}

/**
 * Pure closed-form Contingency Information Analyzer (`I(X;Y)`, `H(Y|X)`, `U(Y|X)`, `AsymmetricSpreadBits`)
 * with strict mechanical `k >= kFloor` anonymity and zero-PII enforcement BEFORE computing breakdown labels.
 */
export function AnalyzeContingencyInformation(params: {
    Scope: FunctionalInfoSignal['Scope'];
    Table: string;
    PredictorX: string;
    TargetY: string;
    Cells: readonly ContingencyCell[];
    KFloor?: number;
}): FunctionalInfoSignal | null {
    const kFloor = params.KFloor ?? 10;

    // Aggregate raw counts per sanitized X bucket (suppressing any X bucket with total < kFloor!)
    const xTotals = new Map<string, number>();
    const xyCounts = new Map<string, Map<string, number>>();
    for (const cell of params.Cells) {
        if (cell.Count <= 0) continue;
        const xRaw = String(cell.X ?? '<NULL>');
        const yRaw = String(cell.Y ?? '<NULL>');
        xTotals.set(xRaw, (xTotals.get(xRaw) ?? 0) + cell.Count);
        const yMap = xyCounts.get(xRaw) ?? new Map<string, number>();
        yMap.set(yRaw, (yMap.get(yRaw) ?? 0) + cell.Count);
        xyCounts.set(xRaw, yMap);
    }

    // Re-bucket small/sensitive X and Y values strictly under k-anonymity
    const safeXY = new Map<string, Map<string, number>>();
    const safeYTotals = new Map<string, number>();
    let grandTotal = 0;

    for (const [xRaw, xTot] of xTotals.entries()) {
        const xSafe = SanitizeBucketLabel(xRaw, xTot, kFloor);
        const rawYMap = xyCounts.get(xRaw)!;
        const dstY = safeXY.get(xSafe) ?? new Map<string, number>();
        for (const [yRaw, cnt] of rawYMap.entries()) {
            const ySafe = SanitizeBucketLabel(yRaw, cnt, kFloor);
            dstY.set(ySafe, (dstY.get(ySafe) ?? 0) + cnt);
            safeYTotals.set(ySafe, (safeYTotals.get(ySafe) ?? 0) + cnt);
            grandTotal += cnt;
        }
        safeXY.set(xSafe, dstY);
    }

    if (grandTotal < 25 || safeXY.size < 2 || safeYTotals.size < 2) return null;

    const hY = shannonEntropy(Array.from(safeYTotals.values()));
    if (hY <= 0.05) return null;

    let condEntropy = 0;
    const breakdown: FunctionalBreakdownRow[] = [];
    const condEntropies: number[] = [];

    for (const [xLabel, yMap] of safeXY.entries()) {
        const counts = Array.from(yMap.values());
        const xRows = counts.reduce((s, c) => s + c, 0);
        if (xRows <= 0) continue;
        const hx = shannonEntropy(counts);
        condEntropy += (xRows / grandTotal) * hx;
        condEntropies.push(hx);

        let domY = '';
        let domCount = -1;
        for (const [yLabel, c] of yMap.entries()) {
            if (c > domCount) {
                domCount = c;
                domY = yLabel;
            }
        }
        breakdown.push({
            X: xLabel,
            Rows: xRows,
            DominantY: domY,
            DominantPct: Number(((domCount / xRows) * 100).toFixed(1)),
            CondEntropyBits: Number(hx.toFixed(3)),
        });
    }

    const mutualInfo = Math.max(0, hY - condEntropy);
    const uncertaintyU = hY > 1e-6 ? mutualInfo / hY : 0;
    const minCondH = Math.min(...condEntropies);
    const maxCondH = Math.max(...condEntropies);
    const asymSpread = Math.max(0, maxCondH - minCondH);

    // Must exceed meaningful information-theoretic threshold to suppress noise
    if (mutualInfo < 0.04 && asymSpread < 0.35) return null;

    // Classify regime cleanly
    let regime: FunctionalRegimeKind = 'regime-split';
    const hasDeterministicZero = breakdown.some((b) => b.Rows >= kFloor && b.DominantPct >= 99.0);
    const hasOppositeBranch = breakdown.some((b) => b.Rows >= kFloor && b.DominantY !== breakdown[0]?.DominantY && b.DominantPct >= 85.0);
    if (minCondH <= 0.05 && maxCondH >= 0.45 && breakdown.length <= 4) {
        regime = 'asymmetric-flag-contradiction';
    } else if (hasDeterministicZero && (hasOppositeBranch || uncertaintyU >= 0.35)) {
        regime = 'near-deterministic-exclusion';
    }

    const score = Number((mutualInfo * 2.2 + uncertaintyU * 1.4 + asymSpread * 0.75).toFixed(3));
    breakdown.sort((a, b) => b.Rows - a.Rows);

    return {
        Scope: params.Scope,
        Regime: regime,
        Score: score,
        Table: params.Table,
        PredictorX: params.PredictorX,
        TargetY: params.TargetY,
        MutualInfoBits: Number(mutualInfo.toFixed(3)),
        CondEntropyYGivenX: Number(condEntropy.toFixed(3)),
        UncertaintyCoeffU: Number(uncertaintyU.toFixed(3)),
        AsymmetricSpreadBits: Number(asymSpread.toFixed(3)),
        Breakdown: breakdown.slice(0, 12),
    };
}
