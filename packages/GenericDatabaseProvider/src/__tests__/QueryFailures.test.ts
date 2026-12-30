import { describe, it, expect } from 'vitest';
import { IsClientSafeRefusal, MarkClientSafeRefusal } from '@memberjunction/core';
import { ReadLimits, ReadLimitError } from '../ReadLimits.js';

describe('Read failure construction', () => {
    it('strips diagnostics, SQL, and parameters from failure objects', () => {
        const error = new Error('SELECT private_message FROM internal_table');
        const failed = ReadLimits.QueryFailure({ SQL: error.message }, error);
        expect(failed.Success).toBe(false);
        expect(failed.RenderedSQL).toBeUndefined();
        expect(JSON.stringify(failed)).not.toContain('private_message');
        expect(ReadLimits.ViewFailure(error).ErrorMessage).not.toContain('private_message');
    });

    it('retains safe refusals and typed resource failures across result copies', () => {
        const refusal = MarkClientSafeRefusal(new Error('Read access denied.'));
        expect(ReadLimits.QueryFailure({}, refusal).ErrorMessage).toBe(refusal.message);
        const failure = ReadLimits.ViewFailure(new ReadLimitError());
        expect(IsClientSafeRefusal({ ...failure })).toBe(true);
        expect(failure.ErrorMessage).toBe('Resource limit exceeded.');
    });
});
