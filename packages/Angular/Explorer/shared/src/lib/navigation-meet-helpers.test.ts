import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { FindNavItemByLabel, LEGACY_NAV_ITEM_LABEL_ALIASES, NavigationService } from './navigation.service';

describe('FindNavItemByLabel (renamed nav items keep working)', () => {
  const items = [{ Label: 'Meetings' }, { Label: 'Library' }];

  it('finds an exact label', () => {
    expect(FindNavItemByLabel(items, 'Library')).toEqual({ Label: 'Library' });
  });

  it("maps the retired 'Meet Home' label onto 'Meetings' so saved pins and widgets still land", () => {
    expect(LEGACY_NAV_ITEM_LABEL_ALIASES['Meet Home']).toBe('Meetings');
    expect(FindNavItemByLabel(items, 'Meet Home')).toEqual({ Label: 'Meetings' });
  });

  it('returns undefined for an unknown label', () => {
    expect(FindNavItemByLabel(items, 'Nope')).toBeUndefined();
  });
});

describe('NavigationService.ObserveTabActive', () => {
  it('emits whether the tab is the active workspace tab, de-duplicated', () => {
    const config$ = new BehaviorSubject<{ activeTabId: string; tabs: [] } | null>({ activeTabId: 'tab-a', tabs: [] });
    const nav = Object.create(NavigationService.prototype) as NavigationService;
    Reflect.set(nav, 'workspaceManager', { Configuration: config$.asObservable() });
    const seen: boolean[] = [];
    const sub = nav.ObserveTabActive('tab-a').subscribe((v) => seen.push(v));
    config$.next({ activeTabId: 'tab-a', tabs: [] });
    config$.next({ activeTabId: 'tab-b', tabs: [] });
    config$.next({ activeTabId: 'tab-a', tabs: [] });
    sub.unsubscribe();
    expect(seen).toEqual([true, false, true]);
  });
});
