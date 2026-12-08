/**
 * @fileoverview Self-contained OAuth client registrations.
 *
 * A dynamically registered client (RFC 7591) normally lives in a table the server keeps. Here the
 * client ID carries the registration itself, signed with a key only the server has, so the server
 * stores nothing: a registration survives a restart or redeploy, is recognized by every instance
 * that shares the key, and the unauthenticated registration endpoint cannot fill up any store.
 *
 * What is given up is revoking one registration. A registration grants nothing by itself (signing
 * in and PKCE are still required), so access is revoked per user instead. Changing the key
 * invalidates every registration at once.
 *
 * @module @memberjunction/ai-mcp-server/auth/SignedClientRegistration
 */

import * as crypto from 'crypto';

/** What a signed client ID carries: the parts of a registration the server acts on later. */
export interface SignedClientRegistration {
  /** The redirect URIs the client registered. Only these may receive an authorization code. */
  RedirectUris: string[];
  /** The name the client gave itself, shortened to {@link MAX_CLIENT_NAME_LENGTH}. */
  ClientName?: string;
  /** The OAuth grant types the client asked for. */
  GrantTypes: string[];
  /** How the client authenticates at the token endpoint. */
  TokenEndpointAuthMethod: string;
  /** When the client registered (ms since the epoch, whole seconds). */
  IssuedAtMs: number;
}

/** The compact JSON a signed client ID holds. Short keys keep the ID short. */
interface EncodedRegistration {
  r: string[];
  n?: string;
  g?: string | string[];
  m?: string;
  t: number;
}

const PREFIX = 'mcp1.';
const SIGNATURE_BYTES = 16; // a 128-bit truncated HMAC-SHA256
const MAX_CLIENT_NAME_LENGTH = 64; // the name is only shown on the sign-in page; longer ones would lengthen every request that carries the ID
const DEFAULT_GRANT_TYPES = ['authorization_code'];
const DEFAULT_AUTH_METHOD = 'client_secret_basic';

/** Single-letter codes for the values nearly every client sends, to keep the ID short. */
const GRANT_TYPE_CODES: Record<string, string> = { authorization_code: 'a', refresh_token: 'r' };
const AUTH_METHOD_CODES: Record<string, string> = { client_secret_post: 'p', none: 'n' };

/** A client ID longer than this is refused, when registering and when presented. */
export const MAX_SIGNED_CLIENT_ID_LENGTH = 2048;

/** Thrown when a registration is too large to carry in a client ID. */
export class ClientRegistrationTooLargeError extends Error {
  constructor(length: number) {
    super(`The registration needs a client ID of ${length} characters; the limit is ${MAX_SIGNED_CLIENT_ID_LENGTH}. Register fewer or shorter redirect URIs.`);
    this.name = 'ClientRegistrationTooLargeError';
  }
}

/**
 * Issues and reads signed client IDs, and derives each one's client secret.
 *
 * Both keys are derived from the server's secret with a purpose label, so a client ID can never
 * be mistaken for one of the access tokens the same secret signs, or the other way round.
 */
export class ClientRegistrationSigner {
  private readonly idKey: Buffer;
  private readonly secretKey: Buffer;

  /** @param signingSecret - The server's secret. Every instance that shares it accepts the same client IDs. */
  constructor(signingSecret: string) {
    this.idKey = deriveKey(signingSecret, 'mj-mcp-client-registration:v1');
    this.secretKey = deriveKey(signingSecret, 'mj-mcp-client-secret:v1');
  }

  /** Whether a client ID has the shape of a signed one. Says nothing about whether it is genuine. */
  public static LooksSigned(clientId: string): boolean {
    return clientId.startsWith(PREFIX);
  }

  /**
   * Builds the client ID for a registration.
   * @throws ClientRegistrationTooLargeError when the ID would exceed {@link MAX_SIGNED_CLIENT_ID_LENGTH}
   */
  public Encode(registration: SignedClientRegistration): string {
    const encoded: EncodedRegistration = {
      r: registration.RedirectUris,
      n: registration.ClientName?.slice(0, MAX_CLIENT_NAME_LENGTH) || undefined,
      g: encodeGrantTypes(registration.GrantTypes),
      m: encodeAuthMethod(registration.TokenEndpointAuthMethod),
      t: Math.floor(registration.IssuedAtMs / 1000),
    };
    const body = PREFIX + Buffer.from(JSON.stringify(encoded), 'utf8').toString('base64url');
    const clientId = `${body}.${this.sign(body)}`;
    if (clientId.length > MAX_SIGNED_CLIENT_ID_LENGTH) {
      throw new ClientRegistrationTooLargeError(clientId.length);
    }
    return clientId;
  }

