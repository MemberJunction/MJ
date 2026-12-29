import '@angular/compiler';
import { Component, EventEmitter, Output } from '@angular/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter as NgEventEmitter } from '@angular/core';
import { Subject } from 'rxjs';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import type { NavItem } from '@memberjunction/ng-base-application';
import { NavigationService, type BeforeNavigateEvent } from '@memberjunction/ng-shared';
import { ShellComponent, type LogoClickedEvent } from './shell.component';

const DEFAULT_NAV: NavItem = { Label: 'Dashboard', ResourceType: 'Custom', DriverClass: 'HomeDashboard', isDefault: true };
const SECOND_NAV: NavItem = { Label: 'Settings', ResourceType: 'Custom', DriverClass: 'SettingsResource', isDefault: false };

function createShell(navItems: NavItem[] = [SECOND_NAV, DEFAULT_NAV]): {
  shell: ShellComponent;
  manager: WorkspaceStateManager;
  nav: NavigationService;
  beforeNavigate$: Subject<BeforeNavigateEvent>;
} {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const beforeNavigate$ = new Subject<BeforeNavigateEvent>();
  const app = {
    ID: 'app-1',
    Name: 'Portal',
    GetColor: () => 'var(--mj-brand-primary)',
    GetNavItems: async () => navItems,
  };
  const nav = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(nav, {
    dashboardEditModeRequests: new Subject<string>(),
    beforeNavigate$,
    workspaceManager: manager,
    appManager: {
      GetAppById: (id: string) => (id === app.ID ? app : undefined),
      GetAppByName: (name: string) => (name === app.Name ? app : undefined),
      GetActiveApp: () => app,
    },
    shiftKeyPressed: false,
    ShiftClickOpensNewTab: true,
  });

  const shell = Object.create(ShellComponent.prototype) as ShellComponent;
  Object.assign(shell, {
    LogoClicked: new NgEventEmitter<LogoClickedEvent>(),
    navigationService: nav,
    ActiveApp: app,
  });

  return { shell, manager, nav, beforeNavigate$ };
}

@Component({
  standalone: true,
  selector: 'mj-test-logo-host',
  template: `<button type="button" class="mj-logo" [attr.aria-label]="LogoAriaLabel" title="MemberJunction" (click)="OnLogoClick($event)"></button>`,
})
class TestLogoHostComponent {
  public LogoAriaLabel = 'Portal Home';
  @Output() public readonly Activated = new EventEmitter<Event>();

  public OnLogoClick(event: Event): void {
    this.Activated.emit(event);
  }
}

describe('ShellComponent — clickable accessible header logo', () => {
  it('renders a button[type=button] with aria-label and reset/focus-visible token styles', () => {
    const html = readFileSync(join(__dirname, 'shell.component.html'), 'utf8');
    const css = readFileSync(join(__dirname, 'shell.component.css'), 'utf8');

    expect(html).toContain(
      '<button type="button" class="mj-logo" [attr.aria-label]="LogoAriaLabel" title="MemberJunction" (click)="OnLogoClick($event)"></button>',
    );
    expect(html).not.toContain('<div class="mj-logo"');
    expect(css).toMatch(/button\.mj-logo\s*\{[\s\S]*?border:\s*0;[\s\S]*?padding:\s*0;[\s\S]*?cursor:\s*pointer;/);
    expect(css).toMatch(/button\.mj-logo:focus-visible\s*\{[\s\S]*?outline:\s*var\(--mj-ring-width\)\s+solid\s+var\(--mj-focus-ring-color\)/);
  });

  it('mounts as a focusable native button with a non-empty accessible name and handles click', () => {
    const fixture = renderComponentFixture(TestLogoHostComponent, {
      imports: [TestLogoHostComponent],
    });
    const activated = vi.fn();
    fixture.componentInstance.Activated.subscribe(activated);

    const button = query(fixture, 'button.mj-logo') as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    expect(button?.type).toBe('button');
    expect(button?.getAttribute('aria-label')).toBe('Portal Home');

    button?.click();
    expect(activated).toHaveBeenCalledTimes(1);
  });

  it('computes LogoAriaLabel from active app name with fallback', () => {
    const { shell } = createShell();
    expect(shell.LogoAriaLabel).toBe('Portal Home');

    shell.ActiveApp = null;
    expect(shell.LogoAriaLabel).toBe('MemberJunction Home');
  });

  it('opens the active app default nav item and emits BeforeNavigate$ exactly once with Kind logo', async () => {
    const { shell, manager, beforeNavigate$ } = createShell();
    const seen: LogoClickedEvent[] = [];
    const beforeEvents: BeforeNavigateEvent[] = [];
    shell.LogoClicked.subscribe((event) => seen.push(event));
    beforeNavigate$.subscribe((event) => beforeEvents.push(event));

    await shell.OnLogoClick(new MouseEvent('click'));

    expect(seen).toHaveLength(1);
    expect(seen[0].AppId).toBe('app-1');
    expect(seen[0].Cancel).toBe(false);
    expect(beforeEvents).toHaveLength(1);
    expect(beforeEvents[0].Target.Kind).toBe('logo');
    expect(beforeEvents[0].Target.AppId).toBe('app-1');
    expect(beforeEvents[0].Target.NavItemName).toBe('Dashboard');
    expect(manager.GetConfiguration()?.tabs).toHaveLength(1);
    expect(manager.GetConfiguration()?.tabs[0].title).toBe('Dashboard');
  });

  it('cancels default navigation when LogoClicked sets Cancel = true', async () => {
    const { shell, manager, beforeNavigate$ } = createShell();
    const beforeSpy = vi.fn();
    beforeNavigate$.subscribe(beforeSpy);
    shell.LogoClicked.subscribe((event) => {
      event.Cancel = true;
    });

    await shell.OnLogoClick(new MouseEvent('click'));

    expect(beforeSpy).not.toHaveBeenCalled();
    expect(manager.GetConfiguration()?.tabs).toHaveLength(0);
  });

  it('blocks default navigation when BeforeNavigate$ cancels Kind logo and emits exactly once', async () => {
    const { shell, manager, beforeNavigate$ } = createShell();
    const events: BeforeNavigateEvent[] = [];
    beforeNavigate$.subscribe((event) => {
      events.push(event);
      if (event.Target.Kind === 'logo') {
        event.Cancel = true;
      }
    });

    await shell.OnLogoClick(new MouseEvent('click'));

    expect(events).toHaveLength(1);
    expect(events[0].Target.Kind).toBe('logo');
    expect(events[0].Target.NavItemName).toBe('Dashboard');
    expect(manager.GetConfiguration()?.tabs).toHaveLength(0);
  });

  it('emits LogoClicked and no-ops safely when there is no active app or no nav items', async () => {
    const noNav = createShell([]);
    const noNavEvents: LogoClickedEvent[] = [];
    noNav.shell.LogoClicked.subscribe((e) => noNavEvents.push(e));
    await noNav.shell.OnLogoClick(new MouseEvent('click'));
    expect(noNavEvents).toHaveLength(1);
    expect(noNav.manager.GetConfiguration()?.tabs).toHaveLength(0);

    const noApp = createShell();
    noApp.shell.ActiveApp = null;
    const noAppEvents: LogoClickedEvent[] = [];
    noApp.shell.LogoClicked.subscribe((e) => noAppEvents.push(e));
    await noApp.shell.OnLogoClick(new MouseEvent('click'));
    expect(noAppEvents).toHaveLength(1);
    expect(noAppEvents[0].AppId).toBeNull();
    expect(noApp.manager.GetConfiguration()?.tabs).toHaveLength(0);
  });
});
