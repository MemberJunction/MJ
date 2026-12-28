import { useCallback, useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react';
import { RecordPreviewHoverIntentMachine } from '@memberjunction/record-preview-core';
import type { MJRecordPreviewPopoverProps } from './MJRecordPreviewPopover.js';

export interface UseRecordPreviewPopoverOptions {
  HoverDelayMs?: number;
  CloseDelayMs?: number;
}

interface PreviewRequest {
  SourceID: string;
  HoverDelayMs?: number;
  Trigger: HTMLElement;
}

/** Bind any number of record links to a shared portal. Supply the summary for ActiveSourceID. */
// case-violation-ok-legacy-back-compat: React hook names must start with use.
export function useRecordPreviewPopover(options: UseRecordPreviewPopoverOptions = {}) {
  const machine = useRef<RecordPreviewHoverIntentMachine<PreviewRequest> | null>(null);
  const editing = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<PreviewRequest | null>(null);
  const close = useCallback(() => machine.current?.CloseImmediately(), []);
  const setEditing = useCallback((value: boolean) => {
    editing.current = value;
    if (value) machine.current?.CancelClose();
  }, []);

  useLayoutEffect(() => {
    const intent = new RecordPreviewHoverIntentMachine<PreviewRequest>({
      IsLocked: () => editing.current,
      OnOpen: setActive,
      OnClose: () => setActive(null),
    });
    machine.current = intent;
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (host.current && path.includes(host.current)) return;
      if (trigger.current && path.includes(trigger.current)) return;
      close();
    };
    // L1 handles Escape in capture phase once mounted, including edit cancellation.
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape);
      intent.Destroy();
      machine.current = null;
    };
  }, [close]);

  function getTriggerProps(sourceID: string): HTMLAttributes<HTMLElement> {
    const open = (element: HTMLElement, delay = options.HoverDelayMs) => {
      if (editing.current) return;
      trigger.current = element;
      machine.current?.RequestOpen({ SourceID: sourceID, HoverDelayMs: delay, Trigger: element });
    };
    const leave = () => machine.current?.RequestClose(sourceID, options.CloseDelayMs);
    return {
      'aria-haspopup': 'dialog',
      'aria-expanded': active?.SourceID === sourceID,
      onMouseEnter: event => open(event.currentTarget),
      onMouseLeave: leave,
      onFocus: event => open(event.currentTarget),
      onClick: event => open(event.currentTarget, 0),
      onKeyDown: event => {
        if (event.key !== 'Tab' || event.shiftKey || sourceID !== active?.SourceID) return;
        const firstAction = host.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
        if (!firstAction) return;
        event.preventDefault();
        firstAction.focus();
      },
      onBlur: event => {
        if (!host.current?.contains(event.relatedTarget)) leave();
      },
    };
  }

  const popoverProps: Omit<MJRecordPreviewPopoverProps, 'Summary'> = {
    HostRef: host,
    Visible: !!active,
    AnchorRect: active?.Trigger.getBoundingClientRect() ?? null,
    OnEditingChange: setEditing,
    OnMouseEnter: () => machine.current?.CancelClose(),
    OnMouseLeave: () => machine.current?.RequestClose(active?.SourceID, options.CloseDelayMs),
    OnClose: () => {
      // Restore keyboard focus before canceling any hover scheduled by the focus event.
      if (host.current?.contains(document.activeElement)) active?.Trigger.focus();
      close();
    },
  };
  return { ActiveSourceID: active?.SourceID, GetTriggerProps: getTriggerProps, PopoverProps: popoverProps, Close: close };
}
