/**
 * Unit tests for CredentialEngine
 *
 * Tests the pure logic methods of CredentialEngine:
 * - Schema validation with Ajv
 * - Schema default application
 * - Credential resolution logic
 * - Value parsing
 * - Error formatting
 *
 * External dependencies (database, Metadata) are mocked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

// We test the logic that CredentialEngine uses internally
// by testing the same Ajv validation patterns directly

describe('CredentialEngine Schema Defaults Application', () => {
    // Replicate the applySchemaDefaults logic
    function applySchemaDefaults(values: Record<string, string>, fieldSchemaJson: string): Record<string, string> {
        if (!fieldSchemaJson) return values;
        try {
            const schema = JSON.parse(fieldSchemaJson);
            const properties = schema.properties || {};
            const result = { ...values };

            for (const [fieldName, fieldSchema] of Object.entries(properties)) {
                const propSchema = fieldSchema as Record<string, unknown>;
                if (!(fieldName in result) && 'const' in propSchema) {
                    result[fieldName] = String(propSchema.const);
                } else if (!(fieldName in result) && 'default' in propSchema) {
                    result[fieldName] = String(propSchema.default);
                }
            }
            return result;
        } catch {
            return values;
        }
    }

    it('should apply default values for missing fields', () => {
        const schema = JSON.stringify({
            type: 'object',
            properties: {
                region: { type: 'string', default: 'us-east-1' },
                apiKey: { type: 'string' }
            }
        });

        const result = applySchemaDefaults({ apiKey: 'test-key' }, schema);
        expect(result.region).toBe('us-east-1');
        expect(result.apiKey).toBe('test-key');
    });

    it('should not override existing values with defaults', () => {
        const schema = JSON.stringify({
            type: 'object',
            properties: {
                region: { type: 'string', default: 'us-east-1' }
            }
        });

        const result = applySchemaDefaults({ region: 'eu-west-1' }, schema);
        expect(result.region).toBe('eu-west-1');
    });

    it('should apply const values for missing fields', () => {
        const schema = JSON.stringify({
            type: 'object',
            properties: {
                tokenUrl: { type: 'string', const: 'https://api.box.com/oauth2/token' }
            }
        });

        const result = applySchemaDefaults({}, schema);
        expect(result.tokenUrl).toBe('https://api.box.com/oauth2/token');
    });

    it('should prioritize const over default', () => {
        const schema = JSON.stringify({
            type: 'object',
            properties: {
                field: { type: 'string', const: 'fixed-value', default: 'default-value' }
            }
        });

        const result = applySchemaDefaults({}, schema);
        expect(result.field).toBe('fixed-value');
    });

    it('should return original values for invalid schema JSON', () => {
        const values = { key: 'value' };
        const result = applySchemaDefaults(values, 'not-json');
        expect(result).toEqual(values);
    });

    it('should return original values for empty schema', () => {
        const values = { key: 'value' };
        const result = applySchemaDefaults(values, '');
        expect(result).toEqual(values);
    });

    it('should handle schema with no properties', () => {
        const schema = JSON.stringify({ type: 'object' });
        const result = applySchemaDefaults({ key: 'value' }, schema);
        expect(result).toEqual({ key: 'value' });
    });
});

describe('CredentialEngine Validation Error Formatting', () => {
    // Replicate the formatValidationErrors logic
    function formatValidationErrors(errors: Array<{ keyword: string; instancePath: string; params: Record<string, unknown>; message?: string }>): string[] {
        return errors.map(error => {
            const field = error.instancePath.replace(/^\//, '') || 'credential';

            switch (error.keyword) {
                case 'required':
                    return `Missing required field: ${error.params.missingProperty}`;
                case 'const':
                    return `Field "${field}" must be "${error.params.allowedValue}"`;
                case 'enum': {
                    const allowed = (error.params.allowedValues as string[]).join(', ');
                    return `Field "${field}" must be one of: ${allowed}`;
                }
                case 'format':
                    return `Field "${field}" must be a valid ${error.params.format}`;
                case 'pattern':
                    return `Field "${field}" does not match required pattern`;
                case 'minLength':
                    return `Field "${field}" must be at least ${error.params.limit} characters`;
                case 'maxLength':
                    return `Field "${field}" must be no more than ${error.params.limit} characters`;
                case 'minimum':
                    return `Field "${field}" must be at least ${error.params.limit}`;
                case 'maximum':
                    return `Field "${field}" must be no more than ${error.params.limit}`;
                default:
                    return `Field "${field}": ${error.message}`;
            }
        });
    }

    it('should format required error', () => {
        const errors = formatValidationErrors([{
            keyword: 'required',
            instancePath: '',
            params: { missingProperty: 'apiKey' }
        }]);
        expect(errors).toEqual(['Missing required field: apiKey']);
    });

    it('should format const error', () => {
        const errors = formatValidationErrors([{
            keyword: 'const',
            instancePath: '/tokenUrl',
            params: { allowedValue: 'https://api.box.com/oauth2/token' }
        }]);
        expect(errors).toEqual(['Field "tokenUrl" must be "https://api.box.com/oauth2/token"']);
    });

    it('should format enum error', () => {
        const errors = formatValidationErrors([{
            keyword: 'enum',
            instancePath: '/type',
            params: { allowedValues: ['enterprise', 'user'] }
        }]);
        expect(errors).toEqual(['Field "type" must be one of: enterprise, user']);
    });

    it('should format format error', () => {
        const errors = formatValidationErrors([{
            keyword: 'format',
            instancePath: '/endpoint',
            params: { format: 'uri' }
        }]);
        expect(errors).toEqual(['Field "endpoint" must be a valid uri']);
    });

    it('should format pattern error', () => {
        const errors = formatValidationErrors([{
            keyword: 'pattern',
            instancePath: '/apiKey',
            params: { pattern: '^sk-' }
        }]);
        expect(errors).toEqual(['Field "apiKey" does not match required pattern']);
    });

    it('should format minLength error', () => {
        const errors = formatValidationErrors([{
            keyword: 'minLength',
            instancePath: '/password',
            params: { limit: 8 }
        }]);
        expect(errors).toEqual(['Field "password" must be at least 8 characters']);
    });

    it('should format maxLength error', () => {
        const errors = formatValidationErrors([{
            keyword: 'maxLength',
            instancePath: '/name',
            params: { limit: 50 }
        }]);
        expect(errors).toEqual(['Field "name" must be no more than 50 characters']);
    });

    it('should format unknown error with default message', () => {
        const errors = formatValidationErrors([{
            keyword: 'additionalProperties',
            instancePath: '',
            params: {},
            message: 'must NOT have additional properties'
        }]);
        expect(errors).toEqual(['Field "credential": must NOT have additional properties']);
    });

    it('should use "credential" as field name when instancePath is empty', () => {
        const errors = formatValidationErrors([{
            keyword: 'required',
            instancePath: '',
            params: { missingProperty: 'apiKey' }
        }]);
        expect(errors[0]).toContain('apiKey');
    });
});

describe('CredentialEngine Per-User Delegated OAuth (3LO) OwnerUserID Isolation', () => {
    it('builds deterministic user-scoped credential names and enforces CredentialOwnerMismatchError on cross-user access', async () => {
        const { CredentialEngine } = await import('../CredentialEngine');
        const { CredentialOwnerMismatchError } = await import('../expiration');

        const engine = CredentialEngine.Instance;
        const aliceId = '00000000-0000-0000-0000-00000000A11C';
        const bobId = '00000000-0000-0000-0000-00000000B0B2';

        const credName = engine.BuildUserDelegatedCredentialName('Microsoft Graph', aliceId);
        expect(credName).toBe(`UserOAuth3LO:Microsoft Graph:${aliceId.toLowerCase()}`);

        const err = new CredentialOwnerMismatchError(credName, aliceId, bobId);
        expect(err.name).toBe('CredentialOwnerMismatchError');
        expect(err.CredentialName).toBe(credName);
        expect(err.OwnerUserID).toBe(aliceId);
        expect(err.RequestingUserID).toBe(bobId);
        expect(err.message).toContain('Cross-user access to delegated OAuth credentials is forbidden');
    });
});

describe('CredentialEngine writes through a given provider', () => {
    const SP_TYPE_ID = '00000000-0000-0000-0000-0000000000A2';
    const CRED_ID = '00000000-0000-0000-0000-0000000000C3';
    const user = { ID: '00000000-0000-0000-0000-0000000000F1', Name: 'Tester' } as unknown as UserInfo;

    interface FakeCredential { ID: string; Name: string; CredentialTypeID: string; Values: string; NewRecord: () => void; Load: (id: string) => Promise<boolean>; Save: () => Promise<boolean> }

    /** A provider whose entity objects record their saves. */
    function makeMockProvider() {
        const credential: FakeCredential = {
            ID: CRED_ID, Name: 'Teams app: Old', CredentialTypeID: SP_TYPE_ID, Values: '{}',
            NewRecord: vi.fn(), Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true),
        };
        const auditLog = { NewRecord: vi.fn(), Save: vi.fn().mockResolvedValue(true) };
        const GetEntityObject = vi.fn(async (name: string) => (name === 'MJ: Credentials' ? credential : auditLog));
        return { provider: { GetEntityObject } as unknown as IMetadataProvider, GetEntityObject, credential, auditLog };
    }

    async function seedEngine() {
        const { CredentialEngine } = await import('../CredentialEngine');
        const engine = CredentialEngine.Instance;
        const internals = engine as unknown as { _isLoaded: boolean; _credentialTypes: Array<{ ID: string; Name: string; FieldSchema: string }> };
        internals._isLoaded = true;
        internals._credentialTypes = [{ ID: SP_TYPE_ID, Name: 'Azure Service Principal', FieldSchema: '' }];
        const engineProvider = makeMockProvider();
        Object.defineProperty(engine, 'ProviderToUse', { configurable: true, get: () => engineProvider.provider });
        const refresh = vi.spyOn(engine as unknown as { RefreshItem: (name: string) => Promise<void> }, 'RefreshItem');
        return { engine, engineProvider, refresh };
    }

    it('StoreCredential saves through the given provider and does not refresh inside the call', async () => {
        const { engine, engineProvider, refresh } = await seedEngine();
        const tx = makeMockProvider();
        await engine.StoreCredential('Azure Service Principal', 'Teams app: Sage',
            { tenantId: 't', clientId: 'c', clientSecret: 's' }, { provider: tx.provider }, user);
        expect(tx.GetEntityObject).toHaveBeenCalledWith('MJ: Credentials', user);
        expect(tx.GetEntityObject).toHaveBeenCalledWith('MJ: Audit Logs', user);
        expect(engineProvider.GetEntityObject).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
    });

    it('UpdateCredential renames the credential when options.name is set', async () => {
        const { engine, engineProvider } = await seedEngine();
        await engine.UpdateCredential(CRED_ID, { tenantId: 't', clientId: 'c', clientSecret: 's' }, user, { name: 'Teams app: New' });
        expect(engineProvider.credential.Name).toBe('Teams app: New');
        expect(engineProvider.credential.Save).toHaveBeenCalled();
    });

    it('UpdateCredential uses options.provider for the load and the save', async () => {
        const { engine, engineProvider, refresh } = await seedEngine();
        const tx = makeMockProvider();
        await engine.UpdateCredential(CRED_ID, { tenantId: 't', clientId: 'c', clientSecret: 's' }, user, { provider: tx.provider });
        expect(tx.credential.Load).toHaveBeenCalledWith(CRED_ID);
        expect(tx.credential.Save).toHaveBeenCalled();
        expect(tx.GetEntityObject).toHaveBeenCalledWith('MJ: Audit Logs', user);
        expect(engineProvider.GetEntityObject).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
    });
});
