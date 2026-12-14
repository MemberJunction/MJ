import { afterEach, describe, expect, it } from 'vitest';
import { ClearAllDataHooks, GetDataHooks, ReadHooksApplyTo, RunViewParams, RunViewResult } from '@memberjunction/core';
import { BaseServerMiddleware, RegisterMiddlewareDataHooks } from '../middleware/BaseServerMiddleware.js';

class PassThroughMiddleware extends BaseServerMiddleware {
    get Label(): string { return 'test:pass-through'; }
}

class ReadFilterMiddleware extends BaseServerMiddleware {
    get Label(): string { return 'test:read-filter'; }
    override PostRunView(_params: RunViewParams, results: RunViewResult): RunViewResult {
        return { ...results, Results: [] };
    }
}

class ArrowReadFilterMiddleware extends BaseServerMiddleware {
    get Label(): string { return 'test:arrow-read-filter'; }
    PostRunView = (_params: RunViewParams, results: RunViewResult): RunViewResult => results;
}

describe('RegisterMiddlewareDataHooks', () => {
    afterEach(() => ClearAllDataHooks());

    it('does not register a PostRunView hook for middleware that keeps the base pass-through', () => {
        RegisterMiddlewareDataHooks(new PassThroughMiddleware());

        expect(GetDataHooks('PostRunView')).toHaveLength(0);
        expect(GetDataHooks('PreRunView')).toHaveLength(1);
        expect(GetDataHooks('PreSave')).toHaveLength(1);
        expect(ReadHooksApplyTo('Any Entity')).toBe(false);
    });

    it('registers a PostRunView hook for middleware that overrides it', () => {
        RegisterMiddlewareDataHooks(new ReadFilterMiddleware());

        expect(GetDataHooks('PostRunView')).toHaveLength(1);
        expect(ReadHooksApplyTo('Any Entity')).toBe(true);
    });

    it('registers a PostRunView hook declared as an instance property', () => {
        RegisterMiddlewareDataHooks(new ArrowReadFilterMiddleware());

        expect(GetDataHooks('PostRunView')).toHaveLength(1);
    });
});
