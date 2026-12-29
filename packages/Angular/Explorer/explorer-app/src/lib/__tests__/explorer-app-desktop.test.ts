import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { MJExplorerAppComponent } from '../explorer-app.component';

function createAppWithDesktopState(isElectron: boolean, updateNotificationsEnabled: boolean): MJExplorerAppComponent {
  const app: MJExplorerAppComponent = Object.create(MJExplorerAppComponent.prototype);
  return Object.assign(app, {
    desktopBridge: { IsElectron: isElectron },
    _chromeFlags: { chatOverlay: true, updateNotifications: updateNotificationsEnabled },
  });
}

describe('MJExplorerAppComponent.ShowUpdateNotifications — Desktop Host Suppression', () => {
  it('suppresses web service-worker update notifications when running inside Electron', () => {
    expect(createAppWithDesktopState(true, true).ShowUpdateNotifications).toBe(false);
    expect(createAppWithDesktopState(true, false).ShowUpdateNotifications).toBe(false);
  });

  it('respects Instance Config updateNotifications flag in standard web browsers', () => {
    expect(createAppWithDesktopState(false, true).ShowUpdateNotifications).toBe(true);
    expect(createAppWithDesktopState(false, false).ShowUpdateNotifications).toBe(false);
  });

  it('falls back cleanly to Instance Config when desktopBridge is absent', () => {
    const app: MJExplorerAppComponent = Object.create(MJExplorerAppComponent.prototype);
    Object.assign(app, {
      desktopBridge: null,
      _chromeFlags: { chatOverlay: true, updateNotifications: true },
    });
    expect(app.ShowUpdateNotifications).toBe(true);
  });
});
