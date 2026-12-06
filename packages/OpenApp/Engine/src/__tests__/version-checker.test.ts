/**
 * Tests for the MJ Open App version checker.
 *
 * Validates semver compatibility checking for MJ host versions,
 * dependency versions, and upgrade validation.
 */
import { describe, it, expect } from 'vitest';
import semver from 'semver';
import {
    CheckMJVersionCompatibility,
    CheckDependencyVersionCompatibility,
    CoerceToBaseVersion,
    IsOnCompatibleMajorLine,
    IsValidUpgrade,
} from '../dependency/version-checker.js';

describe('CoerceToBaseVersion', () => {
    it('should strip a prerelease suffix (6.2.0-edge.3 -> 6.2.0)', () => {
        expect(CoerceToBaseVersion('6.2.0-edge.3')).toBe('6.2.0');
    });

    it('should strip build metadata (1.2.3+build.5 -> 1.2.3)', () => {
        expect(CoerceToBaseVersion('1.2.3+build.5')).toBe('1.2.3');
    });

    it('should return a release version unchanged', () => {
        expect(CoerceToBaseVersion('5.49.0')).toBe('5.49.0');
    });

    it('should return null for an unparseable version', () => {
        expect(CoerceToBaseVersion('not-a-version')).toBeNull();
    });
});

