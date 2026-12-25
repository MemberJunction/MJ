import { fireEvent, render } from '@testing-library/react';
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
});
