import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aggregateExtractorScores, countTokens, normalizeText, percentile, scoreExtractionResult } from './scoring.mjs';

describe('MJ #6995 bake-off scoring utilities', () => {
    it('normalizes whitespace and counts tokens deterministically', () => {
        assert.equal(normalizeText('  Hello\u00a0\u00a0world\n\tfoo  '), 'Hello world foo');
        assert.equal(countTokens('Hello world foo'), 3);
        assert.equal(countTokens(''), 0);
    });

    it('computes percentiles cleanly on sorted and unsorted inputs', () => {
        assert.equal(percentile([10, 50, 20, 40, 30], 50), 30);
        assert.equal(percentile([10, 20, 30, 40, 50], 95), 50);
        assert.equal(percentile([], 50), 0);
    });

    it('scores must-keep recall, boilerplate rejection, F1, and metadata completeness', () => {
        const pageSpec = {
            id: 'sample-news',
            mustKeepPhrases: ['core body paragraph', 'second key fact'],
            boilerplatePhrases: ['Accept all cookies', 'Related articles'],
            expectedMetadata: {
                title: 'Sample Article',
                author: 'Jane Doe',
                publishedDate: '2026-01-15',
            },
        };
        const res = {
            extractorId: 'defuddle-sync-linkedom',
            success: true,
            text: 'Core body paragraph with second key fact.',
            elapsedMs: 12.5,
            domParseMs: 2.0,
            metadata: {
                title: 'Sample Article',
                author: 'Jane Doe',
                date: '2026-01-15',
                siteName: 'Example',
            },
        };
        const score = scoreExtractionResult(res, pageSpec, res);
        assert.equal(score.mustKeepRecall, 1);
        assert.equal(score.boilerplateRejectionRate, 1);
        assert.equal(score.f1Score, 1);
        assert.equal(score.metadataCompleteness.expectedCompleteness, 1);
        assert.equal(score.tokenF1VsRef, 1);

        const summary = aggregateExtractorScores([
            { score, category: 'news', hasMainTag: true, hasArticleTag: false },
        ]);
        assert.equal(summary['defuddle-sync-linkedom'].avgF1, 1);
        assert.equal(summary['defuddle-sync-linkedom'].successCount, 1);
    });

    it('computes partial boilerplate rejection and harmonic-mean F1 when one boilerplate phrase leaks', () => {
        const pageSpec = {
            id: 'sample-partial',
            mustKeepPhrases: ['core body paragraph', 'second key fact'],
            boilerplatePhrases: ['Accept all cookies', 'Related articles'],
        };
        const partial = scoreExtractionResult(
            {
                extractorId: 'partial-test',
                success: true,
                text: 'Core body paragraph with second key fact. Related articles',
                elapsedMs: 10,
                domParseMs: 1,
            },
            pageSpec,
            null
        );
        assert.equal(partial.mustKeepRecall, 1);
        assert.equal(partial.boilerplateRejectionRate, 0.5);
        // Harmonic mean of 1.0 and 0.5 is 2 * 1.0 * 0.5 / 1.5 = 0.6667 (not arithmetic mean 0.75)
        assert.equal(partial.f1Score, 0.6667);
    });

    it('does not reward failed or empty extractions with boilerplate rejection credit', () => {
        const pageSpec = {
            id: 'sample-fail',
            mustKeepPhrases: ['core body paragraph'],
            boilerplatePhrases: ['Accept all cookies'],
        };
        const failed = scoreExtractionResult(
            { extractorId: 'test', success: false, text: '', error: 'boom' },
            pageSpec,
            null
        );
        assert.equal(failed.mustKeepRecall, 0);
        assert.equal(failed.boilerplateRejectionRate, 0);
        assert.equal(failed.f1Score, 0);
    });
});
