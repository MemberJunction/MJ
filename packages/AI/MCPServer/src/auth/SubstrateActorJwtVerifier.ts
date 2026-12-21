import { createPublicKey, verify as cryptoVerify, JsonWebKey } from 'node:crypto';

/** Configuration for verifying Agent Substrate `actorJwt` tokens issued by `ate-idp-server`. */
export interface SubstrateActorJwtConfig {
    /** Expected `iss` claim (e.g. `process.env.SUBSTRATE_ACTOR_JWT_ISSUER`). */
    Issuer: string;
    /** Expected `aud` claim (e.g. MJ MCPServer URL). */
    Audience: string;
    /** JWKS endpoint URL (e.g. `process.env.SUBSTRATE_IDP_JWKS_URI`). */
    JwksUri: string;
    /** Optional fetch override for unit tests. */
    FetchImpl?: typeof fetch;
    /** Optional clock skew tolerance in seconds (defaults to 30). */
    ClockSkewSeconds?: number;
}

/** Active MJ Agent Run binding resolved for a Substrate actor. */
export interface SubstrateActorRunLookupResult {
    RunId: string;
    AgentId: string;
    UserId?: string;
    Status: 'Running' | 'Suspended' | 'Completed' | 'Failed' | 'Cancelled';
}

/** Callback resolving `(atespace, actorName)` to its MJ Agent Run state. */
export type SubstrateActorRunResolver = (
    atespace: string,
    actorName: string,
) => Promise<SubstrateActorRunLookupResult | null> | SubstrateActorRunLookupResult | null;

/** Result of verifying a Substrate `actorJwt`. */
export type SubstrateActorJwtVerifyResult =
    | {
          Valid: true;
          Atespace: string;
          ActorName: string;
          ActorUid?: string;
          Run: SubstrateActorRunLookupResult;
      }
    | {
          Valid: false;
          StatusCode: 401 | 403;
          Reason: string;
      };

interface JwtHeader {
    alg?: string;
    kid?: string;
    typ?: string;
}

interface JwtPayload {
    iss?: string;
    sub?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    uid?: string;
}

interface JwkWithKid extends JsonWebKey {
    kid?: string;
    alg?: string;
    use?: string;
}

/**
 * Verifies Agent Substrate `actorJwt` OIDC tokens (`ate-idp-server`) for keyless callbacks into
 * MJ's `MCPServer`.
 *
 * Enforces both cryptographic JWKS verification and **SEC-05** (active run attestation): even if a
 * JWT's cryptographic `exp` has not yet elapsed, requests from completed, failed, or cancelled
 * `MJAIAgentRun`s are rejected with `403 Forbidden`.
 */
export class SubstrateActorJwtVerifier {
    private readonly config: SubstrateActorJwtConfig;
    private readonly fetchImpl: typeof fetch;
    private readonly clockSkewSeconds: number;
    private cachedKeys: JwkWithKid[] | null = null;

    public constructor(config: SubstrateActorJwtConfig) {
        this.config = config;
        this.fetchImpl = config.FetchImpl ?? fetch;
        this.clockSkewSeconds = config.ClockSkewSeconds ?? 30;
    }

    /** Clears cached JWKS keys (e.g. after key rotation). */
    public ClearKeyCache(): void {
        this.cachedKeys = null;
    }

