import { describe, expect, it, vi } from 'vitest';
import { AfterKeyNotSupportedError, FieldSecurityError, IsClientSafeRefusal, MarkClientSafeRefusal, type RunViewResult } from '@memberjunction/core';
import { ClientSafeViewFailure, ClientSafeViewResult, VIEW_QUERY_FAILED_MESSAGE } from '../viewQueryFailure.js';

describe('viewQueryFailure', () => {
  it('preserves client-safe refusals marked with MarkClientSafeRefusal', () => {
    const failed = MarkClientSafeRefusal({
      Success: false,
      Results: [],
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 1,
      UserViewRunID: '',
      ErrorMessage: "AfterKey keyset pagination requires a single-column primary key, but entity 'Composite' has a composite primary key.",
    } as RunViewResult);

    const out = ClientSafeViewResult(failed, 'Composite');
    expect(out.ErrorMessage).toContain('composite primary key');
  });

  it('redacts unmarked provider errors to VIEW_QUERY_FAILED_MESSAGE', () => {
    const failed: RunViewResult = {
      Success: false,
      Results: [],
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 1,
      UserViewRunID: '',
      ErrorMessage: 'Invalid column name SecretCol in table __mj.Secret',
    };

    const out = ClientSafeViewResult(failed, 'Secret');
    expect(out.ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
  });

  it('returns a marked client-safe failure result for AfterKeyNotSupportedError and rethrows FieldSecurityError', () => {
    const afterKeyErr = new AfterKeyNotSupportedError('Composite', 'CompositePK', 'Composite PK not supported for AfterKey');
    const out = ClientSafeViewFailure(afterKeyErr, 'Composite');
    expect(out.Success).toBe(false);
    expect(out.ErrorMessage).toBe('Composite PK not supported for AfterKey');
    expect(IsClientSafeRefusal(out)).toBe(true);
    expect(ClientSafeViewResult(out, 'Composite').ErrorMessage).toBe('Composite PK not supported for AfterKey');

    const flsErr = new FieldSecurityError('Secret', 'Entity');
    expect(() => ClientSafeViewFailure(flsErr, 'Entity')).toThrow(flsErr);
  });

  it('redacts arbitrary thrown SQL errors in ClientSafeViewFailure', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const out = ClientSafeViewFailure(new Error('SQL syntax error near secret'), 'Entity');
      expect(out.Success).toBe(false);
      expect(out.ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
    } finally {
      spy.mockRestore();
    }
  });
});
