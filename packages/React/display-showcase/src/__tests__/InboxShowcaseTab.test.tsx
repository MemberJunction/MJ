import { fireEvent, render, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { InboxShowcaseTab } from '../components/InboxShowcaseTab.js';

describe('InboxShowcaseTab (L5R React Display Showcase)', () => {
  it('mounts with Pure Primitive 0px agent slots by default and switches optional Agent Slots cleanly', () => {
    const { getByTestId } = render(<InboxShowcaseTab />);

    expect(getByTestId('showcase-inbox-tab')).toBeTruthy();
    expect(getByTestId('inbox-slot-top-banner').childElementCount).toBe(0);
    expect(getByTestId('inbox-slot-inline-thread').childElementCount).toBe(0);
    expect(getByTestId('inbox-slot-right-rail').childElementCount).toBe(0);

    fireEvent.click(getByTestId('inbox-demo-agent-all'));
    expect(getByTestId('inbox-slot-top-banner').childElementCount).toBe(1);
    expect(getByTestId('inbox-slot-inline-thread').childElementCount).toBe(1);
    expect(getByTestId('inbox-slot-right-rail').childElementCount).toBe(1);

    fireEvent.click(getByTestId('inbox-demo-agent-none'));
    expect(getByTestId('inbox-slot-top-banner').childElementCount).toBe(0);
  });

  it('retains the timeline and slim rail when switching optional agent slots and choosing folders', async () => {
    const { container } = render(<InboxShowcaseTab />);
    const { getByTestId, findByTestId } = within(container);
    fireEvent.click(getByTestId('inbox-open-governance-btn'));
    fireEvent.click(getByTestId('inbox-settings-menu-preferences'));
    fireEvent.click(getByTestId('inbox-view-mode-timeline'));
    fireEvent.click(getByTestId('inbox-utility-close'));
    fireEvent.click(getByTestId('inbox-slim-nav-btn'));
    fireEvent.click(getByTestId('inbox-demo-agent-all'));
    expect(getByTestId('inbox-thread-detail').dataset['viewMode']).toBe('timeline');
    expect(getByTestId('inbox-record-showcase-link-1').textContent).toContain('Meridian Association');
    fireEvent.click(getByTestId('inbox-slim-channels'));
    fireEvent.click(getByTestId('inbox-rail-folders-acct-outlook-1'));
    const archive = await findByTestId('inbox-folder-checkbox-acct-outlook-1-Archive');
    fireEvent.click(archive);
    fireEvent.click(getByTestId('inbox-save-folders-acct-outlook-1'));
    await findByTestId('inbox-channel-registry-modal');
    fireEvent.click(getByTestId('inbox-slim-channels'));
    expect(getByTestId('inbox-nav-flyout').textContent).toContain('2 selected');
  });
});