    /**
     * Verifies `token` against `ate-idp-server`'s JWKS and checks active run status via `resolveRun`.
     */
    public async Verify(
        token: string,
        resolveRun: SubstrateActorRunResolver,
        nowSeconds = Math.floor(Date.now() / 1000),
    ): Promise<SubstrateActorJwtVerifyResult> {
        const parts = token.split('.');
        if (parts.length !== 3) {
            return { Valid: false, StatusCode: 401, Reason: 'Malformed JWT structure.' };
        }

        const [encodedHeader, encodedPayload, encodedSignature] = parts;
        let header: JwtHeader;
        let payload: JwtPayload;
        try {
            header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as JwtHeader;
            payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as JwtPayload;
        } catch {
            return { Valid: false, StatusCode: 401, Reason: 'Invalid JWT base64url JSON.' };
        }

        if (header.alg !== 'RS256' && header.alg !== 'ES256') {
            return { Valid: false, StatusCode: 401, Reason: `Unsupported JWT alg '${header.alg ?? ''}'.` };
        }

        const jwk = await this.findSigningKey(header.kid);
        if (!jwk) {
            return { Valid: false, StatusCode: 401, Reason: `Unknown JWKS signing key '${header.kid ?? ''}'.` };
        }

        const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8');
        const signature = Buffer.from(encodedSignature, 'base64url');
        const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
        const verifyOptions = header.alg === 'ES256' ? { dsaEncoding: 'ieee-p1363' as const } : undefined;
        const signatureValid = cryptoVerify(
            'sha256',
            signingInput,
            verifyOptions ? { key: publicKey, ...verifyOptions } : publicKey,
            signature,
        );
        if (!signatureValid) {
            return { Valid: false, StatusCode: 401, Reason: 'JWT signature verification failed.' };
        }

        if (payload.iss !== this.config.Issuer) {
            return { Valid: false, StatusCode: 401, Reason: `JWT issuer mismatch: '${payload.iss ?? ''}'.` };
        }

        const audiences = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
        if (!audiences.includes(this.config.Audience)) {
            return { Valid: false, StatusCode: 401, Reason: 'JWT audience mismatch.' };
        }

        if (typeof payload.exp !== 'number' || payload.exp + this.clockSkewSeconds < nowSeconds) {
            return { Valid: false, StatusCode: 401, Reason: 'JWT has expired.' };
        }
        if (typeof payload.nbf === 'number' && payload.nbf - this.clockSkewSeconds > nowSeconds) {
            return { Valid: false, StatusCode: 401, Reason: 'JWT is not yet valid.' };
        }

        const subMatch = /^actor\/([^/]+)\/([^/]+)$/.exec(payload.sub ?? '');
        if (!subMatch) {
            return { Valid: false, StatusCode: 401, Reason: `Invalid Substrate actor subject '${payload.sub ?? ''}'.` };
        }

        const [, atespace, actorName] = subMatch;
        const run = await resolveRun(atespace, actorName);
        if (!run) {
            return {
                Valid: false,
                StatusCode: 403,
                Reason: `No MJ Agent Run bound to actor '${atespace}/${actorName}'.`,
            };
        }
        if (run.Status !== 'Running') {
            return {
                Valid: false,
                StatusCode: 403,
                Reason: `Actor '${atespace}/${actorName}' run '${run.RunId}' is '${run.Status}', not 'Running'.`,
            };
        }

        return {
            Valid: true,
            Atespace: atespace,
            ActorName: actorName,
            ActorUid: payload.uid,
            Run: run,
        };
    }

    private async findSigningKey(kid: string | undefined): Promise<JwkWithKid | null> {
        let keys = await this.loadKeys(false);
        let match = this.selectKey(keys, kid);
        if (!match) {
            // Refresh once in case ate-idp-server rotated signing keys.
            keys = await this.loadKeys(true);
            match = this.selectKey(keys, kid);
        }
        return match;
    }

    private selectKey(keys: JwkWithKid[], kid: string | undefined): JwkWithKid | null {
        if (kid) {
            return keys.find((k) => k.kid === kid) ?? null;
        }
        return keys[0] ?? null;
    }

    private async loadKeys(forceRefresh: boolean): Promise<JwkWithKid[]> {
        if (this.cachedKeys && !forceRefresh) {
            return this.cachedKeys;
        }
        const response = await this.fetchImpl(this.config.JwksUri);
        if (!response.ok) {
            throw new Error(`Failed to fetch Substrate JWKS from ${this.config.JwksUri}: ${response.status}`);
        }
        const doc = (await response.json()) as { keys?: JwkWithKid[] };
        this.cachedKeys = Array.isArray(doc.keys) ? doc.keys : [];
        return this.cachedKeys;
    }
}
