// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { MJInboxEmojiPickerComponent, InboxEmojiSelectedEventArgs } from './mj-inbox-emoji-picker.component';

function mountComponent(comp: MJInboxEmojiPickerComponent): HTMLDivElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  (comp as unknown as { l1Host: { nativeElement: HTMLElement } }).l1Host = { nativeElement: host };
  comp.ngAfterViewInit();
  return host;
}

describe('MJInboxEmojiPickerComponent (L1A Angular wrapper)', () => {
  it('renders searchable categorized emoji picker, honors RecentEmojis, and emits InboxEmojiSelectedEventArgs', () => {
    const comp = new MJInboxEmojiPickerComponent();
    comp.InlineMode = true;
    comp.MessageID = 'msg-ng-1';
    comp.RecentEmojis = ['🚀', '🎉'];
    comp.Capabilities = {
      Supported: true,
      AllowedEmojis: null,
      SupportsFullUnicodeReactions: true,
      SupportsRemove: true,
    };

    const emitted: InboxEmojiSelectedEventArgs[] = [];
    const sub = comp.EmojiSelected.subscribe((args) => emitted.push(args));
    const host = mountComponent(comp);

    try {
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-emoji-picker-recents-section"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-emoji-recent-rocket"]')).not.toBeNull();

      // Search for "party" and select 🎉
      const searchInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-emoji-picker-search"]')!;
      searchInput.value = 'party';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));

      const partyBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-opt-tada"]')!;
      expect(partyBtn).not.toBeNull();
      partyBtn.click();

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toBeInstanceOf(InboxEmojiSelectedEventArgs);
      expect(emitted[0]).toMatchObject({
        Emoji: '🎉',
        ReactionType: 'celebrate',
        Action: 'add',
      });
    } finally {
      sub.unsubscribe();
      comp.ngOnDestroy();
      host.remove();
    }
  });

  it('supports popover Open/Close and filters catalog strictly to restricted provider allowlists', () => {
    const comp = new MJInboxEmojiPickerComponent();
    comp.InlineMode = false;
    comp.Capabilities = {
      Supported: true,
      AllowedEmojis: ['👍', '❤️'],
      SupportsRemove: true,
    };

    const closedSpy = vi.fn();
    const sub = comp.Closed.subscribe(closedSpy);
    const host = mountComponent(comp);
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    try {
      expect(comp.IsOpen()).toBe(false);
      comp.Open(anchor, 'msg-restricted-1');
      expect(comp.IsOpen()).toBe(true);
      expect(closedSpy).not.toHaveBeenCalled();

      const options = Array.from(host.querySelectorAll<HTMLButtonElement>('.mj-inbox-emoji-picker-btn'));
      expect(options.map((b) => b.dataset['emoji'])).toEqual(['👍', '❤️']);

      comp.Close();
      expect(comp.IsOpen()).toBe(false);
      expect(closedSpy).toHaveBeenCalledTimes(1);
    } finally {
      sub.unsubscribe();
      comp.ngOnDestroy();
      anchor.remove();
      host.remove();
    }
  });

  it('preserves search input focus on inline input updates and cleans up inline DOM when switching InlineMode to false', () => {
    const comp = new MJInboxEmojiPickerComponent();
    comp.InlineMode = true;
    const host = mountComponent(comp);

    try {
      const searchInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-emoji-picker-search"]')!;
      searchInput.focus();
      expect(document.activeElement).toBe(searchInput);

      // Updating RecentEmojis in inline mode must NOT tear down the search input or lose focus
      comp.RecentEmojis = ['🚀'];
      expect(document.activeElement).toBe(searchInput);

      // Switching InlineMode from true -> false tears down the inline panel cleanly
      comp.InlineMode = false;
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();
      expect(comp.IsOpen()).toBe(false);
    } finally {
      comp.ngOnDestroy();
      host.remove();
    }
  });
});
