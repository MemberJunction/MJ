import 'reflect-metadata';
import { expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { RSUResolver } from '../resolvers/RSUResolver.js';
import type { AppContext } from '../types.js';

vi.mock('node:fs', async importOriginal => ({
    ...await importOriginal<typeof import('node:fs')>(),
    existsSync: vi.fn(() => true),
    readFileSync: vi.fn(() => 'first\nlast'),
}));
vi.mock('@memberjunction/schema-engine', () => ({ RuntimeSchemaManager: {} }));

it('requires administrative access for status, queue and logs before reading server state', () => {
    const resolver = new RSUResolver();
    const context = { userPayload: { userRecord: { ID: 'user', Type: 'User' } } } as AppContext;
    vi.clearAllMocks();
    expect(() => resolver.RuntimeSchemaUpdateStatus(context)).toThrow('Administrative access required');
    expect(() => resolver.RuntimeSchemaUpdateQueueStatus(context)).toThrow('Administrative access required');
    expect(() => resolver.RuntimeSchemaUpdateLogTail(1, context)).toThrow('Administrative access required');
    expect(existsSync).not.toHaveBeenCalled();
    expect(readFileSync).not.toHaveBeenCalled();
    context.userPayload.userRecord = { ID: 'owner', Type: 'Owner' };
    expect(resolver.RuntimeSchemaUpdateLogTail(1, context)).toEqual(['last']);
});
