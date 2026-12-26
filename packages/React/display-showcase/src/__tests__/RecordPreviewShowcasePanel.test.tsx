import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../components/App.js';

describe('Record previews in the disconnected showcase', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it.each(['0', 'false'])('stays disconnected with autoconnect=%s', value => {
    window.history.replaceState(null, '', '/?autoconnect=' + value);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(<App />);
    expect(screen.getByTestId('state-disconnected')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(within(screen.getByRole('region', { name: 'Record previews' })).getAllByRole('button')).toHaveLength(3);
  });

  it('copies the full key, saves edits to the chip, card and inspector, and dismisses on Escape', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<App AutoConnect={false} />);
    const person = screen.getByRole('button', { name: /Mathieu Grantham/ });
    fireEvent.mouseEnter(person);
    const dialog = await screen.findByRole('dialog', { name: /Mathieu Grantham/ });
    fireEvent.click(within(dialog).getByLabelText('Copy Record ID'));
    expect(await within(dialog).findByText('Copied!')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('187c5126-6543-4741-9397-1a7bdf87320d');
    fireEvent.click(within(dialog).getByLabelText('Quick edit summary fields'));
    fireEvent.input(within(dialog).getByLabelText('Edit Person name'), { target: { value: 'Matt Grantham' } });
    fireEvent.input(within(dialog).getByLabelText('Edit City'), { target: { value: 'Milwaukee' } });
    fireEvent.click(within(dialog).getByText('Save'));
    expect(person.textContent).toContain('Matt Grantham');
    expect(within(dialog).getByText('Matt Grantham')).toBeTruthy();
    expect(within(dialog).getByText('Milwaukee')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByTestId('sheet-tab-events'));
    expect(screen.getByText('RecordPreview.AfterQuickEditSaved')).toBeTruthy();
    expect(screen.getByText(/"City":"Milwaukee"/)).toBeTruthy();
    fireEvent.mouseEnter(person);
    expect(await screen.findByRole('dialog', { name: /Matt Grantham/ })).toBeTruthy();
  });
});
