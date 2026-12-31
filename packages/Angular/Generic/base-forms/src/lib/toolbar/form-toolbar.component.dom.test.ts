import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import {
  AuthorizationInfo,
  AuthorizationRoleInfo,
  type BaseEntity,
  type EntityInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { MANAGE_FORM_AUTHORIZATION } from '../panel-manager/manage-form-authorization';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { MjFormToolbarComponent } from './form-toolbar.component';
import { DEFAULT_TOOLBAR_CONFIG } from '../types/toolbar-config';
import type { BeforeSaveEventArgs, BeforeRefreshEventArgs, BeforeCloneEventArgs } from '../types/form-events';
import type { FormToolbarItemConfig } from '../types/form-toolbar-item';
import { RecordCloneService, RecordCloneSlideInComponent } from '@memberjunction/ng-record-clone';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { TOOLBAR_PINS_SETTING_KEY, TOOLBAR_VISIBILITY_SETTING_KEY } from './form-toolbar.component';
import type { RecordNavigationEvent } from '../types/navigation-events';
import { MJConfirmDialogComponent } from '@memberjunction/ng-ui-components';
import { By } from '@angular/platform-browser';

/**
 * DOM coverage for <mj-form-toolbar> — the action bar CodeGen renders on every entity form (~6× direct,
 * but the container wraps it into every generated form). It's a pure presentational component (only dep
 * is ChangeDetectorRef): the click handlers dispatch to a bound Form ref if present, else emit the
 * matching output. With no Form bound these verify the two toolbar modes (view vs. edit banner), the
 * config/permission-gated buttons, the count badges, and the click → output wiring including the
 * delete/discard confirm dialogs and the section-filter controls.
 */

const ENTITY_INFO = { Name: 'MJ: Entities', DisplayNameOrName: 'Entities', TrackRecordChanges: true, ParentChain: [], ChildEntities: [], Fields: [], NameField: null } as unknown as EntityInfo;
const RECORD = {
  EntityInfo: ENTITY_INFO,
  IsSaved: true,
  ISAChild: null,
  ISAChildren: [],
  Get: () => null,
  PrimaryKey: { ToConcatenatedString: () => 'PK1' },
} as unknown as BaseEntity;

const tick = () => new Promise((r) => setTimeout(r, 0));

@Component({ standalone: true, selector: 'mj-bottom-sheet', template: '@if (Visible) { <ng-content></ng-content> }' })
class BottomSheetStub { @Input() Visible = false; @Input() Title = ''; @Output() VisibleChange = new EventEmitter<boolean>(); @Output() Closed = new EventEmitter<void>(); }

const renderRaw = (inputs: Record<string, unknown> = {}) =>
  renderComponentFixture(MjFormToolbarComponent, {
    imports: [BottomSheetStub, MJConfirmDialogComponent],
    declarations: [MjFormToolbarComponent],
    inputs: {
      Record: RECORD,
      EntityInfo: ENTITY_INFO,
      UserCanEdit: true,
      UserCanDelete: true,
      FavoriteInitDone: true,
      ...inputs,
    },
  });

const render = (inputs: Record<string, unknown> = {}) => {
  const f = renderRaw(inputs);
  f.componentInstance.ExpandToolbarForSession();
  f.detectChanges();
  return f;
};

type Fx = ReturnType<typeof render>;
const btn = (f: Fx, sel: string) => query(f, sel) as HTMLElement | null;
/** Opens the More menu, where unpinned actions and Delete live. */
const openMore = (f: Fx) => { btn(f, 'button[title="More actions"]')?.click(); f.detectChanges(); };
/** Opens the View menu, where section and layout controls live. */
const openView = (f: Fx) => { btn(f, 'button[title="Sections and layout"]')?.click(); f.detectChanges(); };

describe('MjFormToolbarComponent (DOM)', () => {
  afterEach(() => vi.restoreAllMocks());
  describe('view mode', () => {
    it('renders the edit / delete / refresh / favorite / history / list / tags actions', () => {
      const f = render();
      expect(btn(f, 'button[title="Edit this Record"]')).not.toBeNull();
      openMore(f);
      expect(btn(f, 'button[title="Delete this Record"]')).not.toBeNull();
      expect(btn(f, 'button[title="Refresh record from database"]')).not.toBeNull();
      expect(btn(f, 'button[title="Make Favorite"]')).not.toBeNull();
      expect(btn(f, '[data-form-toolbar-action="favorite"]')).not.toBeNull();
      expect(btn(f, '[data-form-toolbar-action="history"]')).not.toBeNull();
      expect(btn(f, '.mj-forms-btn--history')).not.toBeNull();
      expect(btn(f, '.mj-forms-menu-item[title="Add to a list"]')).not.toBeNull();
    });

    it('hides the edit button when the user cannot edit, delete when they cannot delete', () => {
      const f = render({ UserCanEdit: false, UserCanDelete: false });
      expect(btn(f, 'button[title="Edit this Record"]')).toBeNull();
      openMore(f);
      expect(btn(f, 'button[title="Delete this Record"]')).toBeNull();
    });

    it('hides the refresh button when ShowRefreshButton is false', () => {
      const f = render({ Config: { ShowRefreshButton: false } });
      openMore(f);
      expect(btn(f, 'button[title="Refresh record from database"]')).toBeNull();
    });

    it('hides the refresh button when record is unsaved', () => {
      const f = render({ Record: { ...RECORD, IsSaved: false } });
      openMore(f);
      expect(btn(f, 'button[title="Refresh record from database"]')).toBeNull();
    });

    it('hides the history button when the entity does not track changes', () => {
      const f = render({ EntityInfo: { TrackRecordChanges: false, ParentChain: [], ChildEntities: [], Fields: [] } as unknown as EntityInfo });
      expect(btn(f, '.mj-forms-btn--history')).toBeNull();
    });

    it('emits EditModeChange(true) when Edit is clicked', () => {
      const f = render();
      const out = capture(f.componentInstance.EditModeChange);
      btn(f, 'button[title="Edit this Record"]')!.click();
      expect(out).toEqual([true]);
    });

    it('emits RefreshRequested and BeforeRefresh when refresh is clicked', () => {
      const f = render();
      openMore(f);
      const refreshOut = capture(f.componentInstance.RefreshRequested);
      const beforeOut = capture(f.componentInstance.BeforeRefresh);
      btn(f, 'button[title="Refresh record from database"]')!.click();
      expect(beforeOut.length).toBe(1);
      expect(refreshOut.length).toBe(1);
    });

    it('does not emit RefreshRequested when BeforeRefresh handler cancels', () => {
      const f = render();
      openMore(f);
      f.componentInstance.BeforeRefresh.subscribe((e: BeforeRefreshEventArgs) => (e.Cancel = true));
      const refreshOut = capture(f.componentInstance.RefreshRequested);
      btn(f, 'button[title="Refresh record from database"]')!.click();
      expect(refreshOut.length).toBe(0);
    });

    it('disables the refresh button and shows spinner when IsRefreshing is true', () => {
      const f = render({ IsRefreshing: true });
      openMore(f);
      const refreshBtn = btn(f, 'button[title="Refresh record from database"]');
      expect(refreshBtn).not.toBeNull();
      expect((refreshBtn as HTMLButtonElement).disabled).toBe(true);
      expect(query(f, 'button[title="Refresh record from database"] .fa-spinner')).not.toBeNull();
    });

    it('emits FavoriteToggled when the favorite button is clicked', () => {
      const f = render();
      const out = capture(f.componentInstance.FavoriteToggled);
      btn(f, 'button[title="Make Favorite"]')!.click();
      expect(out.length).toBe(1);
    });

    it('emits TagsPanelToggled when the tags button is clicked', () => {
      const f = render();
      openMore(f);
      const out = capture(f.componentInstance.TagsPanelToggled);
      btn(f, 'button[title="View tags"]')!.click();
      expect(out.length).toBe(1);
    });

    it('emits HistoryRequested when history is clicked (BeforeHistoryView not cancelled)', () => {
      const f = render();
      const out = capture(f.componentInstance.HistoryRequested);
      btn(f, '.mj-forms-btn--history')!.click();
      expect(out.length).toBe(1);
    });

    it('renders the version / list / tag count badges when counts are positive', () => {
      const f = render({ VersionCount: 3, ListCount: 2, TagCount: 5 });
      expect(query(f, '.mj-version-count-badge')?.textContent?.trim()).toBe('v3');
      openMore(f);
      expect(queryAll(f, '.mj-forms-menu-badge').map((b) => b.textContent?.trim())).toEqual(expect.arrayContaining(['2', '5']));
    });
  });

  describe('delete confirmation', () => {
    it('opens the delete dialog on Delete click, then emits DeleteRequested on confirm', () => {
      const f = render();
      openMore(f);
      const out = capture(f.componentInstance.DeleteRequested);
      btn(f, 'button[title="Delete this Record"]')!.click();
      f.detectChanges();
      // the confirm action is the dialog's first action button (MJ confirm-first order)
      const confirm = btn(f, 'mj-confirm-dialog .mj-dialog-actions button');
      expect(confirm?.textContent?.trim()).toBe('Delete');
      confirm!.click();
      expect(out.length).toBe(1);
    });
  });

  describe('edit-banner record name (#5689)', () => {
    const DEALS = { ...ENTITY_INFO, Name: 'Sales: Deals', DisplayNameOrName: 'Deals' } as unknown as EntityInfo;
    const bannerName = (f: Fx) => (query(f, '.mj-forms-edit-banner-record-name')?.textContent ?? '').trim();

    it('shows "New <singular>" for a new record with no name yet', () => {
      const record = { ...RECORD, EntityInfo: DEALS, IsSaved: false, PrimaryKey: { ToConcatenatedString: () => 'ID|00000000-0000-0000-0000-000000000001', KeyValuePairs: [] } };
      const f = render({ EditMode: true, Record: record, EntityInfo: DEALS });
      expect(bannerName(f)).toBe(': New Deal');
    });

    it('shows the bare key value, without the field-name prefix, for a saved record with no name', () => {
      const record = {
        ...RECORD,
        EntityInfo: DEALS,
        PrimaryKey: { ToConcatenatedString: () => 'ID|00000000-0000-0000-0000-0000000000AB', KeyValuePairs: [{ FieldName: 'ID', Value: '00000000-0000-0000-0000-0000000000AB' }] },
      };
      const f = render({ EditMode: true, Record: record, EntityInfo: DEALS });
      expect(bannerName(f)).toBe(': 00000000-0000-0000-0000-0000000000AB');
    });
  });

  describe('IS-A breadcrumb (#5693)', () => {
    it('shows the display names of the parent and current entities, not their raw names', () => {
      const parent = { ID: 'P1', Name: 'Sample_Common: Organizations', DisplayNameOrName: 'Organizations' };
      const child = { ...ENTITY_INFO, Name: 'Sample_Sales: Sales Accounts', DisplayNameOrName: 'Sales Accounts', ParentChain: [parent] } as unknown as EntityInfo;
      const f = render({ Record: { ...RECORD, EntityInfo: child }, EntityInfo: child });
      const parentBadge = query(f, '.mj-entity-badge--parent') as HTMLElement;
      expect(parentBadge.textContent?.trim()).toBe('Organizations');
      expect(parentBadge.getAttribute('title')).toBe('Navigate to parent: Organizations');
      expect(query(f, '.mj-entity-badge--current')?.textContent?.trim()).toBe('Sales Accounts');
    });
  });

  describe('edit-banner mode', () => {
    it('renders Save + Discard and hides the view-mode actions', () => {
      const f = render({ EditMode: true });
      expect(btn(f, 'button[title="Save Changes"]')).not.toBeNull();
      expect(btn(f, 'button[title="Discard Changes"]')).not.toBeNull();
      expect(btn(f, 'button[title="Edit this Record"]')).toBeNull();
      expect(btn(f, 'button[title="Refresh record from database"]')).toBeNull();
    });

    it('emits SaveRequested (after the microtask) when Save is clicked with no Form bound', async () => {
      const f = render({ EditMode: true });
      const save = capture(f.componentInstance.SaveRequested);
      const before = capture(f.componentInstance.BeforeSave);
      btn(f, 'button[title="Save Changes"]')!.click();
      await tick();
      expect(before.length).toBe(1);
      expect(save.length).toBe(1);
    });

    it('does not emit SaveRequested when a BeforeSave handler cancels', async () => {
      const f = render({ EditMode: true });
      f.componentInstance.BeforeSave.subscribe((e: BeforeSaveEventArgs) => (e.Cancel = true));
      const save = capture(f.componentInstance.SaveRequested);
      btn(f, 'button[title="Save Changes"]')!.click();
      await tick();
      expect(save.length).toBe(0);
    });

    it('emits CancelRequested immediately on Discard when not dirty', () => {
      const f = render({ EditMode: true, IsDirty: false });
      const out = capture(f.componentInstance.CancelRequested);
      btn(f, 'button[title="Discard Changes"]')!.click();
      expect(out.length).toBe(1);
    });

    /** The shared confirm the toolbar opens (mj-confirm-dialog: a bottom sheet on phones). */
    const confirmDialog = (f: Fx, title = 'Discard Changes?') =>
      f.debugElement.queryAll(By.directive(MJConfirmDialogComponent))
        .map((d) => d.componentInstance as MJConfirmDialogComponent)
        .find((d) => d.Title === title)!;

    it('routes Discard through the shared confirm dialog when there are unsaved changes', () => {
      const f = render({ EditMode: true, IsDirty: true });
      const out = capture(f.componentInstance.CancelRequested);
      btn(f, 'button[title="Discard Changes"]')!.click();
      f.detectChanges();
      // dirty → confirmation dialog instead of an immediate cancel
      expect(out.length).toBe(0);
      const dlg = confirmDialog(f);
      expect(dlg.Visible).toBe(true);
      expect([dlg.Title, dlg.Type, dlg.ConfirmText, dlg.CancelText]).toEqual(['Discard Changes?', 'danger', 'Discard Changes', 'Keep Editing']);
      dlg.Confirmed.emit();
      f.detectChanges();
      expect(out.length).toBe(1);
      expect(confirmDialog(f).Visible).toBe(false);
    });

    it('words the Discard message by count, and plainly when no named field changed', () => {
      const f = render({ EditMode: true, IsDirty: true });
      const names = (n: string[]) => Object.defineProperty(f.componentInstance, 'DirtyFieldDisplayNames', { get: () => n, configurable: true });
      names(['Name']);
      expect(f.componentInstance.DiscardMessage).toBe('You have 1 unsaved change. Are you sure you want to discard it?');
      names(['Name', 'Status']);
      expect(f.componentInstance.DiscardMessage).toBe('You have 2 unsaved changes. Are you sure you want to discard them?');
      names([]);
      expect(f.componentInstance.DiscardMessage).toBe('You have unsaved changes. Are you sure you want to discard them?');
    });

    it('keeps editing when the Discard confirm is dismissed', () => {
      const f = render({ EditMode: true, IsDirty: true });
      const out = capture(f.componentInstance.CancelRequested);
      btn(f, 'button[title="Discard Changes"]')!.click();
      f.detectChanges();
      confirmDialog(f).Cancelled.emit();
      f.detectChanges();
      expect(out.length).toBe(0);
      expect(confirmDialog(f).Visible).toBe(false);
    });

    it('routes Delete through the shared confirm dialog', () => {
      const f = render();
      const out = capture(f.componentInstance.DeleteRequested);
      f.componentInstance.OnDeleteClick();
      f.detectChanges();
      const dlg = confirmDialog(f, 'Confirm Deletion');
      expect(dlg.Visible).toBe(true);
      expect([dlg.Title, dlg.Type, dlg.ConfirmText]).toEqual(['Confirm Deletion', 'danger', 'Delete']);
      expect(out.length).toBe(0);
      dlg.Confirmed.emit();
      f.detectChanges();
      expect(out.length).toBe(1);
    });
  });

  describe('section controls', () => {
    it('emits ExpandAll / CollapseAll from the section control buttons', () => {
      // counts chosen so both buttons are enabled (expand disabled when all expanded, collapse when none)
      const f = render({ VisibleSectionCount: 3, ExpandedSectionCount: 1 });
      openView(f);
      const expand = capture(f.componentInstance.ExpandAllRequested);
      const collapse = capture(f.componentInstance.CollapseAllRequested);
      btn(f, 'button[title="Expand all sections"]')!.click();
      btn(f, 'button[title="Collapse all sections"]')!.click();
      expect(expand.length).toBe(1);
      expect(collapse.length).toBe(1);
    });

    it('hides expand/collapse-all in left-nav chrome', () => {
      const f = render({ ChromeLayout: 'left-nav', VisibleSectionCount: 3, ExpandedSectionCount: 1 });
      openView(f);
      expect(btn(f, 'button[title="Expand all sections"]')).toBeNull();
      expect(btn(f, 'button[title="Collapse all sections"]')).toBeNull();
    });

    it('hides expand/collapse-all in right-nav chrome', () => {
      const f = render({ ChromeLayout: 'right-nav', VisibleSectionCount: 3, ExpandedSectionCount: 1 });
      openView(f);
      expect(btn(f, 'button[title="Expand all sections"]')).toBeNull();
      expect(btn(f, 'button[title="Collapse all sections"]')).toBeNull();
    });

    it('emits FilterChange as the user types in the section filter', () => {
      const f = render();
      openView(f);
      const out = capture(f.componentInstance.FilterChange);
      const input = query(f, '.mj-forms-menu-search input') as HTMLInputElement;
      input.value = 'abc';
      input.dispatchEvent(new Event('input'));
      expect(out).toEqual(['abc']);
    });

    it('clears the filter (FilterChange="") via the clear button when a filter is set', () => {
      const f = render({ SearchFilter: 'x' });
      openView(f);
      const out = capture(f.componentInstance.FilterChange);
      const clear = queryAll(f, '.mj-clear-search')[0] as HTMLElement;
      clear.click();
      expect(out).toEqual(['']);
    });
  });

  describe('pinned actions', () => {
    const pinnedTitles = (f: Fx) =>
      queryAll(f, '.mj-forms-toolbar > .mj-forms-toolbar-group > button').map((b) => b.getAttribute('title'));

    it('shows Edit as an icon-only button, Favorite and History pinned, everything else in More', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = render();
      const edit = btn(f, 'button[title="Edit this Record"]')!;
      expect(edit.querySelector('.mj-forms-btn-text')).toBeNull();
      expect(pinnedTitles(f)).toEqual(['Edit this Record', 'Make Favorite', 'Record Changes']);
      expect(btn(f, 'button[title="View tags"]')).toBeNull();
      openMore(f);
      expect(btn(f, '.mj-forms-menu-item[title="View tags"]')).not.toBeNull();
    });

    it('uses the pins the user saved', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_PINS_SETTING_KEY ? JSON.stringify({ Version: 1, Pinned: ['tags'] }) : undefined
      );
      const f = render();
      expect(pinnedTitles(f)).toEqual(['Edit this Record', 'View tags']);
    });

    it('pins and unpins from the More menu and saves the choice for the user', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = render();
      openMore(f);

      btn(f, 'button[aria-label="Pin Tags"]')!.click();
      f.detectChanges();
      expect(pinnedTitles(f)).toContain('View tags');
      expect(save).toHaveBeenLastCalledWith(TOOLBAR_PINS_SETTING_KEY, JSON.stringify({ Version: 1, Pinned: ['favorite', 'history', 'tags'] }));

      btn(f, 'button[aria-label="Pin Favorite"][aria-pressed="true"]')!.click();
      f.detectChanges();
      expect(pinnedTitles(f)).not.toContain('Make Favorite');
    });

    it('stops at MaxPinnedActions, the same for every user', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = render({ Config: { ...DEFAULT_TOOLBAR_CONFIG, MaxPinnedActions: 2 } });
      openMore(f);
      const pinTags = btn(f, 'button[aria-label="Pin Tags"]') as HTMLButtonElement;
      // Reachable by keyboard, so its hint can be read, but pinning does nothing at the cap.
      expect(pinTags.disabled).toBe(false);
      expect(pinTags.getAttribute('aria-disabled')).toBe('true');
      pinTags.click();
      expect(UserInfoEngine.Instance.SetSettingDebounced).not.toHaveBeenCalled();
    });

    it('keeps custom items inline unless they opt in with Pinnable', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = render({
        RegisteredItems: [
          { Key: 'confirm-order', Text: 'Confirm Order', Description: 'Confirm this order' },
          { Key: 'export', Text: 'Export', Description: 'Export record', Pinnable: true },
        ],
      });
      expect(pinnedTitles(f)).toContain('Confirm this order');
      expect(pinnedTitles(f)).not.toContain('Export record');
      openMore(f);
      expect(btn(f, '.mj-forms-menu-item[title="Export record"]')).not.toBeNull();
    });

    it('does not let pins for actions this form lacks use up slots', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_PINS_SETTING_KEY ? JSON.stringify({ Version: 1, Pinned: ['clone', 'list', 'tags'] }) : undefined
      );
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = render();
      expect(pinnedTitles(f)).toEqual(['Edit this Record', 'Add to a list', 'View tags']);
      openMore(f);
      const pinFav = btn(f, 'button[aria-label="Pin Favorite"]') as HTMLButtonElement;
      expect(pinFav.getAttribute('aria-disabled')).toBeNull();
      pinFav.click();
      expect(save).toHaveBeenLastCalledWith(TOOLBAR_PINS_SETTING_KEY, JSON.stringify({ Version: 1, Pinned: ['clone', 'list', 'tags', 'favorite'] }));
    });

    it('re-reads pins so a change made in another form shows up', () => {
      let stored: string | undefined;
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => stored);
      const f = render();
      expect(pinnedTitles(f)).toContain('Make Favorite');
      stored = JSON.stringify({ Version: 1, Pinned: ['tags'] });
      f.componentInstance.ngDoCheck(); // the next change-detection pass re-reads the setting
      expect(f.componentInstance.PinnedActionItems.map((i) => i.Key)).toEqual(['tags']);
    });

    it('does not render Delete twice when a host makes it an inline button', () => {
      const f = render({ RegisteredItems: [{ Key: 'delete', Pinnable: false }] });
      expect(queryAll(f, 'button[title="Delete this Record"]')).toHaveLength(1);
      openMore(f);
      expect(queryAll(f, 'button[title="Delete this Record"]')).toHaveLength(1);
    });

    it('lists Delete last in the More menu, apart from the pinnable actions', () => {
      const f = render();
      openMore(f);
      const items = queryAll(f, '.mj-forms-menu .mj-forms-menu-item');
      expect(items.at(-1)?.getAttribute('title')).toBe('Delete this Record');
      expect(btn(f, 'button[aria-label="Pin Delete record"]')).toBeNull();
    });
  });

  describe('pins with a provider of their own', () => {
    const provider = { InstanceConnectionString: 'conn-b', CurrentUser: null } as unknown as IMetadataProvider;
    const engineFor = (loaded: boolean, pinned: string[]) => ({
      Loaded: loaded,
      GetSetting: vi.fn((key: string) => (key === TOOLBAR_PINS_SETTING_KEY ? JSON.stringify({ Version: 1, Pinned: pinned }) : undefined)),
      SetSettingDebounced: vi.fn(),
    });
    const pinnedKeys = (f: Fx) => f.componentInstance.PinnedActionItems.map((i) => i.Key);

    it("reads and saves pins on that provider's engine, not the global one", () => {
      const own = engineFor(true, ['tags']);
      const lookup = vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockImplementation((p) => (p === provider ? own : UserInfoEngine.Instance) as unknown as UserInfoEngine);
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(JSON.stringify({ Version: 1, Pinned: ['list'] }));
      const globalSave = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = render({ Provider: provider });
      expect(pinnedKeys(f)).toEqual(['tags']);

      openMore(f);
      btn(f, 'button[aria-label="Pin History"]')!.click();
      f.detectChanges();
      expect(own.SetSettingDebounced).toHaveBeenLastCalledWith(TOOLBAR_PINS_SETTING_KEY, JSON.stringify({ Version: 1, Pinned: ['tags', 'history'] }));
      expect(globalSave).not.toHaveBeenCalled();
      // Resolved once per change-detection pass, not once per read.
      lookup.mockClear();
      f.componentInstance.ngDoCheck();
      void [f.componentInstance.PinnedKeys, f.componentInstance.PinnedKeys, f.componentInstance.IsPinned('tags')];
      expect(lookup).toHaveBeenCalledTimes(1);
    });

    it("uses the global engine while that provider's engine hasn't loaded", () => {
      vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(engineFor(false, ['tags']) as unknown as UserInfoEngine);
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_PINS_SETTING_KEY ? JSON.stringify({ Version: 1, Pinned: ['list'] }) : undefined
      );
      const f = render({ Provider: provider });
      expect(pinnedKeys(f)).toEqual(['list']);
    });
  });

  describe('keyboard and screen readers', () => {
    it('uses a disclosure panel: the trigger controls it by id, and nothing claims the menu role', () => {
      const f = render();
      openMore(f);
      const trigger = btn(f, 'button[title="More actions"]')!;
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(trigger.hasAttribute('aria-haspopup')).toBe(false);
      const panel = query(f, `#${trigger.getAttribute('aria-controls')}`);
      expect(panel).not.toBeNull();
      expect(queryAll(f, '[role="menu"], [role="menuitem"]')).toHaveLength(0);
    });

    it('moves focus into the panel on open, and back to its trigger on Escape', async () => {
      const f = render();
      document.body.appendChild(f.nativeElement);
      openMore(f);
      await tick();
      const panelId = btn(f, 'button[title="More actions"]')!.getAttribute('aria-controls');
      expect(document.activeElement?.closest(`#${panelId}`)).not.toBeNull();

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      f.detectChanges();
      expect(document.activeElement).toBe(btn(f, 'button[title="More actions"]'));
      f.nativeElement.remove();
    });
  });

  describe('focus, names and listeners', () => {
    it('returns focus to the More button after running an item that closes the panel', async () => {
      const f = render();
      document.body.appendChild(f.nativeElement);
      openMore(f);
      await tick();
      btn(f, '.mj-forms-menu-item[title="Refresh record from database"]')!.click();
      f.detectChanges();
      expect(document.activeElement).toBe(btn(f, 'button[title="More actions"]'));
      f.nativeElement.remove();
    });

    it('names an icon-only pinned button by its state, not a fixed label', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = render({ IsFavorite: true });
      const favorite = queryAll(f, '.mj-forms-toolbar-group > .mj-forms-btn').find((b) => (b.getAttribute('aria-label') ?? '').includes('Favorite'));
      expect(favorite).toBeDefined();
      expect(favorite!.getAttribute('aria-label')).toBe(favorite!.getAttribute('title'));
      expect(favorite!.getAttribute('aria-label')).toMatch(/Remove|Unfavorite|Favorited/i);
      expect(favorite?.getAttribute('aria-label')).not.toBe('Favorite');
    });

    it('shows a pin past the cap as pinned, not as an unpinned action with a disabled pin', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_PINS_SETTING_KEY ? JSON.stringify({ Version: 1, Pinned: ['favorite', 'history', 'list', 'tags'] }) : undefined
      );
      const f = render();
      expect(f.componentInstance.PinnedActionItems.map((i) => i.Key)).toEqual(['favorite', 'history', 'list']);
      openMore(f);
      const tagsPin = btn(f, 'button[aria-label="Pin Tags"]')!;
      expect(tagsPin.getAttribute('aria-pressed')).toBe('true');
      expect(tagsPin.classList).toContain('over-cap');
      expect(tagsPin.getAttribute('title')).toContain('toolbar is full');
    });

    it('listens on the document only while a panel is open', () => {
      const f = render();
      const onClick = vi.spyOn(f.componentInstance, 'OnDocumentClick');
      document.body.click();
      expect(onClick).not.toHaveBeenCalled();
      openMore(f);
      onClick.mockClear(); // the More button's own click reaches the new listener
      document.body.click();
      f.detectChanges();
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.MoreMenuOpen).toBe(false);
      document.body.click();
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('stops listening on the document when destroyed with a panel open', () => {
      const f = render();
      openMore(f);
      const close = vi.spyOn(f.componentInstance, 'CloseMenus');
      const onEscape = vi.spyOn(f.componentInstance, 'OnEscape');
      f.destroy();
      document.body.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(close).not.toHaveBeenCalled();
      expect(onEscape).not.toHaveBeenCalled();
    });

    it('clears the section search on the first Escape and closes the panel on the next', () => {
      const f = render({ SearchFilter: 'addr' });
      openView(f);
      const out = capture(f.componentInstance.FilterChange);
      const input = query(f, '.mj-forms-menu-search input') as HTMLInputElement;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(out).toEqual(['']);
      expect(f.componentInstance.ViewMenuOpen).toBe(true);

      input.value = ''; // what the host's cleared filter binds back
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(f.componentInstance.ViewMenuOpen).toBe(false);
    });

    it('closes View properly before opening the section manager, and returns focus to View', async () => {
      const f = render({ Config: { ...DEFAULT_TOOLBAR_CONFIG, ShowSectionManager: true } });
      document.body.appendChild(f.nativeElement);
      openView(f);
      const onClick = vi.spyOn(f.componentInstance, 'OnDocumentClick');
      const manage = capture(f.componentInstance.ManageSectionsRequested);
      (queryAll(f, '.mj-forms-menu-item').find((b) => b.textContent?.includes('Reorder sections')) as HTMLElement).click();
      f.detectChanges();
      expect(f.componentInstance.ViewMenuOpen).toBe(false);
      onClick.mockClear();
      document.body.click();
      expect(onClick).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(btn(f, '[data-menu-trigger="view"]'));
      expect(manage.length).toBe(1);
      f.nativeElement.remove();
    });

    it('returns focus to View when the current form variant is picked again', () => {
      const f = render({ Variants: [{ ID: 'v1', Label: 'Admin layout', Scope: 'Role', Status: 'Active' }], CurrentVariantID: 'v1' });
      document.body.appendChild(f.nativeElement);
      btn(f, '[data-menu-trigger="view"]')!.click();
      f.detectChanges();
      (queryAll(f, '.mj-form-variant-picker-row')[1] as HTMLElement).click();
      f.detectChanges();
      expect(document.activeElement).toBe(btn(f, '[data-menu-trigger="view"]'));
      f.nativeElement.remove();
    });

    it('shows a non-default form variant on the View button', () => {
      const f = render({ Variants: [{ ID: 'v1', Label: 'Admin layout', Scope: 'Role', Status: 'Active' }], CurrentVariantID: 'v1' });
      expect(query(f, '.mj-forms-variant-tag')?.textContent).toContain('Admin layout');
    });
  });

  describe('view menu', () => {
    it('keeps an active section filter visible, with a clear button, once the menu closes', () => {
      const f = render({ SearchFilter: 'addr' });
      expect(query(f, '.mj-forms-filter-chip')?.textContent).toContain('addr');
      const out = capture(f.componentInstance.FilterChange);
      btn(f, '.mj-forms-filter-chip-clear')!.click();
      expect(out).toEqual(['']);
    });

    it('closes after a form variant is picked', () => {
      const f = render({ Variants: [{ ID: 'v1', Label: 'Admin layout', Scope: 'Role', Status: 'Active' }] });
      openView(f);
      (queryAll(f, '.mj-form-variant-picker-row')[1] as HTMLElement).click();
      expect(f.componentInstance.ViewMenuOpen).toBe(false);
    });

    it('hides the View button when nothing inside it would render', () => {
      const f = render({
        ChromeLayout: 'left-nav',
        Config: { ...DEFAULT_TOOLBAR_CONFIG, ShowSectionFilter: false, ShowSectionManager: false, ShowWidthToggle: false, ShowFormVariantPicker: false },
      });
      expect(btn(f, 'button[title="Sections and layout"]')).toBeNull();
    });

    it('renders Hide empty sections in View -> Sections with active check, count badge, and emits HideEmptySectionsChange', () => {
      const f = render({
        ChromeLayout: 'left-nav',
        HideEmptySections: true,
        HideableEmptyCount: 78,
      });
      const emitted: boolean[] = [];
      f.componentInstance.HideEmptySectionsChange.subscribe((val) => emitted.push(val));

      openView(f);
      const toggleBtn = btn(f, 'button[data-view-action="hide-empty-sections"]');
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn!.getAttribute('aria-pressed')).toBe('true');
      expect(toggleBtn!.classList.contains('is-active')).toBe(true);
      expect(toggleBtn!.querySelector('i.fa-check')).not.toBeNull();
      expect(toggleBtn!.querySelector('.mj-forms-menu-badge')?.textContent?.trim()).toBe('78');

      toggleBtn!.click();
      expect(emitted).toEqual([false]);
    });

    it('omits Hide empty sections in View -> Sections when HideableEmptyCount is 0', () => {
      const f = render({
        ChromeLayout: 'left-nav',
        HideEmptySections: true,
        HideableEmptyCount: 0,
      });
      openView(f);
      expect(btn(f, 'button[data-view-action="hide-empty-sections"]')).toBeNull();
    });

    it('renders Reset view to defaults inside View -> Layout below a divider and emits ResetViewRequested', () => {
      const f = render({ ChromeLayout: 'left-nav' });
      const resets: number[] = [];
      f.componentInstance.ResetViewRequested.subscribe(() => resets.push(1));

      openView(f);
      const resetBtn = btn(f, 'button[data-view-action="reset-view"]');
      expect(resetBtn).not.toBeNull();
      expect(resetBtn!.textContent).toContain('Reset view to defaults');
      expect(resetBtn!.previousElementSibling?.classList.contains('mj-forms-menu-sep')).toBe(true);

      resetBtn!.click();
      expect(resets.length).toBe(1);
    });

    const ROLE_DEV = 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
    const ROLE_UI = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
    const makeManageFormProvider = (opts: {
      authorized: boolean;
      owner?: boolean;
      isActive?: boolean;
      missingAuth?: boolean;
    }): IMetadataProvider => {
      const authId = 'AA5E5902-D546-464C-8AD4-D35B8065782E';
      const user = {
        ID: 'USER-1',
        Type: opts.owner ? 'Owner' : 'User',
        UserRoles: [{ RoleID: opts.authorized ? ROLE_DEV : ROLE_UI }],
      } as unknown as UserInfo;
      const authorizations: AuthorizationInfo[] = [];
      const authorizationRoles: AuthorizationRoleInfo[] = opts.missingAuth
        ? []
        : [
            new AuthorizationRoleInfo({
              AuthorizationID: authId,
              RoleID: ROLE_DEV,
              Type: 'Allow',
            }),
          ];
      const provider = {
        CurrentUser: user,
        Authorizations: authorizations,
        AuthorizationRoles: authorizationRoles,
      } as unknown as IMetadataProvider;
      if (!opts.missingAuth) {
        authorizations.push(
          new AuthorizationInfo(
            {
              ID: authId,
              Name: MANAGE_FORM_AUTHORIZATION,
              IsActive: opts.isActive ?? true,
              ParentID: null,
            },
            provider,
          ),
        );
      }
      return provider;
    };

    it('renders divider + Advanced... at the bottom of View menu for authorized user and closes View + emits ManageFormRequested on click', () => {
      const f = render({
        ShowManageForm: true,
        Provider: makeManageFormProvider({ authorized: true }),
      });
      document.body.appendChild(f.nativeElement);
      const requested = capture(f.componentInstance.ManageFormRequested);

      // No standalone "Manage this form" toolbar button
      expect(btn(f, '[data-form-toolbar-action="manage-form-panels"]')).toBeNull();
      expect((f.nativeElement as HTMLElement).textContent).not.toContain('Manage this form');

      openView(f);
      const menu = query(f, '.mj-forms-menu--right') as HTMLElement;
      expect(menu).not.toBeNull();

      const advancedBtn = btn(f, 'button[data-view-action="manage-form"]');
      expect(advancedBtn).not.toBeNull();
      expect(advancedBtn!.textContent?.trim()).toBe('Advanced...');
      expect(advancedBtn!.querySelector('i.fa-layer-group')).not.toBeNull();

      // Preceded by divider and positioned at the very bottom of the View menu
      const sep = advancedBtn!.previousElementSibling as HTMLElement | null;
      expect(sep?.classList.contains('mj-forms-menu-sep')).toBe(true);
      expect(sep?.getAttribute('data-view-separator')).toBe('manage-form');
      expect(menu.lastElementChild).toBe(advancedBtn);

      advancedBtn!.click();
      f.detectChanges();
      expect(f.componentInstance.ViewMenuOpen).toBe(false);
      expect(requested.length).toBe(1);
      expect(document.activeElement).toBe(btn(f, '[data-menu-trigger="view"]'));
      f.nativeElement.remove();
    });

    it('hides both Advanced... and the trailing divider for an unauthorized user', () => {
      const f = render({
        ShowManageForm: true,
        Provider: makeManageFormProvider({ authorized: false }),
      });
      openView(f);
      const menu = query(f, '.mj-forms-menu--right') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(btn(f, 'button[data-view-action="manage-form"]')).toBeNull();
      expect(query(f, '[data-view-separator="manage-form"]')).toBeNull();
      // Never end the View menu on a divider bar
      expect(menu.lastElementChild?.classList.contains('mj-forms-menu-sep')).toBe(false);
    });

    it('hides both Advanced... and the trailing divider when ShowManageForm is false even for an authorized user', () => {
      const f = render({
        ShowManageForm: false,
        Provider: makeManageFormProvider({ authorized: true }),
      });
      openView(f);
      const menu = query(f, '.mj-forms-menu--right') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(btn(f, 'button[data-view-action="manage-form"]')).toBeNull();
      expect(query(f, '[data-view-separator="manage-form"]')).toBeNull();
      expect(menu.lastElementChild?.classList.contains('mj-forms-menu-sep')).toBe(false);
    });

    it('fails closed when the Forms: Manage Form authorization row is missing', () => {
      const f = render({
        ShowManageForm: true,
        Provider: makeManageFormProvider({ authorized: true, missingAuth: true }),
      });
      openView(f);
      const menu = query(f, '.mj-forms-menu--right') as HTMLElement;
      expect(btn(f, 'button[data-view-action="manage-form"]')).toBeNull();
      expect(query(f, '[data-view-separator="manage-form"]')).toBeNull();
      expect(menu.lastElementChild?.classList.contains('mj-forms-menu-sep')).toBe(false);
    });

    it('fails closed when the Forms: Manage Form authorization row is inactive', () => {
      const f = render({
        ShowManageForm: true,
        Provider: makeManageFormProvider({ authorized: true, isActive: false }),
      });
      openView(f);
      const menu = query(f, '.mj-forms-menu--right') as HTMLElement;
      expect(btn(f, 'button[data-view-action="manage-form"]')).toBeNull();
      expect(query(f, '[data-view-separator="manage-form"]')).toBeNull();
      expect(menu.lastElementChild?.classList.contains('mj-forms-menu-sep')).toBe(false);
    });

    it('omits a leading divider when Advanced... is the only item inside the View menu', () => {
      const f = render({
        ChromeLayout: 'left-nav',
        ShowManageForm: true,
        Provider: makeManageFormProvider({ authorized: true, owner: true }),
        Config: {
          ...DEFAULT_TOOLBAR_CONFIG,
          ShowSectionFilter: false,
          ShowSectionManager: false,
          ShowWidthToggle: false,
          ShowFormVariantPicker: false,
        },
      });
      expect(btn(f, 'button[title="Sections and layout"]')).not.toBeNull();
      openView(f);
      const menu = query(f, '.mj-forms-menu--right') as HTMLElement;
      expect(btn(f, 'button[data-view-action="manage-form"]')).not.toBeNull();
      expect(query(f, '[data-view-separator="manage-form"]')).toBeNull();
      expect(menu.firstElementChild?.classList.contains('mj-forms-menu-sep')).toBe(false);
    });
  });

  describe('record cloning', () => {
    const CLONE_ENTITY = { ...ENTITY_INFO, Name: 'MJ: Users', DisplayNameOrName: 'Users', CloneConfig: { Enabled: true } } as unknown as EntityInfo;
    const CLONE_RECORD = { ...RECORD, EntityInfo: CLONE_ENTITY } as unknown as BaseEntity;
    const CLONE_ON = { ShowCloneButton: true, ShowEditButton: true };

    const renderClone = (canClone: boolean, inputs: Record<string, unknown> = {}) => {
      const service = {
        DescribeRecord: vi.fn().mockResolvedValue({ CanClone: canClone, Relationships: [] }),
        PlanClone: vi.fn(),
        ExecuteClone: vi.fn(),
        GetLineage: vi.fn(),
      };
      const f = renderComponentFixture(MjFormToolbarComponent, {
        declarations: [MjFormToolbarComponent],
        imports: [RecordCloneSlideInComponent, MJConfirmDialogComponent],
        providers: [{ provide: RecordCloneService, useValue: service }],
        inputs: { Record: CLONE_RECORD, EntityInfo: CLONE_ENTITY, UserCanEdit: true, Config: CLONE_ON, ...inputs },
      });
      f.componentInstance.ExpandToolbarForSession();
      f.detectChanges();
      return { f, service };
    };
    const settle = async (f: Fx) => { f.detectChanges(); await tick(); f.detectChanges(); };
    const cloneBtn = (f: Fx) => { if (!btn(f, 'button[title^="Clone this"]')) openMore(f); return btn(f, 'button[title^="Clone this"]'); };

    it('shows Clone when the config turns it on and Describe allows it', async () => {
      const { f, service } = renderClone(true);
      await settle(f);
      expect(service.DescribeRecord.mock.calls[0][0]).toEqual({ EntityName: 'MJ: Users' });
      expect(cloneBtn(f)).not.toBeNull();
    });

    it('hides Clone when Describe refuses', async () => {
      const { f } = renderClone(false);
      await settle(f);
      expect(cloneBtn(f)).toBeNull();
    });

    it('hides Clone and skips the server call when ShowCloneButton is off', async () => {
      const { f, service } = renderClone(true, { Config: { ShowEditButton: true } });
      await settle(f);
      expect(service.DescribeRecord).not.toHaveBeenCalled();
      expect(cloneBtn(f)).toBeNull();
    });

    it('skips the server call for entities whose clone config is not enabled', async () => {
      const entity = { ...CLONE_ENTITY, CloneConfig: null } as unknown as EntityInfo;
      const { f, service } = renderClone(true, { Record: { ...RECORD, EntityInfo: entity }, EntityInfo: entity });
      await settle(f);
      expect(service.DescribeRecord).not.toHaveBeenCalled();
    });

    it('hides Clone for unsaved records', async () => {
      const { f } = renderClone(true, { Record: { ...CLONE_RECORD, IsSaved: false } });
      await settle(f);
      expect(cloneBtn(f)).toBeNull();
    });

    it('opens the slide-in on click unless BeforeClone cancels', async () => {
      const { f } = renderClone(true);
      await settle(f);

      const sub = f.componentInstance.BeforeClone.subscribe((e: BeforeCloneEventArgs) => (e.Cancel = true));
      cloneBtn(f)!.click();
      expect(f.componentInstance.IsClonePanelOpen).toBe(false);

      sub.unsubscribe();
      cloneBtn(f)!.click();
      expect(f.componentInstance.IsClonePanelOpen).toBe(true);
    });

    it('does not reopen the slide-in by itself after the record switches entity', async () => {
      const { f } = renderClone(true);
      await settle(f);
      cloneBtn(f)!.click();
      expect(f.componentInstance.IsClonePanelOpen).toBe(true);

      const other = { ...CLONE_ENTITY, Name: 'MJ: Roles' } as unknown as EntityInfo;
      f.componentInstance.Record = { ...RECORD, EntityInfo: other } as unknown as BaseEntity;
      await settle(f);

      expect(f.componentInstance.IsClonePanelOpen).toBe(false);
    });

    it('closes the slide-in when the form moves to another record of the same entity', async () => {
      const { f } = renderClone(true);
      await settle(f);
      cloneBtn(f)!.click();
      expect(f.componentInstance.IsClonePanelOpen).toBe(true);

      f.componentInstance.Record = { ...CLONE_RECORD, PrimaryKey: { ToConcatenatedString: () => 'PK2' } } as unknown as BaseEntity;
      await settle(f);

      expect(f.componentInstance.IsClonePanelOpen).toBe(false);
    });

    it('turns a clone navigation request into a record Navigate event', async () => {
      const { f } = renderClone(true);
      await settle(f);
      const out = capture(f.componentInstance.Navigate);

      f.componentInstance.OnCloneNavigate({ Kind: 'record', EntityName: 'MJ: Users', RecordKey: 'ID|u-2' });

      const nav = out[0] as RecordNavigationEvent;
      expect(nav.Kind).toBe('record');
      expect(nav.EntityName).toBe('MJ: Users');
      expect(nav.OpenInNewTab).toBe(true);
      expect(nav.PrimaryKey.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: 'u-2' }]);
    });
  });

  describe('dynamic toolbar customization & items', () => {
    it('renders registered custom action buttons with text, icon, and primary styling', () => {
      const registeredItems = [
        {
          Key: 'confirm-order',
          Text: 'Confirm Order',
          Icon: 'fa-solid fa-check-double',
          Variant: 'primary' as const,
          Order: 5,
        },
      ];

      const f = render({ RegisteredItems: registeredItems });
      const confirmBtn = btn(f, '.mj-forms-btn--primary');
      expect(confirmBtn).not.toBeNull();
      expect(confirmBtn?.textContent?.trim()).toContain('Confirm Order');
      expect(confirmBtn?.querySelector('.fa-check-double')).not.toBeNull();
    });

    it('orders custom items before standard items when Order is lower', () => {
      const registeredItems = [
        {
          Key: 'confirm-order',
          Text: 'Confirm Order',
          Icon: 'fa-solid fa-check-double',
          Variant: 'primary' as const,
          Order: 5, // before Edit (Order 10)
        },
      ];

      const f = render({ RegisteredItems: registeredItems });
      const buttons = queryAll(f, '.mj-forms-toolbar-group > button');
      expect(buttons.length).toBeGreaterThan(1);
      expect(buttons[0].textContent?.trim()).toContain('Confirm Order');
      expect(buttons[1].getAttribute('title')).toBe('Edit this Record');
    });

    it('evaluates dynamic Visible predicate function to hide items', () => {
      const registeredItems = [
        {
          Key: 'confirm-order',
          Text: 'Confirm Order',
          Visible: () => false,
        },
      ];

      const f = render({ RegisteredItems: registeredItems });
      expect(queryAll(f, 'button').some((b) => b.textContent?.includes('Confirm Order'))).toBe(false);
    });

    it('evaluates dynamic Visible predicate function to show items', () => {
      const registeredItems = [
        {
          Key: 'confirm-order',
          Text: 'Confirm Order',
          Visible: () => true,
        },
      ];

      const f = render({ RegisteredItems: registeredItems });
      expect(queryAll(f, 'button').some((b) => b.textContent?.includes('Confirm Order'))).toBe(true);
    });

    it('evaluates dynamic Disabled reason string predicate and sets tooltip', () => {
      const registeredItems = [
        {
          Key: 'confirm-order',
          Text: 'Confirm Order',
          Disabled: () => 'Order must have at least one line',
        },
      ];

      const f = render({ RegisteredItems: registeredItems });
      const confirmBtn = btn(f, 'button:has(.mj-forms-btn-text)');
      expect(confirmBtn).not.toBeNull();
      expect(confirmBtn?.hasAttribute('disabled')).toBe(true);
      expect(confirmBtn?.getAttribute('title')).toBe('Order must have at least one line');
    });

    it('renders loading spinner and disables button when IsLoading is true', () => {
      const registeredItems = [
        {
          Key: 'confirm-order',
          Text: 'Confirm Order',
          IsLoading: true,
        },
      ];

      const f = render({ RegisteredItems: registeredItems });
      const confirmBtn = btn(f, 'button:has(.mj-forms-btn-text)');
      expect(confirmBtn?.hasAttribute('disabled')).toBe(true);
      expect(confirmBtn?.querySelector('.fa-spinner.fa-spin')).not.toBeNull();
    });

    it('applies dynamic item overrides to hide delete and disable edit', () => {
      const overrides = new Map([
        ['delete', { Visible: false }],
        ['edit', { Disabled: 'Cannot edit posted record' }],
      ]);

      const f = render({ ItemOverrides: overrides });
      expect(btn(f, 'button[title="Delete this Record"]')).toBeNull();

      const editBtn = btn(f, 'button[title="Cannot edit posted record"]');
      expect(editBtn).not.toBeNull();
      expect(editBtn?.hasAttribute('disabled')).toBe(true);
    });

    it('triggers ToolbarItemClick and OnClick handler when custom button is clicked', async () => {
      let clicked = false;
      const registeredItems = [
        {
          Key: 'custom-action',
          Text: 'Custom Action',
          OnClick: () => {
            clicked = true;
          },
        },
      ];

      const f = render({ RegisteredItems: registeredItems });
      const out = capture(f.componentInstance.ToolbarItemClick);
      const customBtn = btn(f, 'button:has(.mj-forms-btn-text)');
      customBtn?.click();

      expect(clicked).toBe(true);
      expect(out.length).toBe(1);
      expect(out[0].ItemKey).toBe('custom-action');
    });
  });

  describe('toolbar auto-hide and visibility pinning', () => {
    /** Auto-hide is a phone-width behavior: jsdom has no matchMedia, so stub the breakpoint. */
    const useViewport = (mobile: boolean) => {
      window.matchMedia = ((q: string) => ({
        matches: mobile && q.includes('768'),
        media: q, onchange: null,
        addListener: () => undefined, removeListener: () => undefined,
        addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;
    };
    beforeEach(() => useViewport(true));
    afterEach(() => { delete (window as { matchMedia?: unknown }).matchMedia; });

    it('renders the full toolbar at desktop width with no auto-hide controls, whatever the pin state says', () => {
      useViewport(false);
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      expect(f.componentInstance.IsToolbarExpanded).toBe(true);
      expect(query(f, '.mj-forms-toolbar')).not.toBeNull();
      expect(query(f, '.mj-forms-toolbar-collapsed-pill')).toBeNull();
      expect(query(f, '.mj-forms-toolbar-collapse-btn')).toBeNull();
      openView(f);
      expect(query(f, '[data-toolbar-pin="global"]')).toBeNull();
      expect(query(f, '[data-toolbar-pin="entity"]')).toBeNull();
      expect(query(f, '[data-toolbar-collapse="menu"]')).toBeNull();
    });

    it('opens More and View as bottom sheets at phone width, not dropdowns', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      f.componentInstance.ExpandToolbarForSession();
      f.detectChanges();
      openMore(f);
      expect(query(f, 'mj-bottom-sheet .mj-forms-menu--sheet')).not.toBeNull();
      expect(query(f, '.mj-forms-menu--left')).toBeNull();
      expect(btn(f, 'button[title="Delete this Record"]')).not.toBeNull();
      openView(f);
      expect(queryAll(f, 'mj-bottom-sheet .mj-forms-menu--sheet').length).toBe(1);
      expect(query(f, '.mj-forms-menu--right')).toBeNull();
      expect(query(f, '[data-toolbar-pin="global"]')).not.toBeNull();
    });

    it('closing the sheet from its scrim clears the menu state', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      f.componentInstance.ExpandToolbarForSession();
      f.detectChanges();
      openMore(f);
      expect(f.componentInstance.MoreMenuOpen).toBe(true);
      f.componentInstance.OnMenuSheetVisibleChange('more', false);
      f.detectChanges();
      expect(f.componentInstance.MoreMenuOpen).toBe(false);
      expect(query(f, 'mj-bottom-sheet .mj-forms-menu--sheet')).toBeNull();
    });

    it('keeps More and View as dropdowns at desktop width', () => {
      useViewport(false);
      const f = render();
      openMore(f);
      expect(query(f, '.mj-forms-menu--left')).not.toBeNull();
      expect(query(f, 'mj-bottom-sheet .mj-forms-menu--sheet')).toBeNull();
      openView(f);
      expect(query(f, '.mj-forms-menu--right')).not.toBeNull();
      expect(query(f, 'mj-bottom-sheet .mj-forms-menu--sheet')).toBeNull();
    });

    it('shows the pin and hide controls in the View menu at phone width', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      f.componentInstance.ExpandToolbarForSession();
      f.detectChanges();
      expect(query(f, '.mj-forms-toolbar-collapse-btn')).not.toBeNull();
      openView(f);
      expect(query(f, '[data-toolbar-pin="global"]')).not.toBeNull();
      expect(query(f, '[data-toolbar-collapse="menu"]')).not.toBeNull();
    });

    it('shows the Form mode switch row in the More sheet at phone width when FormModeSwitch is set, flips label with Mode, and calls Switch with the other mode', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const sw = vi.fn().mockReturnValue(true);
      const f = renderRaw({ EditMode: false, FormModeSwitch: { Mode: 'default', Switch: sw } });
      f.componentInstance.ExpandToolbarForSession();
      f.detectChanges();
      openMore(f);

      const findModeBtn = () =>
        queryAll(f, '.mj-forms-menu-item').find((b) =>
          b.textContent?.includes('Open standard form') || b.textContent?.includes('Back to custom view')
        ) as HTMLElement | undefined;

      const btnDefault = findModeBtn();
      expect(btnDefault).toBeDefined();
      expect(btnDefault?.textContent).toContain('Open standard form');
      expect(btnDefault?.querySelector('.fa-table-list')).not.toBeNull();

      btnDefault!.click();
      f.detectChanges();
      expect(sw).toHaveBeenCalledWith('standard');
      expect(f.componentInstance.MoreMenuOpen).toBe(false);

      // Standard mode flips label & icon; if Switch returns false (unsaved guard refuses), menu stays open
      const swRefuse = vi.fn().mockReturnValue(false);
      f.componentRef.setInput('FormModeSwitch', { Mode: 'standard', Switch: swRefuse });
      f.detectChanges();
      openMore(f);

      const btnStandard = findModeBtn();
      expect(btnStandard?.textContent).toContain('Back to custom view');
      expect(btnStandard?.querySelector('.fa-wand-magic-sparkles')).not.toBeNull();
      btnStandard!.click();
      f.detectChanges();
      expect(swRefuse).toHaveBeenCalledWith('default');
      expect(f.componentInstance.MoreMenuOpen).toBe(true);
    });

    it('shows the Form mode switch row in the More menu at desktop width (and not in View) and keeps ShowMoreMenu true', () => {
      useViewport(false);
      const sw = vi.fn().mockReturnValue(true);
      const desktop = render({ FormModeSwitch: { Mode: 'default', Switch: sw } });
      expect(desktop.componentInstance.ShowMoreMenu).toBe(true);

      // Not in View menu
      openView(desktop);
      const viewModeBtn = queryAll(desktop, '.mj-forms-menu-item').find((b) =>
        b.textContent?.includes('Open standard form') || b.textContent?.includes('Back to custom view')
      );
      expect(viewModeBtn).toBeUndefined();

      // Present in More menu across desktop viewports
      openMore(desktop);
      const moreModeBtn = query(desktop, '[data-form-mode-switch="true"]') as HTMLButtonElement | null;
      expect(moreModeBtn).not.toBeNull();
      expect(moreModeBtn?.textContent).toContain('Open standard form');
      moreModeBtn!.click();
      desktop.detectChanges();
      expect(sw).toHaveBeenCalledWith('standard');
      expect(desktop.componentInstance.MoreMenuOpen).toBe(false);
    });

    it('defaults to collapsed pill in Read Mode when mj.form.toolbar.visibility is unset', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      expect(f.componentInstance.IsToolbarExpanded).toBe(false);
      const pill = query(f, '.mj-forms-toolbar-collapsed-pill');
      expect(pill).not.toBeNull();
      expect(pill!.classList.contains('mj-forms-toolbar-collapsed-pill--rail')).toBe(false);
      expect(query(f, '.mj-forms-toolbar')).toBeNull();

      f.componentRef.setInput('ChromeLayout', 'left-nav');
      f.detectChanges();
      expect(query(f, '.mj-forms-toolbar-collapsed-pill--rail')).not.toBeNull();
    });

    it('still collapses to the pill in Read Mode on an IS-A entity (the hierarchy breadcrumb is its own row)', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const parent = { Name: 'Organizations', DisplayNameOrName: 'Organizations', ParentChain: [], ChildEntities: [], Fields: [] } as unknown as EntityInfo;
      const f = renderRaw({ EditMode: false, EntityInfo: { ...ENTITY_INFO, ParentChain: [parent] } as unknown as EntityInfo });
      expect(f.componentInstance.IsInHierarchy).toBe(true);
      expect(f.componentInstance.IsToolbarExpanded).toBe(false);
      expect(query(f, '.mj-forms-toolbar-collapsed-pill')).not.toBeNull();
      expect(query(f, '.mj-forms-toolbar')).toBeNull();
    });

    it('emits EditModeChange(true) in 1 click when Edit on the collapsed pill is clicked', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      const out = capture(f.componentInstance.EditModeChange);
      const pillEditBtn = btn(f, '.mj-forms-collapsed-btn--edit');
      expect(pillEditBtn).not.toBeNull();
      pillEditBtn!.click();
      expect(out).toEqual([true]);
    });

    it('reveals the full .mj-forms-toolbar for the session when the expand button is clicked', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      const expandBtn = btn(f, '.mj-forms-collapsed-btn--expand');
      expect(expandBtn).not.toBeNull();
      expandBtn!.click();
      f.detectChanges();
      expect(f.componentInstance.IsToolbarExpanded).toBe(true);
      expect(query(f, '.mj-forms-toolbar')).not.toBeNull();
      expect(query(f, '.mj-forms-toolbar-collapsed-pill')).toBeNull();
    });

    it('always renders the edit banner when EditMode is true, regardless of pin state', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: true });
      expect(f.componentInstance.IsToolbarExpanded).toBe(true);
      expect(query(f, '.mj-forms-edit-banner')).not.toBeNull();
      expect(btn(f, 'button[title="Save Changes"]')).not.toBeNull();
      expect(btn(f, 'button[title="Discard Changes"]')).not.toBeNull();
    });

    const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    it('hiding the toolbar while the global pin is on writes an entity override and leaves GlobalPinned alone', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_VISIBILITY_SETTING_KEY ? JSON.stringify({ Version: 1, GlobalPinned: true }) : undefined
      );
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = renderRaw({ EditMode: false });
      expect(f.componentInstance.IsToolbarExpanded).toBe(true);
      btn(f, '.mj-forms-toolbar-collapse-btn')!.click();
      f.detectChanges();
      expect(save).toHaveBeenCalledWith(
        TOOLBAR_VISIBILITY_SETTING_KEY,
        JSON.stringify({ Version: 1, GlobalPinned: true, EntityPinned: { 'MJ: Entities': false } })
      );
      expect(f.componentInstance.IsGlobalToolbarPinned).toBe(true);
      expect(f.componentInstance.IsToolbarExpanded).toBe(false);
      expect(query(f, '.mj-forms-toolbar-collapsed-pill')).not.toBeNull();
    });

    it('hiding the toolbar pinned only for this entity removes the entity entry and keeps the global pin off', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_VISIBILITY_SETTING_KEY
          ? JSON.stringify({ Version: 1, GlobalPinned: false, EntityPinned: { 'MJ: Entities': true, 'MJ: Users': true } })
          : undefined
      );
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = renderRaw({ EditMode: false });
      expect(f.componentInstance.IsToolbarExpanded).toBe(true);
      f.componentInstance.CollapseToolbarForSession();
      f.detectChanges();
      expect(save).toHaveBeenCalledWith(
        TOOLBAR_VISIBILITY_SETTING_KEY,
        JSON.stringify({ Version: 1, GlobalPinned: false, EntityPinned: { 'MJ: Users': true } })
      );
      expect(f.componentInstance.IsToolbarExpanded).toBe(false);
    });

    it('hiding the toolbar pinned for this entity on top of the global pin overrides the entity to false', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_VISIBILITY_SETTING_KEY
          ? JSON.stringify({ Version: 1, GlobalPinned: true, EntityPinned: { 'MJ: Entities': true } })
          : undefined
      );
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = renderRaw({ EditMode: false });
      f.componentInstance.CollapseToolbarForSession();
      f.detectChanges();
      expect(save).toHaveBeenCalledWith(
        TOOLBAR_VISIBILITY_SETTING_KEY,
        JSON.stringify({ Version: 1, GlobalPinned: true, EntityPinned: { 'MJ: Entities': false } })
      );
      expect(f.componentInstance.IsToolbarExpanded).toBe(false);
    });

    it('hiding an unpinned, session-expanded toolbar writes nothing', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = renderRaw({ EditMode: false });
      f.componentInstance.ExpandToolbarForSession();
      f.detectChanges();
      f.componentInstance.CollapseToolbarForSession();
      f.detectChanges();
      expect(save).not.toHaveBeenCalled();
      expect(f.componentInstance.IsToolbarExpanded).toBe(false);
    });

    it('moves focus to the hide chevron on expand and back to the "…" button on collapse', async () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const f = renderRaw({ EditMode: false });
      document.body.appendChild(f.nativeElement);
      try {
        const expand = btn(f, '.mj-forms-collapsed-btn--expand')!;
        expand.focus();
        expand.click();
        f.detectChanges();
        await tick();
        expect(document.activeElement).toBe(query(f, '.mj-forms-toolbar-collapse-btn'));

        btn(f, '.mj-forms-toolbar-collapse-btn')!.click();
        f.detectChanges();
        await tick();
        expect(document.activeElement).toBe(query(f, '.mj-forms-collapsed-btn--expand'));
      } finally {
        f.nativeElement.remove();
      }
    });

    it('ToggleGlobalToolbarPin() writes GlobalPinned: true to UserInfoEngine under mj.form.toolbar.visibility', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = renderRaw({ EditMode: false });

      f.componentInstance.ToggleGlobalToolbarPin();
      f.detectChanges();

      expect(f.componentInstance.IsGlobalToolbarPinned).toBe(true);
      expect(f.componentInstance.IsToolbarPinnedOpen).toBe(true);
      openView(f);
      expect(query(f, '[data-toolbar-pin="entity"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(f.componentInstance.IsToolbarExpanded).toBe(true);
      expect(save).toHaveBeenCalledWith(
        TOOLBAR_VISIBILITY_SETTING_KEY,
        JSON.stringify({ Version: 1, GlobalPinned: true })
      );
    });

    it('ToggleEntityToolbarPin() writes EntityPinned[entityName] to UserInfoEngine and overrides GlobalPinned', () => {
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
        key === TOOLBAR_VISIBILITY_SETTING_KEY
          ? JSON.stringify({ Version: 1, GlobalPinned: true })
          : undefined
      );
      const save = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
      const f = renderRaw({ EditMode: false });

      expect(f.componentInstance.IsGlobalToolbarPinned).toBe(true);
      expect(f.componentInstance.IsToolbarPinnedOpen).toBe(true);
      openView(f);
      expect(query(f, '[data-toolbar-pin="entity"]')?.getAttribute('aria-pressed')).toBe('true');

      // Toggling entity pin when GlobalPinned is true sets EntityPinned['MJ: Entities'] = false, overriding GlobalPinned
      f.componentInstance.ToggleEntityToolbarPin();
      f.detectChanges();

      expect(f.componentInstance.EntityToolbarPinState).toBe(false);
      expect(f.componentInstance.IsToolbarPinnedOpen).toBe(false);
      expect(f.componentInstance.IsToolbarExpanded).toBe(false);
      expect(save).toHaveBeenLastCalledWith(
        TOOLBAR_VISIBILITY_SETTING_KEY,
        JSON.stringify({ Version: 1, GlobalPinned: true, EntityPinned: { 'MJ: Entities': false } })
      );

      // Toggling entity pin again flips EntityPinned['MJ: Entities'] = true
      f.componentInstance.ToggleEntityToolbarPin();
      f.detectChanges();

      expect(f.componentInstance.EntityToolbarPinState).toBe(true);
      expect(f.componentInstance.IsToolbarPinnedOpen).toBe(true);
      expect(f.componentInstance.IsToolbarExpanded).toBe(true);
      expect(save).toHaveBeenLastCalledWith(
        TOOLBAR_VISIBILITY_SETTING_KEY,
        JSON.stringify({ Version: 1, GlobalPinned: true, EntityPinned: { 'MJ: Entities': true } })
      );
    });
  });
});


