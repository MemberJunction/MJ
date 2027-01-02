import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FileStorageEngineBase } from '@memberjunction/core-entities';
import { click, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { FileStorageModule } from '../module';
import { FileBrowserComponent } from './file-browser.component';

describe('FileBrowserComponent (DOM)', () => {
  const originalInnerWidth = window.innerWidth;

  function setViewportWidth(width: number): void {
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: width,
    });
    window.dispatchEvent(new Event('resize'));
  }

  beforeEach(() => {
    vi.spyOn(FileStorageEngineBase.Instance, 'Config').mockImplementation(() => new Promise<void>(() => {}));
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: originalInnerWidth,
    });
  });

  it('renders accounts sidebar, folder tree panel, and toggles sidebar visibility on desktop', () => {
    setViewportWidth(1280);
    const fixture = renderComponentFixture(FileBrowserComponent, {
      imports: [FileStorageModule],
    });
    expect(query(fixture, '.file-browser')).not.toBeNull();
    expect(query(fixture, 'mj-storage-providers-list')).not.toBeNull();
    expect(query(fixture, 'mj-folder-tree')).not.toBeNull();
    expect(fixture.componentInstance.IsDrawerViewport).toBe(false);
    expect(fixture.componentInstance.IsSidebarCollapsed).toBe(false);

    fixture.componentInstance.ToggleSidebar();
    expect(fixture.componentInstance.IsSidebarCollapsed).toBe(true);
  });

  it('starts collapsed as a slide-over drawer at <=960px and closes via backdrop click, Escape, folder selection, or desktop resize', () => {
    setViewportWidth(768);
    const fixture = renderComponentFixture(FileBrowserComponent, {
      imports: [FileStorageModule],
    });
    const comp = fixture.componentInstance;
    const sidebar = query(fixture, '[data-testid="file-browser-sidebar"]') as HTMLElement | null;
    expect(sidebar).not.toBeNull();
    expect(comp.IsDrawerViewport).toBe(true);
    expect(comp.IsSidebarCollapsed).toBe(true);
    expect(comp.IsDrawerOpen).toBe(false);
    // Collapsed mobile drawer must be inert & aria-hidden so hidden controls stay out of Tab order
    expect(sidebar!.hasAttribute('inert')).toBe(true);
    expect(sidebar!.getAttribute('aria-hidden')).toBe('true');

    // Toggle open
    expect(query(fixture, '[data-testid="file-browser-drawer-toggle"]')).not.toBeNull();
    click(fixture, '[data-testid="file-browser-drawer-toggle"]');
    fixture.detectChanges();
    expect(comp.IsDrawerOpen).toBe(true);
    expect(sidebar!.hasAttribute('inert')).toBe(false);
    expect(sidebar!.getAttribute('aria-hidden')).toBeNull();

    // Tab containment wraps focus back inside the open drawer
    const closeBtn = query(fixture, '[data-testid="file-browser-drawer-close"]') as HTMLButtonElement | null;
    expect(closeBtn).not.toBeNull();
    closeBtn!.focus();
    const shiftTabEvent = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true, bubbles: true });
    sidebar!.dispatchEvent(shiftTabEvent);
    expect(shiftTabEvent.defaultPrevented).toBe(true);
    expect(sidebar!.contains(document.activeElement)).toBe(true);

    // Backdrop click closes drawer and restores inert
    expect(query(fixture, '[data-testid="file-browser-backdrop"]')).not.toBeNull();
    click(fixture, '[data-testid="file-browser-backdrop"]');
    fixture.detectChanges();
    expect(comp.IsDrawerOpen).toBe(false);
    expect(sidebar!.hasAttribute('inert')).toBe(true);

    // Escape closes drawer
    comp.ToggleSidebar();
    fixture.detectChanges();
    expect(comp.IsDrawerOpen).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(comp.IsDrawerOpen).toBe(false);

    // Selecting a folder auto-closes drawer on narrow viewport
    comp.ToggleSidebar();
    expect(comp.IsDrawerOpen).toBe(true);
    comp.OnFolderSelected('/Reports');
    expect(comp.SelectedFolderPath).toBe('/Reports');
    expect(comp.IsDrawerOpen).toBe(false);

    // Resizing back to desktop restores expanded desktop sidebar without inert
    setViewportWidth(1280);
    fixture.detectChanges();
    expect(comp.IsDrawerViewport).toBe(false);
    expect(comp.IsSidebarCollapsed).toBe(false);
    expect(sidebar!.hasAttribute('inert')).toBe(false);
    expect(sidebar!.getAttribute('aria-hidden')).toBeNull();
  });

  it('hosts Storage Administration dialog outside the sidebar drawer so drawer collapse/inert never traps it', () => {
    setViewportWidth(1280);
    const fixture = renderComponentFixture(FileBrowserComponent, {
      imports: [FileStorageModule],
    });
    const comp = fixture.componentInstance;
    const sidebar = query(fixture, '[data-testid="file-browser-sidebar"]') as HTMLElement | null;
    expect(sidebar).not.toBeNull();

    // Open admin dialog via sidebar providers list delegation
    expect(comp.StorageProvidersList).toBeDefined();
    comp.StorageProvidersList!.OpenAdminDialog('providers');
    fixture.detectChanges();

    expect(comp.IsAdminDialogOpen).toBe(true);
    expect(comp.AdminDialogTab).toBe('providers');
    const adminDialog = query(fixture, '[data-testid="file-browser-admin-dialog"]');
    expect(adminDialog).not.toBeNull();
    // Critical: dialog must NOT be nested inside the transformed/inert sidebar drawer
    expect(sidebar!.contains(adminDialog)).toBe(false);

    // Resizing from desktop to <=960px collapses & inerts the sidebar drawer while keeping the admin dialog outside it
    setViewportWidth(768);
    fixture.detectChanges();
    expect(comp.IsDrawerViewport).toBe(true);
    expect(sidebar!.hasAttribute('inert')).toBe(true);
    const adminDialogAfterResize = query(fixture, '[data-testid="file-browser-admin-dialog"]');
    expect(adminDialogAfterResize).not.toBeNull();
    expect(sidebar!.contains(adminDialogAfterResize)).toBe(false);
  });
});
