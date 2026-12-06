import crypto from 'node:crypto';
import {
    type ConnectedAccountAuthFlow,
    type ConnectedAccountFieldSchema,
    ValidateConnectedAccountOAuthUrl,
} from '@memberjunction/core-entities';
import type { VerifiedOAuthProfile } from './UserConnectedAccountOAuthStore.js';

/** 32 bytes (256 bits) of CSPRNG entropy for PKCE code_verifier per RFC 7636 §4.1. */
const PKCE_VERIFIER_BYTE_LENGTH = 32;
/** Maximum character length permitted for any single user-supplied API key / PAT form input field. */
const MAX_SECRET_FIELD_LENGTH = 4096;
/** Basic structural email check for user-supplied email fields in `FieldSchemaJSON`. */
const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type OAuthJsonObject = Record<string, unknown>;

/** Typed HTTP error carrying explicit status & machine code so routes never match error-message substrings. */
export class ConnectedAccountOAuthError extends Error {
    public readonly HttpStatus: number;
    public readonly ErrorCode: string;

    constructor(httpStatus: number, errorCode: string, message: string) {
        super(message);
        this.name = 'ConnectedAccountOAuthError';
        this.HttpStatus = httpStatus;
        this.ErrorCode = errorCode;
    }
}

/** Generates a cryptographic RFC 7636 PKCE `S256` verifier/challenge pair. */
export function GeneratePkcePair(): { CodeVerifier: string; CodeChallenge: string } {
    const codeVerifier = crypto.randomBytes(PKCE_VERIFIER_BYTE_LENGTH).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    return { CodeVerifier: codeVerifier, CodeChallenge: codeChallenge };
}

/** Returns true when the given account type uses an OAuth2 authorization-code flow. */
export function IsOAuthFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'OAuth2 PKCE' || authFlow === 'OAuth2';
}

/** Returns true when the given account type collects user-supplied API keys or personal access tokens. */
export function IsSecretFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'API Key' || authFlow === 'Personal Access Token';
}

/** Reads a dotted (or `+`-concatenated) string path from a JSON response object. */
export function ReadNestedString(source: OAuthJsonObject | null | undefined, dottedPath: string): string | null {
    if (!source || !dottedPath) {
        return null;
    }
    if (dottedPath.includes('+')) {
        const joined = dottedPath
            .split('+')
            .map((part) => ReadNestedString(source, part.trim()))
            .filter((val): val is string => Boolean(val))
            .join(' ')
            .trim();
        return joined || null;
    }
    let current: unknown = source;
    for (const segment of dottedPath.split('.')) {
        if (!current || typeof current !== 'object' || !(segment in current)) {
            return null;
        }
        current = (current as OAuthJsonObject)[segment];
    }
    if (typeof current === 'string') {
        const trimmed = current.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (typeof current === 'number' && Number.isFinite(current)) {
        return String(current);
    }
    return null;
}

/** Reads the first non-empty string value from an ordered candidate list across primary & secondary JSON objects. */
export function ReadFirstMappedValue(
    candidates: readonly string[] | undefined,
    primary: OAuthJsonObject | null,
    secondary: OAuthJsonObject | null
): string | null {
    if (!candidates || candidates.length === 0) {
        return null;
    }
    for (const path of candidates) {
        const fromPrimary = ReadNestedString(primary, path);
        if (fromPrimary) {
            return fromPrimary;
        }
        const fromSecondary = ReadNestedString(secondary, path);
        if (fromSecondary) {
            return fromSecondary;
        }
    }
    return null;
}

/**
 * Interpolates strictly `{tenantId}` placeholders inside an OAuth endpoint URL template with URI-encoded values.
 * Deliberately refuses `{accessToken}` or arbitrary placeholders so secrets never enter URLs or access logs.
 */
export function InterpolateTenantUrlTemplate(template: string, tenantId: string): string {
    return template.replace(/\{tenantId\}/g, encodeURIComponent(tenantId));
}

/**
 * Validates user-supplied non-OAuth secret fields strictly against `FieldSchemaJSON`,
 * rejecting unknown keys, missing required fields, malformed emails/URLs, and oversized values,
 * and assigning a random opaque fallback `ExternalAccountID` (never derived from secret hashes).
 */
export function ValidateSecretAccountFields(
    typeName: string,
    schema: ConnectedAccountFieldSchema,
    rawFields: Readonly<Record<string, string>>
): {
    PrimarySecret: string;
    SecretPayload: Record<string, string>;
    Profile: VerifiedOAuthProfile;
} {
    const allowedNames = new Set(schema.fields.map((f) => f.name));
    for (const suppliedKey of Object.keys(rawFields)) {
        if (!allowedNames.has(suppliedKey)) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Unknown field '${suppliedKey}' for connected account type '${typeName}'.`
            );
        }
    }

    const secretFieldSet = new Set(
        schema.secretFields && schema.secretFields.length > 0
            ? schema.secretFields
            : schema.fields.filter((f) => f.type === 'password').map((f) => f.name)
    );

    const secretPayload: Record<string, string> = {};
    let externalAccountId: string | null = null;
    let externalEmail: string | null = null;
    let displayName: string | null = null;
    let tenantId: string | null = null;

    for (const def of schema.fields) {
        const rawVal = rawFields[def.name];
        const val = typeof rawVal === 'string' ? rawVal.trim() : '';
        if (def.required && !val) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Field '${def.label || def.name}' is required.`
            );
        }
        if (val.length > MAX_SECRET_FIELD_LENGTH) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Field '${def.label || def.name}' exceeds maximum allowed length.`
            );
        }
        if (!val) {
            continue;
        }
        if (def.type === 'email' && !BASIC_EMAIL_REGEX.test(val)) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Field '${def.label || def.name}' must be a valid email address.`
            );
        }
        if (def.type === 'url') {
            const urlErr = ValidateConnectedAccountOAuthUrl(val, def.label || def.name);
            if (urlErr) {
                throw new ConnectedAccountOAuthError(400, 'validation_failed', urlErr);
            }
        }
        if (secretFieldSet.has(def.name)) {
            secretPayload[def.name] = val;
        }
        if (def.isExternalAccountId && !externalAccountId) {
            externalAccountId = val;
        }
        if (def.isExternalEmail && !externalEmail) {
            externalEmail = val;
        }
        if (def.isDisplayName && !displayName) {
            displayName = val;
        }
        if (def.isTenantId && !tenantId) {
            tenantId = val;
        }
    }

    const primarySecret =
        secretPayload['access_token'] ??
        secretPayload['api_key'] ??
        secretPayload['token'] ??
        Object.values(secretPayload)[0] ??
        '';
    if (!primarySecret) {
        throw new ConnectedAccountOAuthError(
            400,
            'validation_failed',
            `At least one secret credential value is required to connect '${typeName}'.`
        );
    }

    const resolvedExternalId = externalAccountId || externalEmail || displayName || `secret-${crypto.randomUUID()}`;

    return {
        PrimarySecret: primarySecret,
        SecretPayload: secretPayload,
        Profile: {
            ExternalAccountId: resolvedExternalId,
            ExternalEmail: externalEmail,
            DisplayName: displayName || externalEmail || typeName,
            TenantId: tenantId,
        },
    };
}