/**
 * `right` and `overflow` were both declared in the public placement type and neither was
 * drawn — an item registered for either rendered nowhere, with nothing to tell the caller
 * that had happened. A registered item has to appear somewhere.
 */
describe('MjFormToolbarComponent (DOM) — items placed beside the section controls', () => {
    const item = (over: Partial<FormToolbarItemConfig> = {}): FormToolbarItemConfig => ({
        Key: 'manage-form-panels',
        Text: 'Panels',
        Description: 'Turn off or remove the panels added to this form',
        Icon: 'fa-solid fa-layer-group',
        Mode: 'both',
        Placement: 'right',
        ...over,
    });

    const rightButtons = (f: Fx) =>
        (f.componentInstance.ResolvedRightItems as Array<{ Key: string }>).map((i) => i.Key);

    it('draws an item placed on the right', () => {
        const f = render({ RegisteredItems: [item()] });
        expect(rightButtons(f)).toEqual(['manage-form-panels']);
        expect((f.nativeElement as HTMLElement).textContent).toContain('Panels');
    });

    // The More menu lists only `actions` items, so those items join the right group rather than vanish.
    it('draws an item placed in the overflow group there too', () => {
        const f = render({ RegisteredItems: [item({ Placement: 'overflow' })] });
        expect(rightButtons(f)).toEqual(['manage-form-panels']);
    });

    it('keeps it out of the record-action group', () => {
        const f = render({ RegisteredItems: [item()] });
        const actions = (f.componentInstance.ResolvedActionItems as Array<{ Key: string }>).map((i) => i.Key);
        expect(actions).not.toContain('manage-form-panels');
    });

    it('raises the click like any other toolbar item', async () => {
        const clicked = vi.fn();
        const f = render({ RegisteredItems: [item({ OnClick: clicked })] });
        const right = f.componentInstance.ResolvedRightItems[0];
        await f.componentInstance.OnToolbarItemClick(right, new MouseEvent('click'));
        expect(clicked).toHaveBeenCalled();
    });
});
