import { describe, it, expect } from 'vitest';
import {
    IsDatestampsOnlyReturnMode,
    ResolveEntitySaveReturnMode,
} from '../generic/entityConfiguration';

describe('SaveReturnMode: datestamps_only_on_update (Wave 7)', () => {
    it('parses full, datestamps_only, and datestamps_only_on_update from Entity.Configuration', () => {
        expect(ResolveEntitySaveReturnMode(undefined)).toBe('full');
        expect(ResolveEntitySaveReturnMode({})).toBe('full');
        expect(ResolveEntitySaveReturnMode({ SaveReturnMode: 'full' })).toBe('full');
        expect(ResolveEntitySaveReturnMode({ SaveReturnMode: 'datestamps_only' })).toBe('datestamps_only');
        expect(ResolveEntitySaveReturnMode({ SaveReturnMode: 'datestamps_only_on_update' })).toBe('datestamps_only_on_update');
    });

    it('returns full view on Create and datestamps_only on Update when mode is datestamps_only_on_update', () => {
        expect(IsDatestampsOnlyReturnMode('full', true)).toBe(false);
        expect(IsDatestampsOnlyReturnMode('full', false)).toBe(false);
        expect(IsDatestampsOnlyReturnMode('datestamps_only', true)).toBe(true);
        expect(IsDatestampsOnlyReturnMode('datestamps_only', false)).toBe(true);
        expect(IsDatestampsOnlyReturnMode('datestamps_only_on_update', true)).toBe(false);
        expect(IsDatestampsOnlyReturnMode('datestamps_only_on_update', false)).toBe(true);
    });
});
