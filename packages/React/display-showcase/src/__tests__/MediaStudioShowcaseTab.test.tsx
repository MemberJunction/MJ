import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MediaStudioShowcaseTab } from '../components/MediaStudioShowcaseTab.js';

describe('MediaStudioShowcaseTab (L5R Display Showcase)', () => {
  afterEach(() => cleanup());

  it('renders Video, Audio, and Image ICF productions in React 19 Media Studio and switches to Media Player + TTS view', () => {
    render(<MediaStudioShowcaseTab />);

    expect(screen.getByTestId('media-studio-showcase-tab')).toBeTruthy();
    expect(screen.getByTestId('media-studio-video-view')).toBeTruthy();

    fireEvent.click(screen.getByTestId('media-showcase-kind-audio'));
    expect(screen.getByTestId('media-studio-audio-view')).toBeTruthy();

    fireEvent.click(screen.getByTestId('media-showcase-kind-image'));
    expect(screen.getByTestId('media-studio-image-view')).toBeTruthy();

    fireEvent.click(screen.getByTestId('media-showcase-sub-player'));
    expect(screen.getByTestId('media-showcase-player-tts-grid')).toBeTruthy();
    expect(screen.getByTestId('showcase-react-media-player')).toBeTruthy();
  });
});
