// Load the JIT compiler BEFORE any Angular library evaluates: npm-published Angular
// packages ship partial declarations whose static initializers need the compiler facade.
import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { of } from 'rxjs';
import { MJExplorerAppComponent } from '../public-api';

/**
 * The reload after a login-picker choice resumes sign-in on its own (MJ #7633). It must start a
 * login only when the session restored at startup did not already sign the user in: providers'
 * login() does not check for an active session, so an extra call would redirect for nothing.
 */
function appAfterProviderSwitch(authenticated: boolean): { app: MJExplorerAppComponent; login: ReturnType<typeof vi.fn> } {
  const app: MJExplorerAppComponent = Object.create(MJExplorerAppComponent.prototype);
  const login = vi.fn(() => of(undefined));
  Object.assign(app, {
    authResolution: { active: null, choices: [], showPicker: true, autoLogin: true },
    AuthBase: { isAuthenticated: () => of(authenticated), login },
    cdr: { detectChanges: vi.fn() },
    SigningIn: false
  });
  return { app, login };
}

describe('MJExplorerAppComponent auto-login after a provider switch', () => {
  it('starts the chosen provider\'s login when nobody is signed in', () => {
    const { app, login } = appAfterProviderSwitch(false);

    app['startAutoLoginIfPending']();

    expect(login).toHaveBeenCalledTimes(1);
    expect(app.SigningIn).toBe(true);
  });

  it('does not start a login when the restored session is already signed in', () => {
    const { app, login } = appAfterProviderSwitch(true);

    app['startAutoLoginIfPending']();

    expect(login).not.toHaveBeenCalled();
    expect(app.SigningIn).toBe(false);
  });
});
