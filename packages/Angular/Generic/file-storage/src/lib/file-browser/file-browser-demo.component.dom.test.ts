import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FileStorageEngineBase } from '@memberjunction/core-entities';
import { query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { FileStorageModule } from '../module';
import { FileBrowserDemoComponent } from './file-browser-demo.component';

describe('FileBrowserDemoComponent (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(FileStorageEngineBase.Instance, 'Config').mockImplementation(() => new Promise<void>(() => {}));
  });

  it('renders the demo heading and embedded mj-file-browser shell', () => {
    const fixture = renderComponentFixture(FileBrowserDemoComponent, {
      imports: [FileStorageModule],
    });
    expect(fixture.nativeElement.textContent).toContain('File Browser Demo');
    expect(query(fixture, 'mj-file-browser')).not.toBeNull();
  });
});
