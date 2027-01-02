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
    expect(comp.IsDrawerViewport).toBe(true);
    expect(comp.IsSidebarCollapsed).toBe(true);
    expect(comp.IsDrawerOpen).toBe(false);

    // Toggle open
    expect(query(fixture, '[data-testid="file-browser-drawer-toggle"]')).not.toBeNull();
    click(fixture, '[data-testid="file-browser-drawer-toggle"]');
    fixture.detectChanges();
    expect(comp.IsDrawerOpen).toBe(true);

    // Backdrop click closes drawer
    expect(query(fixture, '[data-testid="file-browser-backdrop"]')).not.toBeNull();
    click(fixture, '[data-testid="file-browser-backdrop"]');
    fixture.detectChanges();
    expect(comp.IsDrawerOpen).toBe(false);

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

    // Resizing back to desktop restores expanded desktop sidebar
    setViewportWidth(1280);
    fixture.detectChanges();
    expect(comp.IsDrawerViewport).toBe(false);
    expect(comp.IsSidebarCollapsed).toBe(false);
  });
});
