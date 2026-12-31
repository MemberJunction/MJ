import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSchema, parse, validate } from 'graphql';
import { describe, expect, it, vi } from 'vitest';
import { CreateOperationLimitRules } from '../apolloServer/OperationLimits.js';
import { PrepareSubscriptionOperation } from '../SubscriptionOperation.js';

vi.mock('../auth/impersonationGuard.js', () => ({
    ValidateImpersonationWebSocketSubscribe: vi.fn().mockResolvedValue(undefined),
}));

const harnessSource = readFileSync(
    fileURLToPath(new URL('../../../../scripts/security/live-security-verification.mjs', import.meta.url)),
    'utf8',
);

const testSchema = buildSchema(`
    input RunViewInput { EntityName: String MaxRows: Int }
    type RunViewOutput { Success: Boolean }
    type StatusUpdate { message: String date: String sessionId: String }
    type Query { RunDynamicView(input: RunViewInput): RunViewOutput }
    type Subscription { statusUpdates(sessionId: String!): StatusUpdate }
`);

describe('live-security-verification.mjs GraphQL probe documents', () => {
    it('builds a non-introspection deep nested field query that triggers OPERATION_LIMIT_EXCEEDED', () => {
        expect(harnessSource).not.toContain('__schema { types {');
        let inner = '__typename';
        for (let i = 19; i >= 1; i--) {
            inner = `f${i} { ${inner} }`;
        }
        const deepQuery = `query DeepCheck { RunDynamicView(input: { EntityName: "MJ: Entities", MaxRows: 1 }) { ${inner} } }`;
        const errors = validate(testSchema, parse(deepQuery), CreateOperationLimitRules());
        expect(errors.some((e) => e.extensions?.code === 'OPERATION_LIMIT_EXCEEDED')).toBe(true);
    });

    it('subscribes to the real statusUpdates field and passes PrepareSubscriptionOperation', async () => {
        const match = harnessSource.match(/subscription \{ statusUpdates\(sessionId: "[^"]+"\) \{[^}]+\} \}/);
        expect(match, 'live harness must subscribe to statusUpdates').not.toBeNull();
        const result = await PrepareSubscriptionOperation({
            Schema: testSchema,
            Query: match![0],
            UserPayload: { email: 'user@example.org', userRecord: { ID: 'u-1' }, sessionId: 'security-verification-session' },
        });
        expect(Array.isArray(result)).toBe(false);
    });
});
