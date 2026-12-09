/**
 * The `@memberjunction/server/messaging-bot-operations` subpath loads without the server config, so
 * tools that only register the operations do not need an `mj.config.cjs`.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => {
    throw new Error('The server config was loaded.');
});
vi.mock('../apiRoot.js', () => {
    throw new Error('The API root was loaded.');
});

describe('MessagingBotOperations module', () => {
    it('loads without the server config or the API root', async () => {
        const operations = await import('../operations/MessagingBotOperations.js');
        expect(typeof operations.LoadMessagingBotOperations).toBe('function');
    });
});
