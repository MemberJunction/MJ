import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../components/App.js';

describe('Wave 4A Docs / Sheets / Slides / Whiteboard Studio in React Display Showcase', () => {
  afterEach(() => {
    cleanup();
  });

  it('switches into Docs/Sheets/Slides/Whiteboard Studio and renders all 6 L1R surfaces', () => {
    render(<App AutoConnect={false} />);

    fireEvent.click(screen.getByTestId('workspace-mode-artifacts'));
    expect(screen.getByTestId('artifacts-studio')).toBeTruthy();
    expect(screen.getByTestId('mj-doc-viewer')).toBeTruthy();

    fireEvent.click(screen.getByTestId('studio-preset-slide-deck'));
    expect(screen.getByTestId('mj-slide-deck-viewer')).toBeTruthy();
    expect(screen.getByTestId('slide-counter').textContent).toContain('1 / 4');

    fireEvent.click(screen.getByTestId('studio-preset-sheet'));
    expect(screen.getByTestId('mj-sheet-viewer')).toBeTruthy();

    fireEvent.click(screen.getByTestId('studio-preset-whiteboard'));
    expect(screen.getByTestId('mj-whiteboard')).toBeTruthy();
    fireEvent.click(screen.getByTestId('studio-wb-add-agent-note'));
    expect(screen.getByTestId('mj-whiteboard').textContent).toContain('AI Co-Author Insight #1');

    fireEvent.click(screen.getByTestId('studio-preset-html-editor'));
    expect(screen.getByTestId('mj-html-editor')).toBeTruthy();

    fireEvent.click(screen.getByTestId('studio-preset-diff'));
    expect(screen.getByTestId('mj-artifact-diff-viewer')).toBeTruthy();
  });
});
