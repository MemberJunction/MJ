/**
 * Pure L1R React 19 `<MJCalendarEventModal />` wrapper mounting {@link MJCalendarEventModalController}.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, type CSSProperties } from 'react';
import {
  MJCalendarEventModalController,
  type CalendarEventModalCallbacks,
  type OpenCalendarEventModalParams,
} from '@memberjunction/calendar-core/dom';

/** Imperative handle exposed by {@link MJCalendarEventModal}. */
export interface MJCalendarEventModalHandle {
  Open: (params: OpenCalendarEventModalParams) => void;
  Close: () => void;
}

/** Strict-PascalCase props for {@link MJCalendarEventModal} (L1R). */
export interface MJCalendarEventModalProps {
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
  Callbacks?: CalendarEventModalCallbacks;
}

/** Pure L1R React 19 wrapper over {@link MJCalendarEventModalController}. */
export const MJCalendarEventModal = forwardRef<MJCalendarEventModalHandle, MJCalendarEventModalProps>(
  function MJCalendarEventModal(props, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJCalendarEventModalController | null>(null);

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const ctrl = new MJCalendarEventModalController(props.Callbacks);
      ctrlRef.current = ctrl;
      ctrl.Mount(host);
      return () => {
        ctrl.Destroy();
        ctrlRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (props.Callbacks) ctrlRef.current?.UpdateCallbacks(props.Callbacks);
    }, [props.Callbacks]);

    useImperativeHandle(
      ref,
      () => ({
        Open: (params) => ctrlRef.current?.Open(params),
        Close: () => ctrlRef.current?.Close(),
      }),
      [],
    );

    return (
      <div
        ref={hostRef}
        className={props.ClassName}
        style={props.Style}
        data-mj-ui-layer="L1R"
        data-mj-ui-name="MJCalendarEventModal"
        data-testid={props.TestId ?? 'mj-calendar-event-modal-react'}
      />
    );
  },
);
