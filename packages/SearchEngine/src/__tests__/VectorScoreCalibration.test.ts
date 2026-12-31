import { describe, it, expect } from 'vitest';
import {
    CalibrateCosineScore,
    IsCosineMetric,
    MODEL_COSINE_BASELINE_RULES,
    ResolveModelCosineBaseline,
} from '../generic/VectorScoreCalibration';

describe('VectorScoreCalibration', () => {
    describe('IsCosineMetric', () => {
        it('returns true for cosine or omitted/blank metric (default)', () => {
            expect(IsCosineMetric('cosine')).toBe(true);
            expect(IsCosineMetric('COSINE')).toBe(true);
            expect(IsCosineMetric(null)).toBe(true);
            expect(IsCosineMetric(undefined)).toBe(true);
            expect(IsCosineMetric('  ')).toBe(true);
        });

        it('returns false for non-cosine distance metrics (euclidean, l2, dotproduct)', () => {
            expect(IsCosineMetric('euclidean')).toBe(false);
            expect(IsCosineMetric('l2')).toBe(false);
            expect(IsCosineMetric('dotproduct')).toBe(false);
        });
    });

    describe('ResolveModelCosineBaseline', () => {
        it('prefers apiName over a descriptive displayName containing another vendor keyword (Opus Finding #11)', () => {
            expect(ResolveModelCosineBaseline('BAAI/bge-small-en-v1.5', 'BGE Small via OpenAI-compatible endpoint')).toBe(0.65);
            expect(ResolveModelCosineBaseline('Xenova/gte-small', 'OpenAI-compatible Local GTE')).toBe(0.78);
        });
        it('returns 0.78 for gte-small variants (APIName or display Name)', () => {
            expect(ResolveModelCosineBaseline('Xenova/gte-small')).toBe(0.78);
            expect(ResolveModelCosineBaseline('thenlper/gte-small')).toBe(0.78);
            expect(ResolveModelCosineBaseline('custom-id', 'GTE Small')).toBe(0.78);
            expect(ResolveModelCosineBaseline('gte_small')).toBe(0.78);
        });

        it('returns 0.65 for bge-small variants', () => {
            expect(ResolveModelCosineBaseline('BAAI/bge-small-en-v1.5')).toBe(0.65);
            expect(ResolveModelCosineBaseline('Xenova/bge-small-en-v1.5')).toBe(0.65);
            expect(ResolveModelCosineBaseline(undefined, 'BGE Small')).toBe(0.65);
        });

        it('returns baselines for gte-base/large, bge-base/large, and e5 models', () => {
            expect(ResolveModelCosineBaseline('Xenova/gte-base')).toBe(0.75);
            expect(ResolveModelCosineBaseline('BAAI/bge-large-en-v1.5')).toBe(0.62);
            expect(ResolveModelCosineBaseline('intfloat/e5-small-v2')).toBe(0.72);
        });

        it('returns 0 (neutral) for OpenAI, Gemini, mpnet, and MiniLM models', () => {
            expect(ResolveModelCosineBaseline('text-embedding-3-small')).toBe(0);
            expect(ResolveModelCosineBaseline('text-embedding-3-large')).toBe(0);
            expect(ResolveModelCosineBaseline('text-embedding-004')).toBe(0);
            expect(ResolveModelCosineBaseline('gemini-embedding-001')).toBe(0);
            expect(ResolveModelCosineBaseline('sentence-transformers/all-mpnet-base-v2')).toBe(0);
            expect(ResolveModelCosineBaseline('Xenova/all-MiniLM-L6-v2')).toBe(0);
        });

        it('returns 0 (neutral) for unknown, empty, or undefined models', () => {
            expect(ResolveModelCosineBaseline(undefined)).toBe(0);
            expect(ResolveModelCosineBaseline(null, null)).toBe(0);
            expect(ResolveModelCosineBaseline('')).toBe(0);
            expect(ResolveModelCosineBaseline('acme/custom-embedder-v2')).toBe(0);
        });

        it('keeps every configured baseline strictly in [0, 1)', () => {
            for (const rule of MODEL_COSINE_BASELINE_RULES) {
                expect(rule.Baseline).toBeGreaterThanOrEqual(0);
                expect(rule.Baseline).toBeLessThan(1);
            }
        });
    });

    describe('CalibrateCosineScore', () => {
        it('maps gte-small unrelated noise (0.78–0.82) below a 0.30 MinScore floor', () => {
            const baseline = ResolveModelCosineBaseline('Xenova/gte-small');
            expect(CalibrateCosineScore(0.75, baseline)).toBe(0);
            expect(CalibrateCosineScore(0.78, baseline)).toBe(0);
            expect(CalibrateCosineScore(0.80, baseline)).toBeCloseTo(0.02 / 0.22, 6);
            expect(CalibrateCosineScore(0.82, baseline)).toBeCloseTo(0.04 / 0.22, 6);
            expect(CalibrateCosineScore(0.82, baseline)).toBeLessThan(0.30);
        });

        it('preserves strong gte-small semantic matches above a 0.30 MinScore floor', () => {
            const baseline = ResolveModelCosineBaseline('Xenova/gte-small');
            expect(CalibrateCosineScore(0.86, baseline)).toBeGreaterThan(0.30);
            expect(CalibrateCosineScore(0.92, baseline)).toBeGreaterThan(0.60);
            expect(CalibrateCosineScore(1.0, baseline)).toBeCloseTo(1.0, 10);
        });

        it('calibrates bge-small scores linearly above 0.65', () => {
            const baseline = ResolveModelCosineBaseline('BAAI/bge-small-en-v1.5');
            expect(CalibrateCosineScore(0.65, baseline)).toBe(0);
            expect(CalibrateCosineScore(0.70, baseline)).toBeLessThan(0.30);
            expect(CalibrateCosineScore(0.825, baseline)).toBeCloseTo(0.5, 6);
            expect(CalibrateCosineScore(1.0, baseline)).toBeCloseTo(1.0, 10);
        });

        it('passes neutral model scores through unchanged in [0, 1]', () => {
            expect(CalibrateCosineScore(0.4237, 0)).toBe(0.4237);
            expect(CalibrateCosineScore(0.85, 0)).toBe(0.85);
            expect(CalibrateCosineScore(0, 0)).toBe(0);
            expect(CalibrateCosineScore(1, 0)).toBe(1);
        });

        it('clamps out-of-range and non-finite inputs safely into [0, 1]', () => {
            expect(CalibrateCosineScore(-0.2, 0)).toBe(0);
            expect(CalibrateCosineScore(1.05, 0)).toBe(1);
            expect(CalibrateCosineScore(1.05, 0.78)).toBe(1);
            expect(CalibrateCosineScore(NaN, 0.78)).toBe(0);
            expect(CalibrateCosineScore(Infinity, 0)).toBe(0);
            expect(CalibrateCosineScore(-Infinity, 0.65)).toBe(0);
        });
    });
});
