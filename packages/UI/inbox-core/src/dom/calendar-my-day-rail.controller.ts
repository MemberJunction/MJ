/**
 * Thin Inbox compatibility adapter delegating 100% to `@memberjunction/calendar-core/dom`
 * {@link MJCalendarMyDayRailController}. Zero duplicated My Day rail markup.
 */

import {
  MJCalendarMyDayRailController,
  type CalendarMyDayRailCallbacks,
  type CalendarMyDayRailOptions,
} from '@memberjunction/calendar-core/dom';

export type InboxMyDayRailCallbacks = CalendarMyDayRailCallbacks;
export type InboxMyDayRailOptions = CalendarMyDayRailOptions;

// mj-ui-layers-allow: thin compatibility wrapper delegating to canonical MJCalendarMyDayRailController in @memberjunction/calendar-core/dom
export class MJInboxMyDayRailController extends MJCalendarMyDayRailController {
  constructor(options: InboxMyDayRailOptions) {
    super(options);
  }
}
