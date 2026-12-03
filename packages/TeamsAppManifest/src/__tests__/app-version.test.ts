import { describe, expect, it } from 'vitest';
import { NextAppVersion } from '../app-version.js';

describe('NextAppVersion', () => {
    it('raises the patch number', () => {
        expect(NextAppVersion('1.0.3')).toBe('1.0.4');
        expect(NextAppVersion('2.9.9')).toBe('2.9.10');
    });
    it('starts from 1.0.0 when the version is not MAJOR.MINOR.PATCH', () => {
        expect(NextAppVersion('')).toBe('1.0.0');
        expect(NextAppVersion('1.0')).toBe('1.0.0');
        expect(NextAppVersion('1.0.0-beta')).toBe('1.0.0');
    });
});
