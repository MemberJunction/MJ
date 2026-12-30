/**
 * Pure L1R React 19 `<MJCalendarMyDayRail />` wrapper mounting {@link MJCalendarMyDayRailController}.
 */

import { useEffect, useRef, type CSSProperties } from 'react';
import type { CalendarEventModel } from '@memberjunction/calendar-core';
import {
  MJCalendarMyDayRailController,
  type CalendarMyDayRailCallbacks,
} from '@memberjunction/calendar-core/dom';

/** Strict-PascalCase props for {@link MJCalendarMyDayRail} (L1R). */
export interface MJCalendarMyDayRailProps {
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
  Events: CalendarEventModel[];
  SelectedDateKey?: string;
  Now?: Date;
  CanCreateEvent?: boolean;
  Callbacks?: CalendarMyDayRailCallbacks;
}

/** Pure L1R React 19 wrapper over {@link MJCalendarMyDayRailController}. */
export function MJCalendarMyDayRail(props: MJCalendarMyDayRailProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJCalendarMyDayRailController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJCalendarMyDayRailController({
      Events: props.Events,
      SelectedDateKey: props.SelectedDateKey,
      Now: props.Now,
      CanCreateEvent: props.CanCreateEvent,
      Callbacks: props.Callbacks,
    });
    ctrlRef.current = ctrl;
    ctrl.Mount(host);
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update({
      Events: props.Events,
      SelectedDateKey: props.SelectedDateKey,
      Now: props.Now,
      CanCreateEvent: props.CanCreateEvent,
      Callbacks: props.Callbacks,
    });
  }, [props.Events, props.SelectedDateKey, props.Now, props.CanCreateEvent, props.Callbacks]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJCalendarMyDayRail"
      data-testid={props.TestId ?? 'mj-calendar-my-day-rail-react'}
    />
  );
}
