import { Component, Input, Type } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { describe, expect, it } from 'vitest';
import { query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { BaseApplication } from '@memberjunction/ng-base-application';
import { AppShellContext, BaseAppShellRegion } from './app-shell-region';
import { ShellChromeFlags } from './shell-chrome-policy';

let contextChangedCount = 0;
let lastReceivedShell: AppShellContext | null = null;

@Component({
  standalone: true,
  selector: 'mj-test-app-shell-region',
  template: `<header class="test-region-banner">{{ Shell?.UserName }}</header>`,
})
class TestAppShellRegionComponent extends BaseAppShellRegion {
  protected override OnShellContextChanged(): void {
    contextChangedCount++;
    lastReceivedShell = this.Shell;
  }
}

@Component({
  standalone: true,
  imports: [NgComponentOutlet],
  selector: 'mj-test-region-host',
  template: `
    @if (RegionType) {
      <div class="shell-region shell-region-top">
        <ng-container *ngComponentOutlet="RegionType; inputs: RegionInputs"></ng-container>
      </div>
    }
  `,
})
class TestRegionHostComponent {
  @Input() RegionType: Type<BaseAppShellRegion> | null = null;
  @Input() RegionInputs: Record<string, unknown> | undefined = undefined;
}

function makeContext(userName: string): AppShellContext {
  const flags: ShellChromeFlags = {
    searchBar: true,
    searchPreview: true,
    notifications: true,
    appSwitcher: true,
    appSwitcherStyle: 'auto',
    navBarApps: true,
    appNav: true,
    chatOverlay: true,
    activity: true,
    mobileNavActions: true,
    tabStrip: true,
    appConfigure: true,
    shiftClickOpensNewTab: true,
    recordOpenStyle: 'records',
  };
  return {
    ActiveApp: new BaseApplication({ ID: 'app-1', Name: 'Portal' }),
    NavItems: [],
    ActiveNavItem: null,
    UserName: userName,
    UserEmail: 'user@example.com',
    UserImageURL: '',
    ChromeFlags: flags,
    CanShowAppSwitcher: true,
    CanShowNavBarApps: true,
    UnreadNotificationCount: 0,
    NavigateToNavItem: () => {},
    SwitchToApp: async () => {},
    OpenSearch: () => {},
    OpenNotifications: () => {},
    GetUserMenuElements: () => [],
    InvokeUserMenuItem: async () => {},
    SignOut: async () => {},
  };
}

describe('BaseAppShellRegion (DOM)', () => {
  it('mounts via ngComponentOutlet, receives Shell, and invokes OnShellContextChanged only on new context objects', () => {
    contextChangedCount = 0;
    lastReceivedShell = null;

    const firstContext = makeContext('Ada Lovelace');
    const fixture = renderComponentFixture(TestRegionHostComponent, {
      imports: [TestRegionHostComponent],
      inputs: {
        RegionType: TestAppShellRegionComponent,
        RegionInputs: { Shell: firstContext },
      },
    });

    expect(query(fixture, '.test-region-banner')?.textContent?.trim()).toBe('Ada Lovelace');
    expect(lastReceivedShell).toBe(firstContext);
    expect(contextChangedCount).toBe(1);

    // Passing the same context reference in a new inputs bag must not re-fire OnShellContextChanged.
    fixture.componentRef.setInput('RegionInputs', { Shell: firstContext });
    fixture.detectChanges();
    expect(contextChangedCount).toBe(1);

    // Passing a new context object fires OnShellContextChanged once and updates the rendered output.
    const secondContext = makeContext('Grace Hopper');
    fixture.componentRef.setInput('RegionInputs', { Shell: secondContext });
    fixture.detectChanges();
    expect(query(fixture, '.test-region-banner')?.textContent?.trim()).toBe('Grace Hopper');
    expect(lastReceivedShell).toBe(secondContext);
    expect(contextChangedCount).toBe(2);

    // Direct re-assignment of the same context reference to the Shell setter is a no-op.
    const directRegion = new TestAppShellRegionComponent();
    directRegion.Shell = firstContext;
    expect(contextChangedCount).toBe(3);
    directRegion.Shell = firstContext;
    expect(contextChangedCount).toBe(3);
  });
});
