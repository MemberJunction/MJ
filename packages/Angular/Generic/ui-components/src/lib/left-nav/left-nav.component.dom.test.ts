import { Component, Input } from '@angular/core';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { MJLeftNavComponent, type MJLeftNavSection } from './left-nav.component';

/**
 * DOM coverage for <mj-left-nav> — the sectioned left navigation (used ~46×). Focuses on the
 * flat-item path (items without children → no expandable/tree branch): section labels, per-item
 * label/icon/description/badge, the active item (--active + aria-current), the ItemClicked output,
 * and the disabled-item guard. The mobile drawer + expandable-tree branches are separate follow-ups.
 */

const SECTIONS: MJLeftNavSection[] = [
  {
    label: 'Main',
    items: [
      { id: 'a', label: 'Alpha', icon: 'fa-solid fa-a', badge: 3 },
      { id: 'b', label: 'Beta', description: 'the second one' },
      { id: 'c', label: 'Gamma', disabled: true },
    ],
  },
];

@Component({
  standalone: true,
  imports: [MJLeftNavComponent],
  template: `
    <mj-left-nav
      [Sections]="Sections"
      [ActiveId]="ActiveId"
      [Collapsible]="true"
      [Collapsed]="Collapsed"
      [Resizable]="Resizable"
      [Width]="Width"
      [MinWidth]="MinWidth"
      [MaxWidth]="MaxWidth"
      [DefaultWidth]="DefaultWidth"
      (WidthChange)="Width = $event"
      (WidthChangeEnd)="LastWidthEnd = $event">
    </mj-left-nav>
  `,
})
class LeftNavResizableHostComponent {
  @Input() Sections: MJLeftNavSection[] = SECTIONS;
  @Input() ActiveId = 'a';
  @Input() Collapsed = false;
  @Input() Resizable = true;
  @Input() Width = 240;
  @Input() MinWidth = 180;
  @Input() MaxWidth = 420;
  @Input() DefaultWidth = 240;
  LastWidthEnd: number | null = null;
}

const render = (inputs: Record<string, unknown> = {}) =>
  renderComponentFixture(MJLeftNavComponent, { imports: [MJLeftNavComponent], inputs: { Sections: SECTIONS, ...inputs } });
const renderResizableHost = (inputs: Partial<LeftNavResizableHostComponent> = {}) =>
  renderComponentFixture(LeftNavResizableHostComponent, {
    imports: [LeftNavResizableHostComponent],
    inputs,
  });
