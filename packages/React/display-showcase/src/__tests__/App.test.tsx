import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../components/App.js';

describe('App (L5R React Display Showcase)', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders semantic landmarks, disconnected banner, and all 13 modality tabs', () => {
    render(<App AutoConnect={false} />);

    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByTestId('state-disconnected')).toBeTruthy();

    const tabs = screen.getAllByRole('tab');
    // 13 modality tabs + 4 property sheet tabs
    const modalityTablist = screen.getByTestId('modality-tablist');
    expect(modalityTablist.querySelectorAll('[role="tab"]')).toHaveLength(13);
    expect(tabs.length).toBe(17);
  });

  it('toggles light/dark data-theme attribute on documentElement', () => {
    render(<App AutoConnect={false} />);

    const toggleBtn = screen.getByTestId('theme-toggle-btn');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    fireEvent.click(toggleBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggleBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('supports keyboard ArrowRight/End/Home navigation across modality tabs', () => {
    render(<App AutoConnect={false} />);

    const gridTab = screen.getByTestId('modality-tab-Grid');
    gridTab.focus();

    fireEvent.keyDown(gridTab, { key: 'ArrowRight' });
    expect(screen.getByTestId('modality-tab-Cards').getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(screen.getByTestId('modality-tab-Cards'), { key: 'End' });
    expect(screen.getByTestId('modality-tab-Hierarchy').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('hierarchy-mode-tree')).toBeTruthy();

    fireEvent.keyDown(screen.getByTestId('modality-tab-Hierarchy'), { key: 'Home' });
    expect(screen.getByTestId('modality-tab-Grid').getAttribute('aria-selected')).toBe('true');
  });

  it('updates canonical JSON inside the live Display Property Sheet', () => {
    render(<App AutoConnect={false} />);

    fireEvent.click(screen.getByTestId('modality-tab-Gantt'));
    const showCritical = screen.getByLabelText('showCriticalPath') as HTMLInputElement;
    expect(showCritical.checked).toBe(true);
    fireEvent.click(showCritical);
    expect(showCritical.checked).toBe(false);

    fireEvent.click(screen.getByTestId('sheet-tab-json'));
    const textarea = screen.getByTestId('config-json-textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('"viewTypeId": "Gantt"');
    expect(textarea.value).toContain('"viewTypeConfigs"');
    expect(textarea.value).toContain('"universalSettings"');
    expect(textarea.value).toContain('"showCriticalPath": false');
  });

  it('opens the live HTML Editor section without MJAPI and updates serialized HTML source', () => {
    render(<App AutoConnect={false} />);

    fireEvent.click(screen.getByTestId('toggle-html-editor-btn'));
    expect(screen.getByTestId('html-editor-section')).toBeTruthy();
    expect(screen.getByTestId('showcase-html-editor')).toBeTruthy();

    fireEvent.click(screen.getByTestId('html-editor-load-sample-btn'));
    const preview = screen.getByTestId('html-editor-source-preview');
    expect(preview.textContent).toContain('<h2>MemberJunction L1 HTML Editor</h2>');
    expect(preview.textContent).toContain('<b>MJHtmlEditorController</b>');
  });
});
