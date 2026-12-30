import { expect, it } from 'vitest';
import { ResolveComponentExecutionMode } from '../lib/sandbox/component-execution-policy';

it('requires an explicit request and both host decisions', () => {
    const approved = { Approved: true, AllowInRealm: true };
    expect(ResolveComponentExecutionMode('in-realm', approved)).toBe('in-realm');
    for (const approval of [undefined, { ...approved, Approved: false }, { ...approved, AllowInRealm: false }]) {
        expect(ResolveComponentExecutionMode('in-realm', approval)).toBe('iframe-opaque');
    }
    expect(ResolveComponentExecutionMode(undefined, approved)).toBe('iframe-opaque');
    expect(ResolveComponentExecutionMode('iframe-opaque', approved)).toBe('iframe-opaque');
    expect(Reflect.apply(ResolveComponentExecutionMode, null, ['invalid', approved])).toBe('iframe-opaque');
});
