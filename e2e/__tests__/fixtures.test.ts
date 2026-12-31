import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { RunWithPageErrorGuard, ResolveE2EAuthMode, type PageErrorEmitter } from '../fixtures';

/** Minimal EventEmitter-backed fake page implementing {@link PageErrorEmitter}. */
class FakePage extends EventEmitter implements PageErrorEmitter {
  public EmitPageError(error: Error): void {
    this.emit('pageerror', error);
  }
}

describe('RunWithPageErrorGuard', () => {
  it('passes when no pageerror fires and detaches its listener afterward', async () => {
    const page = new FakePage();
    let listenersDuringTest = 0;

    await RunWithPageErrorGuard(page, false, async () => {
      listenersDuringTest = page.listenerCount('pageerror');
    });

    expect(listenersDuringTest).toBe(1);
    expect(page.listenerCount('pageerror')).toBe(0);
  });

  it('fails in teardown when an uncaught pageerror fires during a passing body', async () => {
    const page = new FakePage();

    await expect(
      RunWithPageErrorGuard(page, false, async (p) => {
        p.EmitPageError(new Error('TypeError: boom'));
      })
    ).rejects.toThrow(/TypeError: boom/);

    expect(page.listenerCount('pageerror')).toBe(0);
  });

  it('allows pageerrors when allowPageErrors is true and still cleans up', async () => {
    const page = new FakePage();

    await expect(
      RunWithPageErrorGuard(page, true, async (p) => {
        p.EmitPageError(new Error('expected uncaught error'));
      })
    ).resolves.toBeUndefined();

    expect(page.listenerCount('pageerror')).toBe(0);
  });

  it('propagates a failing body error without masking it and detaches the listener', async () => {
    const page = new FakePage();

    await expect(
      RunWithPageErrorGuard(page, false, async (p) => {
        p.EmitPageError(new Error('secondary runtime error'));
        throw new Error('primary assertion failure');
      })
    ).rejects.toThrow('primary assertion failure');

    expect(page.listenerCount('pageerror')).toBe(0);
  });

  it('does not bleed errors or accumulate listeners across sequential tests on a persistent page', async () => {
    const persistentPage = new FakePage();

    await expect(
      RunWithPageErrorGuard(persistentPage, false, async (p) => {
        p.EmitPageError(new Error('error from test 1'));
      })
    ).rejects.toThrow(/error from test 1/);

    let listenersInTest2 = 0;
    await expect(
      RunWithPageErrorGuard(persistentPage, false, async () => {
        listenersInTest2 = persistentPage.listenerCount('pageerror');
      })
    ).resolves.toBeUndefined();

    expect(listenersInTest2).toBe(1);
    expect(persistentPage.listenerCount('pageerror')).toBe(0);
  });
});

describe('ResolveE2EAuthMode', () => {
  it('honors explicit PW_AUTH_MODE=local and PW_AUTH_MODE=msal', () => {
    expect(ResolveE2EAuthMode({ PW_AUTH_MODE: 'local' }, () => true)).toBe('local');
    expect(ResolveE2EAuthMode({ PW_AUTH_MODE: 'msal' }, () => false)).toBe('msal');
  });

  it('defaults to local when no persistent profile exists and PW_AUTH_MODE is unset', () => {
    expect(ResolveE2EAuthMode({}, () => false)).toBe('local');
  });

  it('auto-selects msal when a persistent profile directory exists and PW_AUTH_MODE is unset', () => {
    expect(ResolveE2EAuthMode({ PW_USER_DATA_DIR: '/tmp/nonexistent-profile-check' }, () => true)).toBe('msal');
  });
});
