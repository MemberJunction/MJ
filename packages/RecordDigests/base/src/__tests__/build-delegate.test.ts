import { describe, expect, it } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { UserInfo } from '@memberjunction/core';
import {
    BaseRecordDigestBuildDelegate,
    ResolveRecordDigestBuildDelegate,
    type DigestBuildAuthDecision,
    type RecordDigestBuildAuthContext,
} from '../build-delegate.js';

@RegisterClass(BaseRecordDigestBuildDelegate, 'BaseTest: Custom Digest Entity')
class CustomEntityBuildDelegate extends BaseRecordDigestBuildDelegate {
    public override async CanBuild(
        _context: RecordDigestBuildAuthContext,
        _user: UserInfo,
    ): Promise<DigestBuildAuthDecision> {
        return 'Allow';
    }
}
void CustomEntityBuildDelegate;

describe('BaseRecordDigestBuildDelegate & ResolveRecordDigestBuildDelegate', () => {
    it('returns null for empty or whitespace entity names', () => {
        expect(ResolveRecordDigestBuildDelegate('')).toBeNull();
        expect(ResolveRecordDigestBuildDelegate('   ')).toBeNull();
    });

    it('returns null for an entity with no registered build delegate', () => {
        expect(ResolveRecordDigestBuildDelegate('BaseTest: Unregistered Entity')).toBeNull();
    });

    it('resolves a registered delegate strictly by TargetEntityName (trimmed)', async () => {
        const delegate = ResolveRecordDigestBuildDelegate('  BaseTest: Custom Digest Entity  ');
        expect(delegate).toBeInstanceOf(CustomEntityBuildDelegate);
        const decision = await delegate!.CanBuild({} as RecordDigestBuildAuthContext, {} as UserInfo);
        expect(decision).toBe('Allow');
    });
});
