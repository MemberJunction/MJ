/**
 * Encrypted fields whose plaintext never leaves the server.
 *
 * `EntityField.AllowDecryptInAPI` is a row in the database, so anyone who can write that row (a
 * metadata edit, a sync, a direct SQL statement) can turn it on. For the fields below that must not
 * be enough: they hold credentials, tokens and other secrets that only server-side code uses.
 * {@link EntityFieldInfo} consults this list when it is built, so every reader of the flags sees the
 * locked values whatever the row says. Server-side reads are unaffected and still decrypt.
 *
 * Add a field here when its value is a secret no user ever needs to read back. A field a person
 * legitimately reads (an encrypted message body, a tax ID) does not belong here; its row decides.
 */
const PROTECTED_ENCRYPTED_FIELDS: Readonly<Record<string, readonly string[]>> = {
    'MJ: Credentials': ['Values'],
    'MJ: Company Integrations': ['AccessToken', 'RefreshToken', 'APIKey', 'ClientSecret'],
    'MJ: User Connected Account Tokens': ['EncryptedTokenJSON'],
    'MJ: MCP Servers': ['OAuthClientSecretEncrypted'],
    'MJ: MCP Server Connections': ['EnvironmentVars'],
    'MJ: O Auth Client Registrations': ['ClientSecretEncrypted', 'RegistrationAccessToken', 'RegistrationResponse'],
    'MJ: Communication Endpoint Principals': ['VerificationCodeHash'],
    'MJ: Communication Subscriptions': ['ClientStateHash'],
};

const protectedFieldsByEntity: ReadonlyMap<string, ReadonlySet<string>> = new Map(
    Object.entries(PROTECTED_ENCRYPTED_FIELDS).map(([entity, fields]) => [
        entity.toLowerCase(),
        new Set(fields.map((field) => field.toLowerCase())),
    ])
);

/**
 * True when `fieldName` on `entityName` is a secret that no API may return decrypted. Names are
 * matched trimmed and ignoring case.
 */
export function IsProtectedEncryptedField(entityName: string | null | undefined, fieldName: string | null | undefined): boolean {
    if (!entityName || !fieldName) {
        return false;
    }
    const fields = protectedFieldsByEntity.get(entityName.trim().toLowerCase());
    return fields !== undefined && fields.has(fieldName.trim().toLowerCase());
}
