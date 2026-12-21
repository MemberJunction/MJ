import '@angular/compiler';
import { Component, EventEmitter, Output } from '@angular/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter as NgEventEmitter } from '@angular/core';
import { Subject } from 'rxjs';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import type { NavItem } from '@memberjunction/ng-base-application';
import { NavigationService, type BeforeNavigateEvent } from '@memberjunction/ng-shared';
import { ShellComponent, type LogoClickedEvent } from './shell.component';

const DEFAULT_NAV: NavItem = { Label: 'Dashboard', ResourceType: 'Custom', DriverClass: 'HomeDashboard', isDefault: true };
const SECOND_NAV: NavItem = { Label: 'Settings', ResourceType: 'Custom', DriverClass: 'SettingsResource', isDefault: false };

function createShell(navItems: NavItem[] = [SECOND_NAV, DEFAULT_NAV]): {
  shell: ShellComponent;
  openNavItem: ReturnType<typeof vi.fn>;
  beforeNavigate$: Subject<BeforeNavigateEvent>;
} {
  const openNavItem = vi.fn().mockReturnValue('tab-1');
  const beforeNavigate$ = new Subject<BeforeNavigateEvent>();
  const nav = Object.create(NavigationService.prototype) as NavigationService;
  Object.assign(nav, {
    beforeNavigate$,
    OpenNavItem: openNavItem,
  });

  const shell = Object.create(ShellComponent.prototype) as ShellComponent;
  Object.assign(shell, {
    LogoClicked: new NgEventEmitter<LogoClickedEvent>(),
    navigationService: nav,
    ActiveApp: {
      ID: 'app-1',
      Name: 'Portal',
      GetColor: () => 'var(--mj-brand-primary)',
      GetNavItems: async () => navItems,
    },
  });

  return { shell, openNavItem, beforeNavigate$ };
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

  it('opens the active app default nav item when clicked and not canceled', async () => {
    const { shell, openNavItem } = createShell();
    const seen: LogoClickedEvent[] = [];
    shell.LogoClicked.subscribe((event) => seen.push(event));

    await shell.OnLogoClick(new MouseEvent('click'));

    expect(seen).toHaveLength(1);
    expect(seen[0].AppId).toBe('app-1');
    expect(seen[0].Cancel).toBe(false);
    expect(openNavItem).toHaveBeenCalledWith('app-1', DEFAULT_NAV, 'var(--mj-brand-primary)');
  });

  it('cancels default navigation when LogoClicked sets Cancel = true', async () => {
    const { shell, openNavItem, beforeNavigate$ } = createShell();
    const beforeSpy = vi.fn();
    beforeNavigate$.subscribe(beforeSpy);
    shell.LogoClicked.subscribe((event) => {
      event.Cancel = true;
    });

    await shell.OnLogoClick(new MouseEvent('click'));

    expect(beforeSpy).not.toHaveBeenCalled();
    expect(openNavItem).not.toHaveBeenCalled();
  });

  it('blocks default navigation when BeforeNavigate$ cancels Kind logo', async () => {
    const { shell, openNavItem, beforeNavigate$ } = createShell();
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
    expect(openNavItem).not.toHaveBeenCalled();
  });

  it('no-ops safely when there is no active app or no nav items', async () => {
    const noNav = createShell([]);
    await noNav.shell.OnLogoClick(new MouseEvent('click'));
    expect(noNav.openNavItem).not.toHaveBeenCalled();

    const noApp = createShell();
    noApp.shell.ActiveApp = null;
    await noApp.shell.OnLogoClick(new MouseEvent('click'));
    expect(noApp.openNavItem).not.toHaveBeenCalled();
  });
});
