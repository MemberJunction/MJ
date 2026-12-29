import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture, query, queryAll, text, capture } from '@memberjunction/ng-test-utils';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AgentComponentDirectory } from '@memberjunction/ui-primitives-core/angular';
import { BuildTabNavigationTool } from './tab-navigation';
import { MJTabNavComponent, type TabConfig } from './tab-nav.component';

/**
 * DOM coverage for <mj-tab-nav> — the config-driven tablist (used ~24×). Standalone, no data. Verifies
 * the WAI-ARIA tablist contract (role, per-tab role + aria-selected), label/icon/badge rendering, the
 * badge-variant class, and the TabChange emission on click.
 */

const TABS: TabConfig[] = [
  { key: 'overview', label: 'Overview', icon: 'fa-solid fa-gauge' },
  { key: 'errors', label: 'Errors', badge: 3, badgeVariant: 'error' },
  { key: 'quiet', label: 'Quiet' },
];

const render = (inputs: Record<string, unknown>) =>
  renderComponentFixture(MJTabNavComponent, { imports: [MJTabNavComponent], inputs });

/** An ordinary dashboard has no agent registration or tool definitions. */
@Component({
  standalone: true, imports: [MJTabNavComponent],
  template: `<mj-tab-nav [Tabs]="tabs" ActiveKey="overview" />
             <mj-tab-nav [Tabs]="tabs" ActiveKey="errors" (TabChange)="changes.push($event)" />`,
})
class TestDashboard {
  public readonly tabs = TABS;
  public readonly changes: string[] = [];
}

describe('MJTabNavComponent (DOM)', () => {
  it('automatically composes two instances, respects modal scope, and unregisters on teardown', async () => {
    const fixture = renderComponentFixture(TestDashboard, { imports: [TestDashboard] });
    const changes = fixture.componentInstance.changes;
    const directory = TestBed.inject(AgentComponentDirectory);
    const targets = (await directory.Dispatch({ operation: 'describe' })).Data?.Components;
    if (!Array.isArray(targets)) throw new Error('Expected tabs');
    expect(targets).toMatchObject([{ Label: 'Overview' }, { Label: 'Errors' }]);
    const command = { operation: 'execute', component: String(targets[1].ID), action: 'activate', parameters: { key: 'quiet' } } as const;
    const firstHost = queryAll(fixture, 'mj-tab-nav')[0];
    firstHost.setAttribute('aria-modal', 'true');
    expect((await directory.Dispatch(command)).Success).toBe(false);
    firstHost.removeAttribute('aria-modal');
    const refreshed = (await directory.Dispatch({ operation: 'describe' })).Data?.Components;
    if (!Array.isArray(refreshed)) throw new Error('Missing tabs after closing modal');
    const current = { ...command, component: String(refreshed[1].ID) };
    expect((await directory.Dispatch(current)).Success).toBe(true);
    expect(changes).toEqual(['quiet']);
    firstHost.setAttribute('data-mj-agent-exclude', '');
    expect((await directory.Dispatch({ operation: 'inspect', component: String(targets[0].ID) })).Success).toBe(false);
    fixture.destroy();
    expect((await directory.Dispatch(current)).Success).toBe(false);
  });

  it('ignores a closed, empty dialog host but blocks the background once its panel appears', async () => {
    const fixture = renderComponentFixture(TestDashboard, { imports: [TestDashboard] });
    const directory = TestBed.inject(AgentComponentDirectory);
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(600);
    try {
      const describeTabs = async () => (await directory.Dispatch({ operation: 'describe' })).Data?.Components;
      expect(await describeTabs()).toHaveLength(2);
      const panel = dialog.appendChild(document.createElement('div'));
      panel.getBoundingClientRect = () => new DOMRect(50, 50, 100, 100);
      expect(await describeTabs()).toHaveLength(0);
      panel.getBoundingClientRect = () => new DOMRect(801, 50, 100, 100);
      expect(await describeTabs()).toHaveLength(2);
    } finally {
      width.mockRestore();
      height.mockRestore();
      dialog.remove();
      fixture.destroy();
    }
  });

  it('keeps named dashboard tools compatible and refuses undeclared or duplicate tabs', async () => {
    const changes: string[] = [];
    const tool = BuildTabNavigationTool('SwitchTab', ['one', 'two', 'two'], key => changes.push(key));
    expect((await tool.Handler({ tab: 'two' })).Success).toBe(false);
    expect((await tool.Handler({ tab: 'invalid' })).Success).toBe(false);
    expect((await tool.Handler({ tab: 'one' })).Success).toBe(true);
    expect(changes).toEqual(['one']);
  });
  it('renders a tablist with one role="tab" button per config, labelled', () => {
    const f = render({ Tabs: TABS, ActiveKey: 'overview' });
    expect(query(f, '.mj-tab-nav[role="tablist"]')).not.toBeNull();
    const tabs = queryAll(f, 'button[role="tab"]');
    expect(tabs.length).toBe(3);
    expect(tabs.map((t) => t.querySelector('.mj-tab-nav-label')?.textContent?.trim()))
      .toEqual(['Overview', 'Errors', 'Quiet']);
  });

  it('marks only the ActiveKey tab as active + aria-selected', () => {
    const f = render({ Tabs: TABS, ActiveKey: 'errors' });
    const tabs = queryAll(f, 'button[role="tab"]');
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(tabs[1].classList.contains('mj-tab-nav-btn--active')).toBe(true);
  });

  it('renders the icon and the variant-styled badge only where configured', () => {
    const f = render({ Tabs: TABS, ActiveKey: 'overview' });
    const tabs = queryAll(f, 'button[role="tab"]');
    expect(tabs[0].querySelector('i.fa-gauge')).not.toBeNull();
    const badge = tabs[1].querySelector('.mj-tab-nav-badge');
    expect(badge?.textContent?.trim()).toBe('3');
    expect(badge?.classList.contains('mj-tab-nav-badge--error')).toBe(true);
    // No badge on the tab without one.
    expect(tabs[2].querySelector('.mj-tab-nav-badge')).toBeNull();
  });

  it('emits TabChange with the tab key when a tab is clicked', () => {
    const f = render({ Tabs: TABS, ActiveKey: 'overview' });
    const changes = capture(f.componentInstance.TabChange);
    (queryAll(f, 'button[role="tab"]')[2] as HTMLElement).click();
    expect(changes).toEqual(['quiet']);
  });
});
