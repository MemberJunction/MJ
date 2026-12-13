import { describe, expect, it } from 'vitest';

describe('MessagingAppOperations subpath import', () => {
    it('loads without server config and exports LoadMessagingAppOperations', async () => {
        const operations = await import('../operations/MessagingAppOperations.js');
        expect(typeof operations.LoadMessagingAppOperations).toBe('function');
    });
});