  /**
   * Reads a registration back out of a client ID.
   * @returns undefined when the ID was not issued with this key, was altered, or is malformed
   */
  public Decode(clientId: string): SignedClientRegistration | undefined {
    if (!ClientRegistrationSigner.LooksSigned(clientId) || clientId.length > MAX_SIGNED_CLIENT_ID_LENGTH) {
      return undefined;
    }
    const separator = clientId.lastIndexOf('.');
    const body = clientId.slice(0, separator);
    const signature = clientId.slice(separator + 1);
    if (body.length <= PREFIX.length || !constantTimeEquals(signature, this.sign(body))) {
      return undefined;
    }
    // Only a body this server signed is parsed.
    return parseRegistration(body.slice(PREFIX.length));
  }

  /** The client secret that belongs to a client ID. Stable for as long as the key is. */
  public SecretFor(clientId: string): string {
    return crypto.createHmac('sha256', this.secretKey).update(clientId).digest('base64url');
  }

  private sign(body: string): string {
    return crypto.createHmac('sha256', this.idKey).update(body).digest().subarray(0, SIGNATURE_BYTES).toString('base64url');
  }
}

function deriveKey(signingSecret: string, purpose: string): Buffer {
  return crypto.createHmac('sha256', signingSecret).update(purpose).digest();
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(Uint8Array.from(left), Uint8Array.from(right));
}

/** Grant types as a string of codes when every one has a code; undefined for the default set. */
function encodeGrantTypes(grantTypes: string[]): string | string[] | undefined {
  if (grantTypes.length === DEFAULT_GRANT_TYPES.length && grantTypes.every((g, i) => g === DEFAULT_GRANT_TYPES[i])) {
    return undefined;
  }
  return grantTypes.every((g) => Object.hasOwn(GRANT_TYPE_CODES, g))
    ? grantTypes.map((g) => GRANT_TYPE_CODES[g]).join('')
    : grantTypes;
}

function decodeGrantTypes(encoded: string | string[] | undefined): string[] {
  if (encoded === undefined) {
    return [...DEFAULT_GRANT_TYPES];
  }
  if (Array.isArray(encoded)) {
    return encoded;
  }
  const byCode = Object.fromEntries(Object.entries(GRANT_TYPE_CODES).map(([name, code]) => [code, name]));
  return [...encoded].map((code) => (Object.hasOwn(byCode, code) ? byCode[code] : code));
}

function encodeAuthMethod(method: string): string | undefined {
  if (method === DEFAULT_AUTH_METHOD) {
    return undefined;
  }
  return Object.hasOwn(AUTH_METHOD_CODES, method) ? AUTH_METHOD_CODES[method] : method;
}

function decodeAuthMethod(encoded: string | undefined): string {
  if (encoded === undefined) {
    return DEFAULT_AUTH_METHOD;
  }
  return Object.entries(AUTH_METHOD_CODES).find(([, code]) => code === encoded)?.[0] ?? encoded;
}

function isStringArray(value: string | string[] | undefined): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Parses the payload of a verified client ID. Undefined when it is not a registration this code wrote. */
function parseRegistration(payload: string): SignedClientRegistration | undefined {
  let encoded: Partial<EncodedRegistration>;
  try {
    encoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<EncodedRegistration>;
  } catch {
    return undefined;
  }
  if (!encoded || !isStringArray(encoded.r) || encoded.r.length === 0 || typeof encoded.t !== 'number') {
    return undefined;
  }
  if (encoded.g !== undefined && typeof encoded.g !== 'string' && !isStringArray(encoded.g)) {
    return undefined;
  }
  return {
    RedirectUris: encoded.r,
    ClientName: typeof encoded.n === 'string' ? encoded.n : undefined,
    GrantTypes: decodeGrantTypes(encoded.g),
    TokenEndpointAuthMethod: decodeAuthMethod(typeof encoded.m === 'string' ? encoded.m : undefined),
    IssuedAtMs: encoded.t * 1000,
  };
}
