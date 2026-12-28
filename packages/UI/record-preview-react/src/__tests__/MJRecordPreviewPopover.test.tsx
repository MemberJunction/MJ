import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordPreviewData } from '@memberjunction/record-preview-core';
import { MJRecordPreviewPopover, useRecordPreviewPopover, type MJRecordPreviewPopoverProps } from '../index.js';

function summary(name: string): RecordPreviewData {
  return {
    EntityName: 'Person', EntityDisplayName: 'Person', EntityIcon: 'fa-user',
    Title: name, RecordID: `record-${name}`, Fields: [], StatusValue: null,
    CanEditRecord: true, NameFieldEditable: true, NameFieldName: 'Name',
  };
}

function Fixture(props: Partial<MJRecordPreviewPopoverProps>) {
  const { GetTriggerProps, PopoverProps, ActiveSourceID } = useRecordPreviewPopover({ HoverDelayMs: 75, CloseDelayMs: 30 });
  return (
    <>
      <button {...GetTriggerProps('Ada')}>First</button>
      <button {...GetTriggerProps('Jo')}>Second</button>
      <MJRecordPreviewPopover {...PopoverProps} Summary={ActiveSourceID ? summary(ActiveSourceID) : null} AllowQuickEdit {...props} />
    </>
  );
}

function tick(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useRecordPreviewPopover', () => {
  it('cancels pending hovers, bridges trigger to portal, and cleans up under StrictMode', () => {
    vi.useFakeTimers();
    const view = render(<StrictMode><Fixture /></StrictMode>);
    const first = screen.getByText('First');
    fireEvent.mouseEnter(first);
    tick(74);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    tick(75);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.mouseEnter(first);
    tick(75);
    const card = screen.getByRole('dialog');
    expect(view.container.contains(card)).toBe(false);
    fireEvent.mouseLeave(first);
    tick(29);
    fireEvent.mouseEnter(card);
    tick(30);
    expect(screen.getByRole('dialog')).toBe(card);
    fireEvent.mouseLeave(card);
    tick(30);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.mouseEnter(first);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets keyboard users reach the portal and returns focus on Escape without reopening', () => {
    vi.useFakeTimers();
    render(<Fixture />);
    const first = screen.getByText('First');
    first.focus();
    tick(75);
    fireEvent.keyDown(first, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByLabelText('Copy Record ID'));
    fireEvent.keyDown(document, { key: 'Escape' });
    tick(75);
    expect(document.activeElement).toBe(first);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('locks on edit, preserves the input and selection, and handles Escape before outside dismissal', () => {
    vi.useFakeTimers();
    render(<Fixture />);
    fireEvent.click(screen.getByText('First'));
    const edit = screen.getByLabelText('Quick edit summary fields');
    edit.focus();
    fireEvent.click(edit);
    const input = screen.getByLabelText<HTMLInputElement>('Edit Person name');
    expect(document.activeElement).toBe(input);
    fireEvent.input(input, { target: { value: 'Adaline', selectionStart: 3, selectionEnd: 3 } });
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(3);
    fireEvent.mouseEnter(screen.getByText('Second'));
    tick(100);
    expect(screen.getByLabelText('Edit Person name')).toBe(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Quick edit summary fields'));
    expect(screen.getByRole('dialog', { name: /Ada/ })).toBeTruthy();
    fireEvent.focus(screen.getByText('Second'));
    tick(75);
    expect(screen.getByRole('dialog', { name: /Jo/ })).toBeTruthy();
    fireEvent.click(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('MJRecordPreviewPopover', () => {
  it('honors cancellation, retains drafts on failure, and forwards the diff on retry', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new Error('Try again')).mockResolvedValueOnce(undefined);
    const before = vi.fn().mockImplementationOnce(event => { event.Cancel = true; });
    const saved = vi.fn();
    render(<Fixture BeforeQuickEditSave={before} OnSave={onSave} AfterQuickEditSaved={saved} />);
    fireEvent.click(screen.getByText('First'));
    fireEvent.click(screen.getByLabelText('Quick edit summary fields'));
    fireEvent.input(screen.getByLabelText('Edit Person name'), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByText('Save'));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Save'));
    expect((await screen.findByRole('alert')).textContent).toContain('Try again');
    expect(saved).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Grace')).toBeTruthy();
    fireEvent.click(screen.getByText('Save'));
    await screen.findByText('Ada');
    expect(saved).toHaveBeenCalledWith({ Summary: summary('Ada'), UpdatedFields: { Name: 'Grace' } });
  });
});
