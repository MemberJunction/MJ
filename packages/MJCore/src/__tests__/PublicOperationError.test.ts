import { describe, expect, it } from 'vitest';
import { MarkClientSafeRefusal } from '../generic/entityInfo';
import { ResolvePublicOperationError } from '../generic/PublicOperationError';

describe('ResolvePublicOperationError', () => {
    it.each(['View', 'Query', 'Other'] as const)('discards driver data on %s failures', Operation => {
        const error = Object.assign(new Error('FORBIDDEN: database detail'), { detail: 'private' });
        const result = ResolvePublicOperationError({ Operation, Error: error });
        expect(result.Code).toBe(Operation === 'Other' ? 'OPERATION_FAILED' : Operation.toUpperCase() + '_EXECUTION_FAILED');
        expect(JSON.stringify(result)).not.toMatch(/private|database detail/);
    });
    it.each(['ENCRYPTION_KEY_UNAVAILABLE', 'RESOURCE_LIMIT_EXCEEDED'] as const)('maps %s without diagnostics', Code => {
        const error = Object.assign(new Error('private'), { Code });
        expect(ResolvePublicOperationError({ Operation: 'Query', Error: error })).toEqual({ Code, Message: expect.not.stringContaining('private') });
        const refusal = { Code: 'FORBIDDEN', Message: 'Denied' } as const;
        expect(ResolvePublicOperationError({ Operation: 'Query', Error: error, Refusal: refusal })).toEqual(refusal);
    });
    it('preserves explicitly marked refusals', () => {
        expect(ResolvePublicOperationError({ Operation: 'View', Error: MarkClientSafeRefusal(new Error('Denied')) }))
            .toEqual({ Code: 'FORBIDDEN', Message: 'Denied' });
    });
});
