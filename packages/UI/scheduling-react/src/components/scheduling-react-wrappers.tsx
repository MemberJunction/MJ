import { useEffect, useRef } from 'react';
import type {
  BookingWidgetModel,
  TeamSchedulerModel,
} from '@memberjunction/scheduling-core';
import {
  BookingWidgetController,
  TeamSchedulerController,
  type BookingWidgetControllerCallbacks,
  type BookingWidgetControllerOptions,
  type TeamSchedulerControllerCallbacks,
} from '@memberjunction/scheduling-core/dom';

export interface MJTeamSchedulerProps {
  Model: TeamSchedulerModel;
  Callbacks?: TeamSchedulerControllerCallbacks;
  ClassName?: string;
}

/** Pure L1R React 19 wrapper mounting `TeamSchedulerController` from `@memberjunction/scheduling-core/dom`. */
export function MJTeamScheduler(props: MJTeamSchedulerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<TeamSchedulerController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const ctrl = new TeamSchedulerController(host, props.Model, props.Callbacks);
    controllerRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.Update(props.Model, props.Callbacks);
  }, [props.Model, props.Callbacks]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJTeamScheduler"
    />
  );
}

export interface MJBookingWidgetProps {
  Model: BookingWidgetModel;
  Callbacks?: BookingWidgetControllerCallbacks;
  Options?: BookingWidgetControllerOptions;
  ClassName?: string;
}

/** Pure L1R React 19 wrapper mounting `BookingWidgetController` from `@memberjunction/scheduling-core/dom`. */
export function MJBookingWidget(props: MJBookingWidgetProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<BookingWidgetController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const ctrl = new BookingWidgetController(host, props.Model, props.Callbacks, props.Options);
    controllerRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.Update(props.Model, props.Callbacks);
  }, [props.Model, props.Callbacks]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJBookingWidget"
    />
  );
}
