import { describe, expect, it } from 'vitest';
import { ResolveSchemaPoolCredentials } from '../services/PoolVerification.js';

describe('schema pool configuration', () => {
  const credentials = { CODEGEN_DB_USERNAME: 'generator', CODEGEN_DB_PASSWORD: 'fixture' };

  it('does not consult credentials while updates are disabled', () => {
    expect(ResolveSchemaPoolCredentials(false, new Proxy(credentials, {
      get() { throw new Error('Unexpected credential read'); },
    }))).toBeUndefined();
  });

  it('requires explicit enablement and both credentials', () => {
    expect(ResolveSchemaPoolCredentials(true, credentials)).toEqual({ User: 'generator', Password: 'fixture' });
    expect(ResolveSchemaPoolCredentials(true, { CODEGEN_DB_USERNAME: 'generator' })).toBeUndefined();
    expect(ResolveSchemaPoolCredentials(true, { ...credentials, CODEGEN_DB_USERNAME: ' ' })).toBeUndefined();
  });
});
