import { afterEach, describe, expect, it, vi } from 'vitest';
import { SetDeltaTokenSecret, SignDeltaToken, VerifyDeltaToken } from '@memberjunction/lists';
import { ConfigureListDeltaSecret } from '../listDeltaSecret.js';

describe('ConfigureListDeltaSecret', () => {
  afterEach(() => {
    SetDeltaTokenSecret(undefined);
  });

  it('uses MJ_LIST_DELTA_SECRET when configured and logs no warning', async () => {
    const warn = vi.fn();
    const res = ConfigureListDeltaSecret(
      { MJ_LIST_DELTA_SECRET: 'explicit-secret-for-test', NODE_ENV: 'production' },
      warn,
    );

    expect(res).toEqual({ Configured: true, Ephemeral: false });
    expect(warn).not.toHaveBeenCalled();

    const token = await SignDeltaToken({ v: 1, tid: 'list-1', ssig: 'abc', m: 'Sync', iat: Date.now() });
    await expect(VerifyDeltaToken(token)).resolves.toMatchObject({ tid: 'list-1', m: 'Sync' });
  });

  it('generates an ephemeral per-process secret in non-production when unset', async () => {
    const warn = vi.fn();
    const res = ConfigureListDeltaSecret({ NODE_ENV: 'development' }, warn);

    expect(res).toEqual({ Configured: true, Ephemeral: true });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain('ephemeral per-process secret');

    const token = await SignDeltaToken({ v: 1, tid: 'list-2', ssig: 'def', m: 'SetOp', iat: Date.now() });
    await expect(VerifyDeltaToken(token)).resolves.toMatchObject({ tid: 'list-2', m: 'SetOp' });
  });

  it('fails closed in production when MJ_LIST_DELTA_SECRET is unset', async () => {
    const prevEnv = process.env.MJ_LIST_DELTA_SECRET;
    delete process.env.MJ_LIST_DELTA_SECRET;
    try {
      const warn = vi.fn();
      const res = ConfigureListDeltaSecret({ NODE_ENV: 'production' }, warn);

      expect(res).toEqual({ Configured: false, Ephemeral: false });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0][0]).toContain('fail closed');

      await expect(
        SignDeltaToken({ v: 1, tid: 'list-3', ssig: 'ghi', m: 'Sync', iat: Date.now() }),
      ).rejects.toThrow(/MJ_LIST_DELTA_SECRET/);
    } finally {
      if (prevEnv !== undefined) process.env.MJ_LIST_DELTA_SECRET = prevEnv;
    }
  });
});
