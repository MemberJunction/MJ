import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { WhiteboardArtifactItem } from '@memberjunction/whiteboard-core';
import { WhiteboardDiagramWidgetComponent } from './whiteboard-diagram-widget.component';

function createItem(overrides: Partial<WhiteboardArtifactItem> = {}): WhiteboardArtifactItem {
  return {
    ID: 'item-icf-diag-1',
    Kind: 'artifact',
    Author: 'user',
    Z: 1,
    X: 40,
    Y: 60,
    W: 480,
    H: 320,
    ArtifactID: '11111111-1111-4111-8111-111111111111',
    ArtifactType: 'Diagram',
    Title: 'ICF Operations Flow',
    Mode: 'Live',
    ...overrides,
  };
}

describe('WhiteboardDiagramWidgetComponent (DOM)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('mounts cleanly while hidden (Visible=false) without subscribing and exposes loading status', () => {
    TestBed.configureTestingModule({
      imports: [WhiteboardDiagramWidgetComponent],
    });
    const fixture = TestBed.createComponent(WhiteboardDiagramWidgetComponent);
    fixture.componentInstance.Item = createItem();
    fixture.componentInstance.Visible = false;
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const root = hostEl.querySelector('.wb-native-widget');
    expect(root).not.toBeNull();
    expect(root?.getAttribute('data-leaf')).toBe('Diagram');
    expect(root?.getAttribute('data-status')).toBe('loading');
    fixture.destroy();
  });
});