const items = (f: ReturnType<typeof render>) => queryAll(f, '.mj-left-nav__item');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MJLeftNavComponent (DOM)', () => {
  it('renders the section label and one item button per config item', () => {
    const f = render();
    expect(query(f, '.mj-left-nav__section-label')?.textContent?.trim()).toBe('Main');
    expect(items(f).map((el) => el.querySelector('.mj-left-nav__label')?.textContent?.trim()))
      .toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('renders the icon, badge and description where provided', () => {
    const f = render();
    const [alpha, beta] = items(f);
    expect(alpha.querySelector('i.mj-left-nav__icon.fa-a')).not.toBeNull();
    expect(alpha.querySelector('.mj-left-nav__badge')?.textContent?.trim()).toBe('3');
    expect(beta.querySelector('.mj-left-nav__description')?.textContent?.trim()).toBe('the second one');
    expect(beta.querySelector('.mj-left-nav__badge')).toBeNull();
  });

  it('marks the ActiveId item active with aria-current="page"', () => {
    const f = render({ ActiveId: 'b' });
    const [alpha, beta] = items(f);
    expect(beta.classList.contains('mj-left-nav__item--active')).toBe(true);
    expect(beta.getAttribute('aria-current')).toBe('page');
    expect(alpha.classList.contains('mj-left-nav__item--active')).toBe(false);
    expect(alpha.getAttribute('aria-current')).toBeNull();
  });

  it('emits ItemClicked with the item when clicked', () => {
    const f = render();
    const clicked = capture(f.componentInstance.ItemClicked);
    (items(f)[0] as HTMLElement).click();
    expect(clicked.length).toBe(1);
    expect(clicked[0].id).toBe('a');
  });

  it('marks a disabled item and does not emit ItemClicked on click', () => {
    const f = render();
    const gamma = items(f)[2];
    expect(gamma.classList.contains('mj-left-nav__item--disabled')).toBe(true);
    const clicked = capture(f.componentInstance.ItemClicked);
    (gamma as HTMLElement).click();
    expect(clicked.length).toBe(0);
  });

  describe('TreeStyle="accordion" contract', () => {
    const ACCORDION_SECTIONS: MJLeftNavSection[] = [
      {
        label: 'Secrets',
        items: [
          {
            id: 'credentials',
            label: 'Credentials',
            icon: 'fa-solid fa-key',
            children: [
              { id: 'credentials-overview', label: 'Overview', icon: 'fa-solid fa-gauge' },
              { id: 'credentials-list', label: 'Stored Credentials', icon: 'fa-solid fa-list' },
            ],
          },
          { id: 'users', label: 'Users', icon: 'fa-solid fa-users' },
        ],
      },
    ];

    it('toggles an accordion parent via ItemToggled without closing mobile drawer or emitting ItemClicked', () => {
      const f = render({ Sections: ACCORDION_SECTIONS, TreeStyle: 'accordion', ExpandedIds: [] });
      f.componentInstance.OpenMobileNav();
      const clicked = capture(f.componentInstance.ItemClicked);
      const toggled = capture(f.componentInstance.ItemToggled);

      const parentBtn = items(f)[0] as HTMLElement;
      expect(parentBtn.getAttribute('aria-expanded')).toBe('false');
      expect(parentBtn.getAttribute('aria-controls')).toBeTruthy();

      parentBtn.click();

      expect(toggled.map((i) => i.id)).toEqual(['credentials']);
      expect(clicked.length).toBe(0);
      expect(f.componentInstance.MobileNavOpen).toBe(true);
    });

    it('links aria-controls on the accordion parent to the rendered submenu and closes mobile drawer on leaf click', () => {
      const f = render({ Sections: ACCORDION_SECTIONS, TreeStyle: 'accordion', ExpandedIds: ['credentials'] });
      f.componentInstance.OpenMobileNav();
      const clicked = capture(f.componentInstance.ItemClicked);
      const toggled = capture(f.componentInstance.ItemToggled);

      const parentBtn = items(f)[0] as HTMLElement;
      const submenuId = parentBtn.getAttribute('aria-controls');
      expect(submenuId).toBeTruthy();
      expect(query(f, `#${submenuId}`)).not.toBeNull();

      const leafBtn = items(f)[1] as HTMLElement;
      leafBtn.click();

      expect(clicked.map((i) => i.id)).toEqual(['credentials-overview']);
      expect(toggled.length).toBe(0);
      expect(f.componentInstance.MobileNavOpen).toBe(false);
    });
  });

  describe('resize handle', () => {
    it('focuses the resize separator on mousedown while preventing text-selection default', () => {
      const f = renderResizableHost();
      const handle = query(f, '[role="separator"]') as HTMLElement;
      expect(handle).not.toBeNull();
      expect(document.activeElement).not.toBe(handle);

      const mouseDown = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
      handle.dispatchEvent(mouseDown);
      f.detectChanges(false);

      expect(mouseDown.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(handle);

      window.dispatchEvent(new MouseEvent('mouseup'));
    });

    it('resizes width via Shift+ArrowRight and ArrowRight after clicking the separator', () => {
      const f = renderResizableHost();
      const host = f.componentInstance;
      const handle = query(f, '[role="separator"]') as HTMLElement;

      handle.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      window.dispatchEvent(new MouseEvent('mouseup'));
      f.detectChanges(false);

      expect(document.activeElement).toBe(handle);

      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
      f.detectChanges(false);
      expect(host.Width).toBe(280);
      expect(host.LastWidthEnd).toBe(280);
      expect(handle.getAttribute('aria-valuenow')).toBe('280');

      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      f.detectChanges(false);
      expect(host.Width).toBe(288);
      expect(host.LastWidthEnd).toBe(288);
    });
  });
});
