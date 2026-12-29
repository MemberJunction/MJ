// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BindingRequestShowcasePanel } from '../components/BindingRequestShowcasePanel.js';

describe('BindingRequestShowcasePanel', () => {
  it('renders Inline Card, switches states, and opens Modal Dialog and Slide-In Drawer', () => {
    render(<BindingRequestShowcasePanel />);
    expect(screen.getByTestId('binding-request-showcase')).toBeTruthy();
    expect(document.querySelector('.mj-brc')).toBeTruthy();

    // Open modal dialog
    fireEvent.click(screen.getByTestId('open-brc-dialog-btn'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Close modal dialog via Cancel
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Open slide-in drawer
    fireEvent.click(screen.getByTestId('open-brc-drawer-btn'));
    expect(document.querySelector('[data-presentation="drawer-header"]')).toBeTruthy();
    expect(document.querySelector('.mj-ca-drawer-root')).toBeTruthy();
  });
});
