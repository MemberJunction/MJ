import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FileStorageEngineBase } from '@memberjunction/core-entities';
import { query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { FileStorageModule } from '../module';
import { FileBrowserComponent } from './file-browser.component';

describe('FileBrowserComponent (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(FileStorageEngineBase.Instance, 'Config').mockImplementation(() => new Promise<void>(() => {}));
  });

  it('renders accounts sidebar, folder tree panel, and toggles sidebar visibility', () => {
    const fixture = renderComponentFixture(FileBrowserComponent, {
      imports: [FileStorageModule],
    });
    expect(query(fixture, '.file-browser')).not.toBeNull();
    expect(query(fixture, 'mj-storage-providers-list')).not.toBeNull();
    expect(query(fixture, 'mj-folder-tree')).not.toBeNull();
    expect(fixture.componentInstance.IsSidebarCollapsed).toBe(false);

    fixture.componentInstance.ToggleSidebar();
    expect(fixture.componentInstance.IsSidebarCollapsed).toBe(true);
  });
});