describe('CheckMJVersionCompatibility', () => {
    it('should accept MJ 4.3.1 for >=4.0.0 <5.0.0', () => {
        const result = CheckMJVersionCompatibility('4.3.1', '>=4.0.0 <5.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should accept exact lower bound (4.0.0 for >=4.0.0 <5.0.0)', () => {
        const result = CheckMJVersionCompatibility('4.0.0', '>=4.0.0 <5.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should reject MJ 3.9.0 for >=4.0.0', () => {
        const result = CheckMJVersionCompatibility('3.9.0', '>=4.0.0');
        expect(result.Compatible).toBe(false);
        expect(result.Message).toBeDefined();
    });

    it('should reject MJ 5.0.0 for >=4.0.0 <5.0.0', () => {
        const result = CheckMJVersionCompatibility('5.0.0', '>=4.0.0 <5.0.0');
        expect(result.Compatible).toBe(false);
    });

    it('should reject invalid MJ version', () => {
        const result = CheckMJVersionCompatibility('not-a-version', '>=4.0.0');
        expect(result.Compatible).toBe(false);
        expect(result.Message).toContain('Invalid MJ version');
    });

    it('should reject invalid range', () => {
        const result = CheckMJVersionCompatibility('4.0.0', 'not-a-range!!!');
        expect(result.Compatible).toBe(false);
        expect(result.Message).toContain('Invalid version range');
    });

    it('should accept caret range (4.5.2 for ^4.0.0)', () => {
        const result = CheckMJVersionCompatibility('4.5.2', '^4.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should accept tilde range (4.0.9 for ~4.0.0)', () => {
        const result = CheckMJVersionCompatibility('4.0.9', '~4.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should reject minor bump outside tilde range (4.1.0 for ~4.0.0)', () => {
        const result = CheckMJVersionCompatibility('4.1.0', '~4.0.0');
        expect(result.Compatible).toBe(false);
    });

    it('should handle pre-release version (4.0.0-beta.1 for >=4.0.0-beta.0)', () => {
        const result = CheckMJVersionCompatibility('4.0.0-beta.1', '>=4.0.0-beta.0');
        expect(result.Compatible).toBe(true);
    });

    describe('prerelease host versions (Edge grammar)', () => {
        it('should accept an -edge.N host for an era-correct range', () => {
            const result = CheckMJVersionCompatibility('6.2.0-edge.3', '>=6.0.0 <7.0.0');
            expect(result.Compatible).toBe(true);
        });

        it('should accept an -edge.N host for a caret range', () => {
            const result = CheckMJVersionCompatibility('6.2.0-edge.3', '^6.0.0');
            expect(result.Compatible).toBe(true);
        });

        it('should accept an -edge.N host exactly at the era floor (6.0.0-edge.1 for >=6.0.0 <7.0.0)', () => {
            const result = CheckMJVersionCompatibility('6.0.0-edge.1', '>=6.0.0 <7.0.0');
            expect(result.Compatible).toBe(true);
        });

        it('should reject a 7-era edge host for a <7.0.0 cap (the includePrerelease counterexample)', () => {
            // includePrerelease would WRONGLY pass here, because semver orders a
            // prerelease below its release (7.0.0-edge.0 < 7.0.0). Pin that fact so
            // nobody "simplifies" the fix back to includePrerelease.
            expect(semver.satisfies('7.0.0-edge.0', '>=6.1.0 <7.0.0', { includePrerelease: true })).toBe(true);

            // Base-tuple coercion gives the era-correct answer: 7.0.0 fails <7.0.0.
            const result = CheckMJVersionCompatibility('7.0.0-edge.0', '>=6.1.0 <7.0.0');
            expect(result.Compatible).toBe(false);
            expect(result.Message).toContain('evaluated as 7.0.0');
        });

        it('should reject an -edge.N host genuinely below the era floor', () => {
            const result = CheckMJVersionCompatibility('5.9.0-edge.2', '>=6.0.0 <7.0.0');
            expect(result.Compatible).toBe(false);
        });

        it('should still reject an unparseable prerelease-looking version with the invalid-version message', () => {
            const result = CheckMJVersionCompatibility('6.2.0-edge..3', '>=6.0.0 <7.0.0');
            expect(result.Compatible).toBe(false);
            expect(result.Message).toContain('Invalid MJ version');
        });

        it('should enforce an explicit prerelease floor on the same tuple (6.3.0-edge.1 vs >=6.3.0-edge.2 <7.0.0)', () => {
            const result = CheckMJVersionCompatibility('6.3.0-edge.1', '>=6.3.0-edge.2 <7.0.0');
            expect(result.Compatible).toBe(false);
        });

        it('should accept a prerelease meeting an explicit prerelease floor on the same tuple (6.3.0-edge.3 vs >=6.3.0-edge.2 <7.0.0)', () => {
            const result = CheckMJVersionCompatibility('6.3.0-edge.3', '>=6.3.0-edge.2 <7.0.0');
            expect(result.Compatible).toBe(true);
        });
    });
});

describe('CheckDependencyVersionCompatibility', () => {
    it('should accept installed 2.1.0 for ^2.0.0', () => {
        const result = CheckDependencyVersionCompatibility('2.1.0', '^2.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should reject installed 1.9.0 for ^2.0.0', () => {
        const result = CheckDependencyVersionCompatibility('1.9.0', '^2.0.0');
        expect(result.Compatible).toBe(false);
    });

    it('should accept exact match (2.0.0 for 2.0.0)', () => {
        const result = CheckDependencyVersionCompatibility('2.0.0', '2.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should accept range match (3.5.0 for >=3.0.0 <4.0.0)', () => {
        const result = CheckDependencyVersionCompatibility('3.5.0', '>=3.0.0 <4.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should reject invalid installed version', () => {
        const result = CheckDependencyVersionCompatibility('abc', '^1.0.0');
        expect(result.Compatible).toBe(false);
    });

    it('should reject invalid dependency range', () => {
        const result = CheckDependencyVersionCompatibility('1.0.0', 'garbage');
        expect(result.Compatible).toBe(false);
    });

    describe('prerelease (-edge.N) dependency versions', () => {
        it('should accept 6.3.0-edge.3 for >=5.56.0 <7.0.0', () => {
            const result = CheckDependencyVersionCompatibility('6.3.0-edge.3', '>=5.56.0 <7.0.0');
            expect(result.Compatible).toBe(true);
        });

        it('should accept 6.3.0-edge.3 for >=0.1.0 <7.0.0', () => {
            const result = CheckDependencyVersionCompatibility('6.3.0-edge.3', '>=0.1.0 <7.0.0');
            expect(result.Compatible).toBe(true);
        });

        it('should reject 6.3.0-edge.3 for >=5.56.0 <6.0.0', () => {
            const result = CheckDependencyVersionCompatibility('6.3.0-edge.3', '>=5.56.0 <6.0.0');
            expect(result.Compatible).toBe(false);
        });

        it('should accept 6.3.0-edge.3 for >=6.3.0-edge.1 <7.0.0', () => {
            const result = CheckDependencyVersionCompatibility('6.3.0-edge.3', '>=6.3.0-edge.1 <7.0.0');
            expect(result.Compatible).toBe(true);
        });

        it('should reject 6.3.0-edge.3 for >=6.3.0-edge.4 <7.0.0 (same-tuple prerelease floor)', () => {
            const result = CheckDependencyVersionCompatibility('6.3.0-edge.3', '>=6.3.0-edge.4 <7.0.0');
            expect(result.Compatible).toBe(false);
        });

        it('should reject 7.0.0-edge.0 for <7.0.0', () => {
            const result = CheckDependencyVersionCompatibility('7.0.0-edge.0', '<7.0.0');
            expect(result.Compatible).toBe(false);
        });
    });
});

describe('IsValidUpgrade', () => {
    it('should accept major upgrade (1.0.0 -> 2.0.0)', () => {
        const result = IsValidUpgrade('1.0.0', '2.0.0');
        expect(result.Compatible).toBe(true);
    });

    it('should accept minor upgrade (1.0.0 -> 1.1.0)', () => {
        const result = IsValidUpgrade('1.0.0', '1.1.0');
        expect(result.Compatible).toBe(true);
    });

    it('should accept patch upgrade (1.0.0 -> 1.0.1)', () => {
        const result = IsValidUpgrade('1.0.0', '1.0.1');
        expect(result.Compatible).toBe(true);
    });

    it('should accept same version as already-at-target', () => {
        const result = IsValidUpgrade('1.0.0', '1.0.0');
        expect(result.Compatible).toBe(true);
        expect(result.AlreadyAtTarget).toBe(true);
        expect(result.Message).toContain('Already at version');
    });

    it('should reject downgrade', () => {
        const result = IsValidUpgrade('2.0.0', '1.0.0');
        expect(result.Compatible).toBe(false);
        expect(result.Message).toContain('older');
    });

    it('should reject invalid current version', () => {
        const result = IsValidUpgrade('nope', '1.0.0');
        expect(result.Compatible).toBe(false);
    });

    it('should reject invalid target version', () => {
        const result = IsValidUpgrade('1.0.0', 'nope');
        expect(result.Compatible).toBe(false);
    });

    it('should accept alpha to beta upgrade', () => {
        const result = IsValidUpgrade('1.0.0-alpha.1', '1.0.0-beta.1');
        expect(result.Compatible).toBe(true);
    });

    it('should accept RC to release upgrade', () => {
        const result = IsValidUpgrade('1.0.0-rc.1', '1.0.0');
        expect(result.Compatible).toBe(true);
    });
});

describe('IsOnCompatibleMajorLine', () => {
    it('returns true when version shares the major line allowed by the range', () => {
        expect(IsOnCompatibleMajorLine('6.2.0', '>=6.3.0 <7.0.0')).toBe(true);
        expect(IsOnCompatibleMajorLine('6.3.0-edge.1', '>=6.3.0-edge.2 <7.0.0')).toBe(true);
        expect(IsOnCompatibleMajorLine('2.0.0-next.0', '^2.1.0')).toBe(true);
    });

    it('returns false on cross-major mismatches', () => {
        expect(IsOnCompatibleMajorLine('5.37.0', '>=6.0.0 <7.0.0')).toBe(false);
        expect(IsOnCompatibleMajorLine('7.0.0-edge.0', '>=6.1.0 <7.0.0')).toBe(false);
        expect(IsOnCompatibleMajorLine('1.9.0', '^2.0.0')).toBe(false);
    });

    it('returns false for invalid semver or invalid range', () => {
        expect(IsOnCompatibleMajorLine('not-a-version', '^6.0.0')).toBe(false);
        expect(IsOnCompatibleMajorLine('6.2.0', 'invalid-range!!')).toBe(false);
    });
});
