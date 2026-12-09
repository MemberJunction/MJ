import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    DEFAULT_ROTATION_PATH,
    ParseUtcMonth,
    ResolveBuildEngineer,
} from './resolve-build-engineer.mjs';

describe('resolve-build-engineer', () => {
    it('loads the committed .github/build-engineer-rotation.json and resolves all 12 months', () => {
        const config = JSON.parse(readFileSync(DEFAULT_ROTATION_PATH, 'utf8'));
        for (let month = 1; month <= 12; month++) {
            const iso = `2026-${String(month).padStart(2, '0')}-15T06:00:00Z`;
            const resolved = ResolveBuildEngineer(config, iso);
            assert.equal(resolved.monthNumber, month);
            assert.equal(resolved.source, 'monthly');
            assert.ok(resolved.primary.length > 0);
            assert.ok(resolved.assignees.includes(resolved.primary));
        }
    });

    it('prefers YYYY-MM monthOverrides over defaultMonthlyRotation', () => {
        const config = {
            fallbackAssignees: ['cadam11', 'rkihm-BC'],
            defaultMonthlyRotation: {
                '12': { primary: 'rkihm-BC', backup: 'cadam11' },
            },
            monthOverrides: {
                '2026-12': { primary: 'amith-george', backup: 'cadam11' },
            },
        };
        const resolved = ResolveBuildEngineer(config, '2026-12-09T06:00:00Z');
        assert.equal(resolved.source, 'override');
        assert.equal(resolved.primary, 'amith-george');
        assert.deepEqual(resolved.assignees, ['amith-george', 'cadam11']);
    });

    it('falls back safely when config is missing or month entry is absent', () => {
        const missingMonth = ResolveBuildEngineer({
            fallbackAssignees: ['cadam11', 'rkihm-BC'],
            defaultMonthlyRotation: {},
        }, '2026-07-04T00:00:00Z');
        assert.equal(missingMonth.source, 'fallback');
        assert.equal(missingMonth.primary, 'cadam11');
        assert.deepEqual(missingMonth.assignees, ['cadam11', 'rkihm-BC']);

        const nullConfig = ResolveBuildEngineer(null, '2026-07-04T00:00:00Z');
        assert.equal(nullConfig.source, 'fallback');
        assert.deepEqual(nullConfig.assignees, ['cadam11', 'rkihm-BC']);
    });

    it('throws on invalid dates', () => {
        assert.throws(() => ParseUtcMonth('not-a-date'), /Invalid date/);
    });
});
