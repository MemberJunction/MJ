import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { WhiteboardState } from '@memberjunction/ng-whiteboard';
import { WhiteboardArtifactViewerComponent } from './whiteboard-artifact-viewer.component';

/** Structural stand-in for the artifact version (plugin only reads Content + Name). */
function fakeVersion(content: string, name: string): MJArtifactVersionEntity {
  return { Content: content, Name: name } as unknown as MJArtifactVersionEntity;
}

describe('WhiteboardArtifactViewerComponent — OnPrint', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('iframe').forEach((frame) => frame.remove());
  });

  it('prints through a sandboxed iframe instead of opening a window', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const state = new WhiteboardState();
    state.AddItem({ Kind: 'sticky', X: 10, Y: 20, Text: 'Print Me Note' }, 'user');
    const viewer = new WhiteboardArtifactViewerComponent();
    viewer.artifactVersion = fakeVersion(state.ToJSON(), 'Print Board');

    viewer.OnPrint();

    expect(openSpy).not.toHaveBeenCalled();
    const frame = document.querySelector('iframe[sandbox]');
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame!.getAttribute('srcdoc')).toContain('Print Me Note');
  });
});
