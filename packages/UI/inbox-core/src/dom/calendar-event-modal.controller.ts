/**
 * Thin Inbox compatibility adapter delegating 100% to `@memberjunction/calendar-core/dom`
 * {@link MJCalendarEventModalController}. Zero duplicated modal markup or conflict logic.
 */

import {
  MJCalendarEventModalController,
  type CalendarEventModalCallbacks,
  type OpenCalendarEventModalParams,
} from '@memberjunction/calendar-core/dom';

export type InboxCalendarEventModalCallbacks = CalendarEventModalCallbacks;
export type { OpenCalendarEventModalParams };

// mj-ui-layers-allow: thin compatibility wrapper delegating to canonical MJCalendarEventModalController in @memberjunction/calendar-core/dom
export class MJInboxCalendarEventModalController extends MJCalendarEventModalController {
  constructor(callbacks: InboxCalendarEventModalCallbacks = {}) {
    super(callbacks);
  }
}
