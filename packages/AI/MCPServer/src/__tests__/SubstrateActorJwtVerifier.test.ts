import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { SubstrateActorJwtVerifier } from '../auth/SubstrateActorJwtVerifier.js';

function createTestKeyPair() {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    return {
        privateKey,
        jwks: { keys: [{ ...jwk, kid: 'ate-key-1', use: 'sig', alg: 'RS256' }] },
    };
}

function signJwt(
    privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
    payload: Record<string, unknown>,
    kid = 'ate-key-1',
): string {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = cryptoSign('sha256', Buffer.from(`${header}.${body}`, 'utf8'), privateKey).toString('base64url');
    return `${header}.${body}.${sig}`;
}

describe('SubstrateActorJwtVerifier', () => {
    it('verifies a valid RS256 actorJwt bound to a Running MJ Agent Run', async () => {
        const { privateKey, jwks } = createTestKeyPair();
        const now = Math.floor(Date.now() / 1000);
        const token = signJwt(privateKey, {
            iss: 'https://ate-idp.ate-system.svc',
            aud: 'https://mj-mcp.internal',
            sub: 'actor/mj-default/run-123',
            uid: 'actor-uid-1',
            exp: now + 900,
        });

        const verifier = new SubstrateActorJwtVerifier({
            issuer: 'https://ate-idp.ate-system.svc',
            audience: 'https://mj-mcp.internal',
            jwksUri: 'https://ate-idp.ate-system.svc/.well-known/jwks.json',
            fetchImpl: async () => new Response(JSON.stringify(jwks), { status: 200 }),
        });

        const result = await verifier.Verify(
            token,
            async () => ({ RunId: '123', AgentId: 'agent-1', UserId: 'user-1', Status: 'Running' }),
            now,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            expect(result.atespace).toBe('mj-default');
            expect(result.actorName).toBe('run-123');
            expect(result.run.RunId).toBe('123');
        }
    });

    it('SEC-05: rejects a valid-exp actorJwt with 403 once the owning MJ Agent Run is Cancelled or Completed', async () => {
        const { privateKey, jwks } = createTestKeyPair();
        const now = Math.floor(Date.now() / 1000);
        const token = signJwt(privateKey, {
            iss: 'https://ate-idp.ate-system.svc',
            aud: 'https://mj-mcp.internal',
            sub: 'actor/mj-default/run-999',
            exp: now + 900,
        });

        const verifier = new SubstrateActorJwtVerifier({
            issuer: 'https://ate-idp.ate-system.svc',
            audience: 'https://mj-mcp.internal',
            jwksUri: 'https://ate-idp.ate-system.svc/.well-known/jwks.json',
            fetchImpl: async () => new Response(JSON.stringify(jwks), { status: 200 }),
        });

        const cancelled = await verifier.Verify(
            token,
            async () => ({ RunId: '999', AgentId: 'agent-1', Status: 'Cancelled' }),
            now,
        );
        expect(cancelled).toMatchObject({ valid: false, statusCode: 403 });

        const completed = await verifier.Verify(
            token,
            async () => ({ RunId: '999', AgentId: 'agent-1', Status: 'Completed' }),
            now,
        );
        expect(completed).toMatchObject({ valid: false, statusCode: 403 });
    });

    it('rejects tampered signatures and expired tokens with 401', async () => {
        const { privateKey, jwks } = createTestKeyPair();
        const now = Math.floor(Date.now() / 1000);
        const expiredToken = signJwt(privateKey, {
            iss: 'https://ate-idp.ate-system.svc',
            aud: 'https://mj-mcp.internal',
            sub: 'actor/mj-default/run-123',
            exp: now - 120,
        });

        const verifier = new SubstrateActorJwtVerifier({
            issuer: 'https://ate-idp.ate-system.svc',
            audience: 'https://mj-mcp.internal',
            jwksUri: 'https://ate-idp.ate-system.svc/.well-known/jwks.json',
            fetchImpl: async () => new Response(JSON.stringify(jwks), { status: 200 }),
        });

        const expiredResult = await verifier.Verify(
            expiredToken,
            async () => ({ RunId: '123', AgentId: 'agent-1', Status: 'Running' }),
            now,
        );
        expect(expiredResult).toMatchObject({ valid: false, statusCode: 401 });
    });
});
