import { describe, it, expect, vi } from 'vitest';
import type { MediaBrandKitCandidate } from '@memberjunction/artifacts-core';
import { renderComponentFixture, query, queryAll, text } from '@memberjunction/ng-test-utils';
import { MediaBrandKitPickerModalComponent } from './media-brand-kit-picker-modal.component';

function makeCandidate(id: string, name: string, primaryHex: string): MediaBrandKitCandidate {
  return {
    BrandKit: {
      ID: id,
      Name: name,
      Status: 'Active',
    },
    Palette: {
      Primary: primaryHex,
      Accent: '#D97706',
      Background: '#FFFFFF',
      Surface: '#F8FAFC',
      Text: '#0F172A',
    },
    Typography: {
      HeadingFont: 'Inter',
      BodyFont: 'Inter',
    },
    EditorialVoice: {
      Tone: 'Executive editorial',
    },
  } as unknown as MediaBrandKitCandidate;
}

describe('MediaBrandKitPickerModalComponent (DOM)', () => {
  it('renders active Brand Kit cards, selects one on click, and emits BrandKitSelected on confirm', () => {
    const kitA = makeCandidate('11111111-1111-4111-8111-111111111111', 'ICF Editorial Brand', '#1E3A8A');
    const kitB = makeCandidate('22222222-2222-4222-8222-222222222222', 'ICF Summit Brand', '#065F46');

    const fixture = renderComponentFixture(MediaBrandKitPickerModalComponent, {
      inputs: {
        Visible: true,
        PromptReason: 'Select a Brand Kit for this Media production.',
        Candidates: [kitA, kitB],
      },
    });

    const selectedSpy = vi.fn();
    const cancelSpy = vi.fn();
    fixture.componentInstance.BrandKitSelected.subscribe(selectedSpy);
    fixture.componentInstance.Cancelled.subscribe(cancelSpy);

    expect(query(fixture, '[data-testid="media-brand-kit-picker-modal"]')).not.toBeNull();
    expect(text(fixture, '[data-testid="brand-kit-prompt-reason"]')).toContain('Select a Brand Kit');
    expect(queryAll(fixture, '.mbk-card').length).toBe(2);

    const kitBBtn = query(fixture, `[data-testid="brand-kit-option-${kitB.BrandKit.ID}"]`) as HTMLButtonElement | null;
    expect(kitBBtn).not.toBeNull();
    kitBBtn!.click();
    fixture.detectChanges();
    expect(kitBBtn!.getAttribute('aria-checked')).toBe('true');

    const confirmBtn = query(fixture, '[data-testid="brand-kit-picker-confirm"]') as HTMLButtonElement | null;
    expect(confirmBtn).not.toBeNull();
    confirmBtn!.click();
    expect(selectedSpy).toHaveBeenCalledTimes(1);
    expect(selectedSpy.mock.calls[0][0].BrandKit.ID).toBe(kitB.BrandKit.ID);

    const cancelBtn = query(fixture, '[data-testid="brand-kit-picker-cancel"]') as HTMLButtonElement | null;
    cancelBtn!.click();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it('renders WCAG AA neutral fallback notice when Candidates is empty', () => {
    const fixture = renderComponentFixture(MediaBrandKitPickerModalComponent, {
      inputs: {
        Visible: true,
        Candidates: [],
      },
    });

    expect(query(fixture, '[data-testid="brand-kit-fallback-notice"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="brand-kit-picker-confirm"]')).toBeNull();
  });
});
